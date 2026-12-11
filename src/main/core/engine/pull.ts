// The pull loop of one account, and the reconcile pass that runs beside it.
import { setImmediate as nextEventLoopTurn } from 'timers/promises';

import type {
  Account,
  DocumentInput,
  ExternalRef,
  Handle,
  Session,
  Source,
  SyncStatus,
} from '@shared/contracts';

import { sourceErrorCode, wireErrorCode } from '@shared/source-errors';

import {
  LISTING_GAP_PREFIX,
  RECONCILE_ERROR_PREFIX,
} from '../store/last-error';
import { type Admission } from '../admission';
import { abortError, isAbortError } from '../abort';
import {
  ConverterCrashedError,
  ConverterTimeoutError,
  ConverterUnavailableError,
} from '../converter/converter';
import type { CoreStore } from '../store/store';
import { isParked, isResting } from './resting';
import {
  type LogSink,
  SOURCE_MAX_RETRIES,
  abortable,
  backoff,
  MASS_ARCHIVE_MIN_DOCS,
  MASS_ARCHIVE_RATIO,
  type AllowanceKind,
  declaredScopeIds,
  RECONCILE_STAGE_BATCH,
  SUB_COMMIT_BYTES,
  SUB_COMMIT_DOCS,
  textBytes,
} from './shared';
import type { EngineContext } from './context';

/** The total of a finished count. A source's estimate can fall short of what
 *  it then delivered (an import that was counted on top of an older one, a
 *  folder total that left items out): a finished "20061 of 8954" is wrong on
 *  its face, so the count stands in for the total. */
const finishedTotal = (
  done: number,
  estimate: number | undefined,
): number | undefined =>
  estimate === undefined ? undefined : Math.max(estimate, done);

/** A pass is short when the listing holds more items than the index by more
 *  than both: this many, and this share of the listing. */
const LISTING_GAP_MIN = 50;
const LISTING_GAP_RATIO = 0.02;

/**
 * Runs a source's optional `reconcile()` once per pull cycle: drains its full
 * listing, then archives whatever the account still has live that ISN'T in
 * that listing — the offline-deletion channel the Source contract promises
 * (contracts.ts:320) but that, before this, no engine code ever called.
 *
 * Kicked off fire-and-forget, IN PARALLEL with `source.pull()` (see the call
 * site in `run()`), rather than sequenced off any Batch/phase event. Two
 * things rule out a batch-shaped trigger: a resumed account's initial
 * catch-up can legitimately commit ZERO batches (nothing changed since last
 * cursor — imap's syncMailboxOnce and local-folder's incrementalRescan both
 * skip yielding when there's nothing to report), and even when it commits
 * some, they're already phase:'live' from the very first one on a resumed
 * account — there's no batch-shaped signal marking "the catch-up finished,
 * now watching" versus "still catching up". Running it concurrently instead
 * means it always gets a chance to run, every cycle, regardless of what
 * pull() does — and it mirrors kiagent-ref's own boot-time behavior: "live →
 * startRealtime(), fire-and-forget reconcile()" (backend-surface.md:397).
 * Running concurrently is mostly self-protecting — `archiveByRef` only ever
 * touches a document that ALREADY exists, so a doc pull() hasn't committed
 * yet simply isn't there to be wrongly archived — EXCEPT for the one window
 * that isn't: a doc pull() commits WHILE reconcile is mid-drain, after its
 * listing snapshot was taken. The `startSeq` guard below closes that one.
 *
 * Abort-safety is the correctness core: a listing cut short by cancellation
 * (or an error caused by one) looks identical to "everything but the first
 * page got deleted." `abortable()` stops draining the moment the signal
 * fires, and the `signal.aborted` check AFTER the drain — not just inside the
 * catch — is what catches that: it's what distinguishes "the source returned
 * normally after seeing the abort itself" (no exception, but still a partial
 * listing) from a genuinely complete one. Either way, skip the diff.
 *
 * A genuine (non-abort) failure is recorded on the account exactly like a
 * pull failure is (`logs.log(..., 'error', ...)` + a commit carrying
 * `error:`), without touching `status` — reconcile is an adjunct check, not
 * the sync itself, so one failed listing shouldn't flip a healthy account to
 * 'error'.
 *
 * Mass-archive breaker: nothing structurally enforces the reconcile identity
 * invariant (contracts.ts) — a silently-empty listing (imap resolving zero
 * mailboxes, an unmounted drive slipping past a source's own guard) or a
 * key-scheme drift would diff to "archive the whole account". Two graduated
 * refusals, both recorded on the account instead of archiving: (1) a listing
 * that came back EMPTY while live docs exist — no legitimate bundled flow
 * produces one except deliberately clearing the config; (2) a diff exceeding
 * MASS_ARCHIVE_RATIO + MASS_ARCHIVE_MIN_DOCS. `allowance` (see
 * AllowanceKind): `full` — granted for the first pass after the account's
 * config changed (root removed, a re-connect) — bypasses both; `ratio`
 * bypasses only the second, and is the user's escape hatch when a shrinkage
 * is real: re-saving the account's settings applies the pending cleanup on
 * the next cycle, but never off an empty listing.
 *
 * TOCTOU guard: `source.reconcile()`'s listing is a walk over the source
 * (local-folder streams its tree page by page as this drains it), which can
 * take a while for a large tree/mailbox. Since this runs CONCURRENTLY with `pull()`, a document
 * pull() discovers and commits mid-drain — after reconcile's walk went past
 * it but before the `liveRefs()` read below — would look "live but
 * unlisted" and get archived the instant it lands. `startSeq`, captured
 * before the drain even begins, closes that window: only documents that
 * were ALREADY live before this pass started are eligible for archiving:
 * anything pull() adds while reconcile is running is newer than what
 * reconcile's listing could possibly know about, so it's excluded rather
 * than treated as a deletion candidate.
 */
async function reconcilePass(
  source: Source,
  session: Session,
  signal: AbortSignal,
  store: CoreStore,
  account: Account,
  logs: LogSink,
  scope: string,
  allowance: AllowanceKind | undefined,
  admission: Pick<Admission, 'acquire'>,
  // Accounts whose previous completed pass was short (see `healthy` below).
  shortPasses: Set<string>,
): Promise<void> {
  if (!source.reconcile) return;
  const startSeq = await store.headSeq();
  // Stream the connector's listing straight into the store, re-chunked. The
  // pass used to build `listed[]` + a key Set here and then a `deletions[]`
  // off a paged live-ref read: all three scale with the ACCOUNT, and on a
  // 3.7M-document local-folder root (the fs watcher walking a symlink cycle
  // back into its own root) they took ~3.2 GiB against V8's 4 GiB cap and
  // killed the main process with an OOM SIGTRAP. Only counts come back now.
  await store.reconcileBegin(account.id);
  // Records the pass's outcome on the account: `last_error` only. Never the
  // cursor — pull() commits concurrently, and a read-then-write of the cursor
  // here could roll back one it just advanced (alpha-cent#181). The pass
  // shares `last_error` with pull(): each clears only its own error (see
  // `sharesError` in run()), so a healthy pass never erases pull's failure.
  const finish = async (error: string | null): Promise<void> => {
    await store.setAccountStatus(
      account.id,
      error === null ? { error, errorScope: 'reconcile' } : { error },
    );
  };
  const watchesGap =
    source.descriptor.listsEveryItem === true && account.status === 'live';
  // The pass ended healthy (nothing refused, nothing failed). For a source
  // that lists every item it indexes, a live account whose listing holds
  // clearly more items than the index is noted on the account, on the second
  // pass in a row: a pass runs beside the pull of its cycle, which may still
  // be catching up, and by the next cycle that pull has finished.
  const healthy = async (
    listedCount: number,
    missingCount: number,
  ): Promise<void> => {
    const short =
      watchesGap &&
      missingCount > Math.max(LISTING_GAP_MIN, listedCount * LISTING_GAP_RATIO);
    if (!short) {
      shortPasses.delete(account.id);
      await finish(null); // a healthy pass clears its own earlier failure
      return;
    }
    const gap = `${missingCount} of ${listedCount} items`;
    const repeated = shortPasses.has(account.id);
    shortPasses.add(account.id);
    if (!repeated) {
      logs.log(
        scope,
        'warn',
        `${gap} listed by the source are not indexed (first sighting)`,
      );
      await finish(null);
      return;
    }
    logs.log(scope, 'warn', `${gap} listed by the source are not indexed`);
    await finish(
      `${LISTING_GAP_PREFIX}${gap} at the source are not in the index. Sync is not picking them up.`,
    );
  };
  // ONE failure path for the whole pass — drain, diff, archive and the final
  // commit (spec §5.8: a store that lost its staging throws from any of
  // them). Ends the pass and, unless cancellation caused it, records the
  // error. Never archives.
  try {
    let batch: ExternalRef[] = [];
    for await (const page of abortable(source.reconcile(session), signal)) {
      for (const ref of page) {
        batch.push(ref);
        if (batch.length >= RECONCILE_STAGE_BATCH) {
          // eslint-disable-next-line no-await-in-loop
          await store.reconcileStage(account.id, batch);
          batch = [];
        }
      }
    }
    if (batch.length > 0) {
      await store.reconcileStage(account.id, batch);
    }
    if (signal.aborted) {
      // partial listing — never diff off it
      await store.reconcileEnd(account.id);
      return;
    }

    // `startSeq` is the TOCTOU guard, applied inside the diff: only documents
    // already live when this pass began are archiving candidates, so anything
    // pull() commits mid-drain (newer than the listing could know about) is
    // excluded rather than archived the instant it lands.
    // `listedCount` comes from the DIFF, never from counting what we staged:
    // a local tally would still claim the listing was fine after staging was
    // lost, walking straight past the empty-listing guard below.
    const { listedCount, liveCount, deletionCount, missingCount } =
      await store.reconcileDiff(account.id, startSeq, watchesGap);
    if (deletionCount === 0) {
      await store.reconcileEnd(account.id);
      await healthy(listedCount, missingCount);
      return;
    }

    // Zero-false-positive first: an empty listing over a non-empty corpus is
    // always a broken listing or a deliberately emptied config — never normal
    // churn. Only `full` waives it; `ratio` waives only the second arm.
    const refusal =
      allowance === 'full'
        ? null
        : listedCount === 0
          ? 'the listing came back empty'
          : allowance !== 'ratio' &&
              deletionCount > MASS_ARCHIVE_MIN_DOCS &&
              deletionCount > liveCount * MASS_ARCHIVE_RATIO
            ? 'the listing shrank suspiciously'
            : null;
    if (refusal !== null) {
      await store.reconcileEnd(account.id);
      const msg =
        `${RECONCILE_ERROR_PREFIX}refusing to archive ${deletionCount} of ` +
        `${liveCount} documents (${refusal}). If this shrinkage is real, ` +
        `re-save the account's settings to apply the cleanup.`;
      logs.log(scope, 'error', msg);
      await finish(msg);
      return;
    }

    // Archives (and clears the staged listing) inside the store — the ids
    // never come back here either.
    // One bounded archive transaction per RPC, each an admitted `reconcile`
    // unit (#147 §4): the DB worker serves requests in order, so a single
    // multi-chunk RPC would block every other writer until the whole cleanup
    // ended. The store ends the pass on the chunk that reports `done`; a DB
    // worker respawn mid-pass surfaces as "reconcile staging lost" (caught
    // below), never as a partial archive of a re-created staging table.
    for (;;) {
      // eslint-disable-next-line no-await-in-loop
      const release = await admission.acquire('reconcile', signal);
      let done: boolean;
      try {
        // eslint-disable-next-line no-await-in-loop
        ({ done } = await store.reconcileArchiveChunk(account.id, startSeq));
      } finally {
        release();
      }
      if (done) break;
    }
    await healthy(listedCount, missingCount);
  } catch (err) {
    await store.reconcileEnd(account.id).catch(() => {});
    if (signal.aborted) return; // cancellation-caused — not a real failure
    const msg = String(err instanceof Error ? err.message : err);
    logs.log(scope, 'error', `reconcile failed: ${msg}`);
    await finish(`${RECONCILE_ERROR_PREFIX}${msg}`);
  }
}

export function createPull(ctx: EngineContext) {
  const {
    deps,
    store,
    logs,
    admission,
    running,
    pauseIntents,
    takeAllowance,
    transitionIntents,
    makeSession,
  } = ctx;
  // Per account: whether its previous completed reconcile pass was short.
  const shortPasses = new Set<string>();

  return {
    run(account: Account): Handle {
      const source = deps.sources.get(account.source);
      const scope = `source:${account.source}`;
      const key = `account:${account.id}`;
      // Refuse to start while a pause is in flight. The cadence tick doubles
      // as a loop supervisor (start-if-idle) and decides from isRunning() +
      // a status read — both stale inside pause()'s stop-to-commit window
      // (the 'paused' commit is worker-RPC and can queue behind other
      // accounts' batches). Starting here would resurrect the loop the user
      // just paused; its batch commits would then overwrite 'paused'. The
      // committed-status recheck at loop entry below closes the mirror-image
      // window (tick read a stale status BEFORE the commit landed, calls
      // run() after the intent cleared).
      // C-28.1. `pauseIntents` and `transitionIntents` refuse a start for the
      // same underlying reason — a durable-state read is stale for exactly as
      // long as the window lasts — but they mean different things to whoever
      // asked, so the log line and the refused handle's status say which.
      // Only these two: `activeByAccount` is deliberately NOT consulted here.
      // The broker holds it across a whole open picker modal, and applyScope
      // restarts the account from inside the flow that holds it, so refusing
      // on the flow lock would refuse that restart and strand the account.
      let refusal: string | null = null;
      if (pauseIntents.has(account.id)) refusal = 'is being paused';
      else if (transitionIntents.has(account.id))
        refusal = 'is mid folder-scope / reconnect transition';
      if (refusal) {
        logs.log(
          scope,
          'info',
          `run refused: account ${account.id} ${refusal}`,
        );
        const refused: Handle & { active(): boolean } = {
          status: pauseIntents.has(account.id) ? 'paused' : 'connecting',
          active: () => false,
          async stats() {
            const account2 = await store.account(account.id);
            return {
              pending: 0,
              done: account2?.progress?.done ?? 0,
              skipped: 0,
              failed: 0,
              deferred: 0,
            };
          },
          async stop() {},
        };
        return refused;
      }
      const abort = new AbortController();
      let status: SyncStatus = 'connecting';
      let skippedItems = 0;
      /** This run's last SUCCESSFULLY committed batch was a backfill batch.
       *  The truthful "still syncing" signal: every run starts at
       *  'connecting', quiet watchers never yield, and `status` flips to
       *  'live' before its commit lands. Only moves after a commit resolves. */
      let backfillCommitted = false;
      let done: Promise<void>;
      // One pull loop per account: a re-run (sync-now, cadence) replaces the
      // previous loop, never runs beside it.
      const prev = running.get(key);

      if (!source) {
        logs.log(
          scope,
          'error',
          `no source registered for account ${account.id}`,
        );
        status = 'error';
        done = Promise.resolve();
      } else {
        done = (async () => {
          await prev?.stop().catch(() => {});
          if (abort.signal.aborted) return;
          let retries = 0;
          // A first sync (any backfill batch) or a run that dropped an item is
          // not a complete picture of the mail: not stamped. Run-scoped, so a
          // retry that resumes after such an attempt cannot stamp either.
          let sawBackfill = false;
          for (;;) {
            // Settled before every exit from this iteration (all three
            // returns below, and the catch) so a cycle's reconcile pass never
            // outlives it — e.g. into a retry's fresh session, or past
            // store.close() in a test's afterEach once stop() resolves.
            let reconciling: Promise<void> = Promise.resolve();
            try {
              // Re-resolve every attempt: an extension crash respawns its
              // host, which registers a FRESH source proxy — the instance
              // captured at run() start is bound to the dead child's
              // endpoint and would fail every retry with 'endpoint
              // disposed'. Mid-respawn the registry can be briefly empty;
              // fall back to the captured one and let the normal backoff
              // land a later retry on the replacement.
              const src = deps.sources.get(account.source) ?? source;
              // When this attempt began: recorded by its clean-end commit as
              // the account's `full_pass_at`.
              const passStartedAt = new Date().toISOString();
              const fresh = (await store.account(account.id)) ?? account;
              // Paused accounts never start pulling, no matter who called
              // run(). A cadence tick (or sync-now) can read a stale
              // pre-pause status, then invoke run() after pause() finished —
              // the entry-time intent check above already missed it. This
              // COMMITTED-status read happens after the 'paused' commit
              // landed (the intent clears only after it), so it catches that
              // straggler. Explicit resume commits 'connecting' before
              // running, so it passes. The intent recheck covers a pause
              // launched between run() and this read (belt to the abort's
              // braces).
              if (isParked(fresh.status) || pauseIntents.has(account.id)) {
                status = 'paused';
                return;
              }
              const session = makeSession(fresh, abort.signal, scope);
              // Backfill progress accumulates across batches — and across
              // restarts, via the persisted account.progress. Only a truly
              // fresh backfill (no cursor yet) starts the count over. Items
              // are counted rather than emitted documents so filtered items
              // (e.g. imap's automated-mail skip) still advance the bar
              // toward the source's item-based estimate.
              let progressDone = 0;
              let progressEstimate: number | undefined;
              if (fresh.cursor !== null) {
                const { progress } = fresh;
                progressEstimate = progress?.totalEstimate;
                // An intermediate sub-commit (#147) left `base` = the count at
                // the stored cursor: the half-committed batch replays from
                // that cursor, so count up from base — `done` and the
                // document count both include results from the partial batch.
                // A stored document count can repair an unmarked legacy
                // counter. New counters track items, which may fan out.
                progressDone =
                  progress?.base ??
                  (progress?.itemBased === true
                    ? progress.done
                    : Math.max(
                        progress?.done ?? 0,
                        await store.read.count({ account: account.id }),
                      ));
              }
              // A backfill that starts after an earlier one reached live, and
              // that says it emits the account again (`recount`), counts from
              // zero: the stored count and estimate belong to the finished
              // one. `status === 'live'` covers progress written before
              // `complete` existed. A backfill cut short by a restart, a pause
              // or an error resumes its count, and so does one that only adds
              // (no `recount`).
              let restartCount =
                fresh.cursor !== null &&
                (fresh.progress?.complete === true || fresh.status === 'live');
              // Stored progress still open: its end gets the `complete` mark.
              let progressOpen =
                fresh.progress !== undefined &&
                fresh.progress.complete !== true;
              // §5.3: a folder-scoped account that declares no scope (a
              // legacy account before its first Save) enumerates the
              // connector's defaults — there is no declared set to reconcile
              // against, so no pass runs until the user saves one.
              const undeclared =
                src.descriptor.folderScope === true &&
                declaredScopeIds(fresh.config ?? {}) === null;
              // One-shot, and consumed by EVERY cycle — a skipped pass too.
              // Left pending, a `full` from a settings edit would merge over
              // the first Save's `ratio` and disarm §5.7(b)'s empty-listing
              // refusal on the first-declaration pass.
              const allowance = takeAllowance(account.id);
              // A cycle that runs a reconcile pass shares `last_error` with
              // it: a good pull batch clears only pull's own error, never a
              // failure the pass recorded moments earlier (alpha-cent#181),
              // and the pass clears only its own. Pull's failures still land
              // after the pass — the catch below awaits `reconciling` first.
              const sharesError = Boolean(src.reconcile) && !undeclared;
              const errorScope = sharesError ? ('pull' as const) : undefined;
              if (src.reconcile && !undeclared) {
                reconciling = reconcilePass(
                  src,
                  session,
                  abort.signal,
                  store,
                  fresh,
                  logs,
                  scope,
                  // The pass right after a config change may legitimately
                  // mass-archive (root removal, re-scope).
                  allowance,
                  admission,
                  shortPasses,
                ).catch((err) => {
                  // reconcilePass handles its own errors internally and
                  // should never throw — this is a defensive backstop so a
                  // bug in it can't crash the main pull loop.
                  logs.log(
                    scope,
                    'error',
                    `reconcile pass crashed: ${String(err)}`,
                  );
                });
              }
              // The last cursor this account durably committed: what an
              // intermediate sub-commit writes back, so a crash between
              // sub-commits re-pulls the batch from where it began
              // (unchanged content_hash makes the replay a no-op).
              let committedCursor: unknown = fresh.cursor ?? null;
              for await (const batch of abortable(
                src.pull(session, fresh.cursor ?? null),
                abort.signal,
              )) {
                if (abort.signal.aborted) {
                  await reconciling;
                  return;
                }
                status = batch.phase === 'backfill' ? 'backfilling' : 'live';
                if (batch.phase === 'backfill' && restartCount) {
                  // Decided by the backfill's first batch, once.
                  if (batch.recount === true) {
                    progressDone = 0;
                    progressEstimate = undefined;
                  }
                  restartCount = false;
                }
                const { items } = batch;
                // Backfill can omit an estimate for any page. Keep its count
                // aligned to the cursor, and leave routine live updates out.
                const trackProgress =
                  batch.phase === 'backfill' ||
                  batch.estimateTotal !== undefined;
                const totalEstimate = batch.estimateTotal ?? progressEstimate;
                // `base` only on intermediate progress (see AccountProgress).
                const progressAt = (consumed: number, intermediate: boolean) =>
                  trackProgress
                    ? {
                        done: progressDone + consumed,
                        totalEstimate,
                        itemBased: true as const,
                        ...(intermediate ? { base: progressDone } : {}),
                      }
                    : undefined;
                if (trackProgress) progressOpen = true;
                // The first commit of a run that carries 'live' while the
                // stored progress is open ends that backfill's count. A live
                // batch that tracks progress (it carries an estimate: a
                // watcher that ends its enumeration live and never ends its
                // stream) counts its own items; any other does not.
                const markEnd = () => {
                  if (!progressOpen || status !== 'live') return undefined;
                  progressOpen = false;
                  const counted =
                    progressDone + (trackProgress ? items.length : 0);
                  return {
                    done: counted,
                    totalEstimate: finishedTotal(
                      counted,
                      trackProgress ? totalEstimate : progressEstimate,
                    ),
                    itemBased: true as const,
                    complete: true as const,
                  };
                };
                const relink: Array<{
                  child: ExternalRef;
                  parent: ExternalRef;
                }> = [];
                let next = 0;
                let batchSkipped = 0;
                // One admitted unit per sub-commit (#147 §3): the batch is in
                // hand, so the slot covers toDocument + convert + ONE bounded
                // write and nothing else — never the wait for the next batch.
                do {
                  // eslint-disable-next-line no-await-in-loop
                  const release = await admission.acquire(
                    'ingest',
                    abort.signal,
                  );
                  try {
                    const documents: DocumentInput[] = [];
                    let bytes = 0;
                    while (
                      next < items.length &&
                      documents.length < SUB_COMMIT_DOCS &&
                      bytes < SUB_COMMIT_BYTES
                    ) {
                      if (abort.signal.aborted) break;
                      const item = items[next];
                      next += 1;
                      let stage = 'toDocument';
                      try {
                        const out = src.toDocument(item);
                        stage = 'conversion';
                        const itemDocuments: DocumentInput[] = [];
                        const itemRelinks: typeof relink = [];
                        let itemBytes = 0;
                        for (const input of out
                          ? Array.isArray(out)
                            ? out
                            : [out]
                          : []) {
                          if (abort.signal.aborted) throw abortError();
                          // eslint-disable-next-line no-await-in-loop
                          const converted = await deps.convert(
                            input,
                            abort.signal,
                          );
                          itemDocuments.push(converted);
                          itemBytes += textBytes(converted);
                          if (converted.parent)
                            itemRelinks.push({
                              child: {
                                externalId: converted.externalId,
                                type: converted.type,
                              },
                              parent: converted.parent,
                            });
                        }
                        // Publish the whole family only after every document
                        // converted successfully.
                        for (const d of itemDocuments) documents.push(d);
                        for (const link of itemRelinks) relink.push(link);
                        bytes += itemBytes;
                      } catch (err) {
                        if (
                          abort.signal.aborted ||
                          isAbortError(err) ||
                          wireErrorCode(err) ||
                          (err as { code?: unknown })?.code ===
                            'SYNC_READ_ONLY' ||
                          err instanceof ConverterCrashedError ||
                          err instanceof ConverterTimeoutError ||
                          err instanceof ConverterUnavailableError
                        )
                          throw err;
                        batchSkipped += 1;
                        // Connector errors may embed the original item.
                        logs.log(
                          scope,
                          'warn',
                          `skipping source item ${next} in batch (${stage})`,
                        );
                      }
                      // Real event-loop turn between items: toDocument is CPU
                      // work on this thread, and awaits on settled promises
                      // never leave the microtask queue. (timers/promises:
                      // jsdom-based tests have no setImmediate global.)
                      // eslint-disable-next-line no-await-in-loop
                      await nextEventLoopTurn();
                    }
                    if (abort.signal.aborted) break;
                    const last = next >= items.length;
                    // Boundaries fall only between items, so one item's
                    // parent and attachments never split. Only the LAST
                    // sub-commit moves the cursor and applies deletions; it
                    // also re-links children earlier sub-commits landed.
                    // eslint-disable-next-line no-await-in-loop
                    await store.commit(
                      last
                        ? {
                            account: account.id,
                            documents,
                            deletions: batch.deletions,
                            cursor: batch.cursor,
                            status,
                            progress:
                              markEnd() ?? progressAt(items.length, false),
                            error: null,
                            errorScope,
                            relink: relink.length ? relink : undefined,
                          }
                        : {
                            account: account.id,
                            documents,
                            cursor: committedCursor,
                            status,
                            progress: progressAt(next, true),
                            error: null,
                            errorScope,
                          },
                    );
                    // Count this batch once its cursor is durable, even if
                    // an earlier sub-commit had to be replayed.
                    if (last) skippedItems += batchSkipped;
                  } finally {
                    release();
                  }
                } while (next < items.length);
                if (abort.signal.aborted) {
                  await reconciling;
                  return;
                }
                committedCursor = batch.cursor;
                if (trackProgress) {
                  progressDone += items.length;
                  progressEstimate = totalEstimate;
                }
                backfillCommitted = batch.phase === 'backfill';
                if (backfillCommitted) sawBackfill = true;
                retries = 0;
              }
              // abortable() ends the for-await loop the same way whether the
              // source's stream finished naturally OR the signal fired mid-
              // pull — without this check an abort (e.g. stop() during
              // connect()'s upsert-reconnect) would be misread as a clean
              // finish and flip status back to 'live' after stop() already
              // set it to 'paused'.
              if (abort.signal.aborted) {
                await reconciling;
                return;
              }
              // Pull stream ended cleanly: cadence-driven sources rest until
              // the scheduler re-runs them. Let this cycle's reconcile land
              // FIRST: it's concurrent with pull(), so without this await its
              // error commit could race the commit below and get clobbered.
              // A cycle that ran a pass clears only pull's own error here,
              // leaving whatever the pass just recorded.
              await reconciling;
              // Re-check: `await reconciling` is a real suspension point —
              // stop() can land during it, same hazard the abort guard above
              // exists for. Without this, a stop() landing exactly here would
              // still fall through and flip status back to 'live' after
              // stop() already set it to 'paused'.
              if (abort.signal.aborted) return;
              status = 'live';
              await store.commit({
                account: account.id,
                documents: [],
                cursor: ((await store.account(account.id)) ?? account).cursor,
                status,
                progress: progressOpen
                  ? {
                      done: progressDone,
                      totalEstimate: finishedTotal(
                        progressDone,
                        progressEstimate,
                      ),
                      itemBased: true,
                      complete: true,
                    }
                  : undefined,
                error: null,
                errorScope,
                ...(sawBackfill || skippedItems > 0
                  ? {}
                  : { fullPassStartedAt: passStartedAt }),
              });
              return;
            } catch (err) {
              await reconciling;
              if (abort.signal.aborted) return;
              // The role gate closed mid-commit (a lease loss fenced this
              // device): the hold stops this run next; it is not a failure.
              if ((err as { code?: unknown })?.code === 'SYNC_READ_ONLY')
                return;
              const msg = String(err instanceof Error ? err.message : err);
              // Taxonomy branch — keyed on the `code` PROPERTY, never
              // instanceof (extension-proxied errors are rehydrated plain
              // Errors carrying the wire's `code`). 'auth' → 'needsReauth'
              // and stop: retries cannot fix a revoked credential, and the
              // supervisor tick / boot resume skip this status, so only the
              // user's explicit Retry (or a fresh connect) restarts the
              // loop. 'permanent' → 'error' and stop, skipping the pointless
              // 5x backoff. Everything un-coded keeps the transient path.
              const code = sourceErrorCode(err);
              if (code) {
                status = code === 'auth' ? 'needsReauth' : 'error';
                logs.log(
                  scope,
                  'error',
                  code === 'auth'
                    ? `authentication required — sync stopped: ${msg}`
                    : `permanent failure — not retrying: ${msg}`,
                );
                await store.commit({
                  account: account.id,
                  documents: [],
                  cursor: ((await store.account(account.id)) ?? account).cursor,
                  status,
                  error: msg,
                });
                return;
              }
              retries += 1;
              logs.log(
                scope,
                'error',
                `sync failed (retry ${retries}/${SOURCE_MAX_RETRIES}): ${msg}`,
              );
              if (retries >= SOURCE_MAX_RETRIES) {
                status = 'error';
                await store.commit({
                  account: account.id,
                  documents: [],
                  cursor: ((await store.account(account.id)) ?? account).cursor,
                  status,
                  error: msg,
                });
                return;
              }
              try {
                await backoff(retries + 1, abort.signal);
              } catch {
                return;
              }
            }
          }
        })();
      }

      // Settles exactly when the loop is over — finished, errored out, or
      // stopped. The map entry alone can't tell (finished loops stay in the
      // map until stop()), and isRunning() needs the distinction. Two-arg
      // then, not finally: finally() forks a new chain that re-throws done's
      // rejection unhandled (stop()'s own `done.catch` doesn't cover it).
      let settled = false;
      void done.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );

      const handle: Handle & { active(): boolean; syncing(): boolean } = {
        get status() {
          return status;
        },
        active: () => !settled,
        syncing: () =>
          !settled &&
          backfillCommitted &&
          status !== 'error' &&
          !isResting(status),
        async stats() {
          const account2 = await store.account(account.id);
          const done2 = account2?.progress?.done ?? 0;
          return {
            pending: 0,
            done: done2,
            skipped: skippedItems,
            failed: 0,
            deferred: 0,
          };
        },
        async stop() {
          abort.abort();
          status = 'paused';
          await done.catch(() => {});
          // A re-run replaces the map entry with its own handle BEFORE
          // awaiting prev.stop() — deleting unconditionally here would
          // remove the REPLACEMENT's entry, orphaning its loop: nothing
          // could stop it, and the next re-run would find no prev and start
          // a second concurrent loop (two live sockets for socket-holding
          // sources like WhatsApp — a session conflict).
          if (running.get(key) === handle) running.delete(key);
        },
      };
      running.set(key, handle);
      return handle;
    },
  };
}
