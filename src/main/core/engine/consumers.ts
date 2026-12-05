// The consumers of the change feed: a worker's live tail, its re-drives,
// seeding a new consumer, and lending whole jobs to another device.

import type {
  Change,
  Document,
  DocumentInput,
  EnrichInput,
  Handle,
  Seq,
  SyncStatus,
  Worker,
  WorkerSession,
  WorkLender,
  WorkOutcome,
} from '@shared/contracts';

import { seedConsumerName } from '../store/maintenance-keys';
import { FetchDeferredError } from './fetch-deferred';
import {
  FEED_RETRY_MAX,
  abortable,
  backoff,
  retryTransient,
  REDRIVE_PAGE,
  SEED_PAGE,
  SUB_COMMIT_BYTES,
  REDRIVE_SAVE_EVERY_MS,
  textBytes,
  type LedgerOutcome,
  type LedgerEntry,
  workerConsumerName,
  type RedriveResult,
  type WorkerWithMissed,
} from './shared';
import type { EngineContext } from './context';

export function createConsumers(ctx: EngineContext) {
  const {
    deps,
    store,
    logs,
    admission,
    running,
    activeRedrives,
    attachedWorkers,
    makeSession,
  } = ctx;

  /** Run one change through a worker with bounded retries. Returns emitted
   *  docs and enrich batch, plus the ledger outcome and attempt count — the
   *  CALLER records them, so it can order that write against its commit of
   *  the output (the re-drive has no cursor: its ledger row is its only
   *  driver, and must not say 'done' before the output is durable). */
  let workLender: WorkLender | null = null;
  /** This attempt runs on a helping device: a lendable worker the lender
   *  takes, a document change, processing not turned off, and none of the
   *  worker's tasks routed elsewhere on this device (a helper would answer
   *  with its own model instead of the routed one). */
  const lendsJob = (worker: Worker, change: Change): boolean => {
    if (!workLender || worker.lendable !== true) return false;
    if (change.kind !== 'document') return false;
    if (deps.lendingAllowed && !deps.lendingAllowed()) return false;
    if (!workLender.takes(worker.name)) return false;
    const routed = deps.routedTasks?.() ?? [];
    return !(worker.tasks ?? []).some((t) => routed.includes(t));
  };

  const workOne = async (
    worker: Worker,
    change: Change,
    signal: AbortSignal,
    /** The unit kind a worker's `session.admit()` acquires here. */
    admitKind: 'convert' | 'redrive',
  ): Promise<{
    docs: DocumentInput[];
    enrich: EnrichInput[];
    attempts: number;
    outcome: LedgerOutcome;
  }> => {
    const scope = `worker:${worker.name}`;
    const maxAttempts = worker.maxAttempts ?? 3;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      // Fresh accumulators AND a fresh session object per attempt: workers are
      // third-party extension code, and a failed attempt can leave a dangling
      // background promise running (e.g. an un-awaited setTimeout/then chain)
      // that calls session.emit()/enrich() after its attempt already threw.
      // With a shared session across attempts that late call would push into
      // the SAME array the next attempt is accumulating into, polluting the
      // retry's committed output. Rebinding `session` each iteration means a
      // dangling call from a dead attempt writes into an orphaned array that
      // nothing ever reads — never into the array the live attempt returns.
      const emitted: DocumentInput[] = [];
      const enriched: EnrichInput[] = [];
      const session: WorkerSession = {
        signal,
        inference(prompt, opts) {
          return deps.inference.complete(prompt, {
            ...opts,
            lane: 'background',
            signal,
          });
        },
        see(image, prompt, opts) {
          return deps.inference.see(image, prompt, {
            ...opts,
            lane: 'background',
            signal,
          });
        },
        seeWithMeta(image, prompt, opts) {
          if (!deps.inference.seeWithMeta) {
            throw new Error('inference.seeWithMeta is not wired');
          }
          return deps.inference.seeWithMeta(image, prompt, {
            ...opts,
            lane: 'background',
            signal,
          });
        },
        read(image, opts) {
          return deps.inference.read(image, {
            ...opts,
            lane: 'background',
            signal,
          });
        },
        hear(audio, opts) {
          return deps.inference.hear(audio, {
            ...opts,
            lane: 'background',
            signal,
          });
        },
        async fetchBytes(doc: Document) {
          const account = await store.account(doc.accountId);
          if (!account) return null;
          const source = deps.sources.get(account.source);
          // Workers attach before sources register (bundled sources a few
          // steps later in boot, extension sources when their host comes
          // up). Not-yet-registered is transient — a null here would read as
          // "the source cannot serve these bytes" and end the doc for good.
          if (!source)
            throw new FetchDeferredError(
              `source '${account.source}' is not registered yet`,
            );
          if (!source.fetchBytes) return null;
          // Needs re-auth: don't hammer the provider (an IMAP login per doc
          // each re-drive is what gets accounts throttled or locked). Park
          // until the user reconnects.
          if (account.status === 'needsReauth')
            throw new FetchDeferredError(
              `${account.source} account needs re-authentication`,
            );
          try {
            return await source.fetchBytes(
              makeSession(account, signal, scope),
              doc,
            );
          } catch (err) {
            if (signal.aborted) throw err;
            throw new FetchDeferredError(
              `${account.source} fetchBytes failed: ${String(err)}`,
              { cause: err },
            );
          }
        },
        async bump(key: string) {
          if (change.kind !== 'document')
            throw new Error('bump() needs a document change');
          return store.bumpAttempt(
            workerConsumerName(worker),
            change.document.id,
            key,
          );
        },
        mayBecomeReady: (kind) =>
          deps.inference.mayBecomeReady?.(kind) ?? false,
        hasProvider: (kind) => deps.inference.hasProvider?.(kind) ?? true,
        admit: () => admission.acquire(admitKind, signal),
        emit(doc) {
          emitted.push(doc);
        },
        enrich(e) {
          enriched.push(e);
        },
        log(level, msg) {
          logs.log(scope, level, msg);
        },
      };
      // Decided once for the attempt: a job that went to a helper is never
      // also run here because the answer to "lend?" changed while it ran.
      const lent = lendsJob(worker, change);
      try {
        let outcome: WorkOutcome;
        if (lent) {
          // Another device runs the whole job; this one only serves it the
          // bytes and writes what comes back.
          if (!workLender!.ready(worker.name)) {
            return { docs: [], enrich: [], attempts: 0, outcome: 'deferred' };
          }
          const r = await workLender!.run(
            { worker: worker.name, version: worker.version, change },
            {
              fetchBytes: (id) =>
                change.kind === 'document' && id === change.document.id
                  ? session.fetchBytes(change.document)
                  : Promise.resolve(null),
              bump: (key) => session.bump(key),
              signal,
            },
          );
          emitted.push(...r.docs);
          enriched.push(...r.enrich);
          outcome = r.outcome;
        } else {
          outcome = (await worker.work(change, session)) ?? 'done';
        }
        if (outcome === 'retry') {
          const retried = await store.ledgerRetry(
            workerConsumerName(worker),
            change.seq,
          );
          if (retried.outcome === 'failed')
            logs.log(
              scope,
              'warn',
              `visual document failed after 4 attempts at seq ${change.seq}`,
            );
          return { docs: [], enrich: [], ...retried };
        }
        return {
          docs: emitted,
          enrich: enriched,
          attempts: outcome === 'defer' ? 0 : attempt,
          outcome: outcome === 'defer' ? 'deferred' : outcome,
        };
      } catch (err) {
        if (signal.aborted) throw err;
        if (lent && (err as Error)?.name === 'LaneClosedError') {
          // The helper cannot take it, or stopped answering. It may still be
          // working on it, so the change is parked: nothing is retried in
          // this pass, here or on another device. (A failure the helper
          // reports is different: it has finished, and counts as an attempt.)
          logs.log(scope, 'info', `deferred seq ${change.seq}: ${String(err)}`);
          return { docs: [], enrich: [], attempts: 0, outcome: 'deferred' };
        }
        if (
          err instanceof FetchDeferredError ||
          (err as Error)?.name === 'FetchDeferredError'
        ) {
          // Bytes unavailable right now — park for the re-drive rather than
          // burn retries into a terminal 'failed' (see fetch-deferred.ts).
          logs.log(
            scope,
            'warn',
            `deferred seq ${change.seq}: ${(err as Error).message}`,
          );
          // attempts 0, like a worker's own 'defer': the re-drive's backoff
          // is for 'retry' rows only, and would hide this one for minutes
          // (or for good, past its third step).
          return {
            docs: [],
            enrich: [],
            attempts: 0,
            outcome: 'deferred',
          };
        }
        logs.log(
          scope,
          'warn',
          `attempt ${attempt}/${maxAttempts} failed at seq ${change.seq}: ${String(err)}`,
        );
        if (attempt === maxAttempts) {
          // A failed final attempt must not commit its half-finished output.
          // Returning the accumulated emit/enrich would persist a partial
          // document (or clobber an existing one via enrich) under a 'failed'
          // outcome. Drop it: the caller records the failure, the cursor moves
          // on, and nothing partial lands.
          return { docs: [], enrich: [], attempts: attempt, outcome: 'failed' };
        }
        await backoff(attempt + 1, signal);
      }
    }
    // Unreachable unless maxAttempts < 1 (the loop always returns from
    // within on a success, on the final failed attempt, or on abort). No
    // attempt ran, so nothing was worked: record it as failed.
    return { docs: [], enrich: [], attempts: 0, outcome: 'failed' };
  };

  /** Works one page of changes for one worker: the ONE loop behind the live
   *  tail and the re-drives. A document is worked once per page, the output
   *  is committed in bounded, admitted units, and each change's outcome goes
   *  to the ledger. The two callers differ in when, on purpose:
   *
   *  - `tail` has a cursor. Each outcome is recorded as soon as it is known
   *    and the last commit of the page carries the cursor, so a crash in
   *    between replays the page. A stop drops the page: the cursor stays and
   *    the documents already worked have their crash counters cleared.
   *  - `redrive` has none: the ledger row is its only driver, so the page's
   *    rows are written in one statement only after its output is committed
   *    (and at least every REDRIVE_SAVE_EVERY_MS, so slow model work is not
   *    lost to a quit). It never writes the consumer's cursor: that could
   *    rewind a live tail that advanced meanwhile (#147 §4).
   *
   *  False when stopped before the page was through. */
  const drainPage = async (
    worker: Worker,
    consumer: string,
    changes: readonly Change[],
    signal: AbortSignal,
    mode:
      | { kind: 'tail' }
      /** `resolved`: ledger rows already decided for this page. */
      | { kind: 'redrive'; resolved: LedgerEntry[] },
  ): Promise<boolean> => {
    const tail = mode.kind === 'tail';
    const unit = tail ? 'convert' : 'redrive';
    let emitted: DocumentInput[] = [];
    let enrich: EnrichInput[] = [];
    let clear: string[] = [];
    let staged = 0;
    // One doc, one work() per page: the feed and changesAt materialize every
    // change row as the doc's CURRENT row, so a replay hands the worker
    // identical copies. Working each would repeat the cost and trip
    // session.bump fences without any crash.
    const seen = new Set<string>();
    const batchStart: Seq = tail ? await store.consumerCursor(consumer) : 0;
    let cursor: Seq = batchStart;
    // Docs whose work() RETURNED in this page of the tail. A stop drops the
    // page (re-worked next start), but none of them crashed the process:
    // clear their session.bump counters so a quit is never counted as a
    // parser crash. The cursor stays put.
    const worked: string[] = [];
    const dropBatch = () =>
      tail && worked.length
        ? store
            .commit({ consumer, cursor: batchStart, clearAttempts: worked })
            .catch(() => {})
        : undefined;
    const ledger: LedgerEntry[] = tail ? [] : [...mode.resolved];
    let savedAt = Date.now();
    /** One bounded consumer write (#147 §4), always an admitted unit —
     *  acquired right before the commit, released right after it — including
     *  the tail's final commit when it carries only the cursor (spec §4:
     *  every flush is admitted). `cursorAfter` only on that final commit: an
     *  intermediate flush leaves consumers.cursor untouched (CommitBatch
     *  contract). */
    const flush = async (cursorAfter?: Seq): Promise<void> => {
      const hasOutput =
        emitted.length > 0 || enrich.length > 0 || clear.length > 0;
      if (!hasOutput && cursorAfter === undefined) return;
      let release: () => void;
      try {
        release = await admission.acquire(unit, signal);
      } catch (err) {
        if (signal.aborted) await dropBatch();
        throw err;
      }
      try {
        await store.commit({
          consumer,
          ...(cursorAfter !== undefined ? { cursor: cursorAfter } : {}),
          documents: emitted.length ? emitted : undefined,
          enrich: enrich.length ? enrich : undefined,
          clearAttempts: clear.length ? clear : undefined,
        });
      } finally {
        release();
      }
      emitted = [];
      enrich = [];
      clear = [];
      staged = 0;
    };
    /** Commit the output so far, THEN resolve its ledger entries. */
    const save = async (): Promise<void> => {
      await flush();
      savedAt = Date.now();
      if (signal.aborted || !ledger.length) return;
      await store.ledgerRecordMany(consumer, ledger.splice(0));
    };
    const skip = (change: Change): void => {
      // The tail moves on. For a re-drive a change that needs this worker no
      // longer (it gained real text, was archived, or is a second row of a
      // document already worked) is resolved for good, or it would be
      // selected again on every cadence.
      if (tail) cursor = change.seq;
      else ledger.push({ seq: change.seq, attempts: 0, outcome: 'skip' });
    };
    for (const change of changes) {
      if (signal.aborted) {
        // eslint-disable-next-line no-await-in-loop
        await dropBatch();
        return false;
      }
      let matched = false;
      if (tail) {
        // A matcher throw is a worker bug over untrusted connector metadata,
        // not a store failure — contained here so one poisoned document
        // can't stop the loop permanently (the commit below still advances
        // the cursor past it).
        try {
          matched = worker.matches(change);
        } catch (err) {
          logs.log(
            `worker:${worker.name}`,
            'warn',
            `matches() threw on seq ${change.seq} — treated as non-match: ${String(err)}`,
          );
        }
      } else {
        // changesAt materializes the CURRENT document: re-check, since
        // running workOne anyway would re-OCR and OVERWRITE fresh content.
        matched = worker.matches(change);
      }
      if (!matched) {
        skip(change);
        continue;
      }
      // Only MATCHED document changes enter `seen`.
      if (change.kind === 'document') {
        if (seen.has(change.document.id)) {
          skip(change);
          continue;
        }
        seen.add(change.document.id);
      }
      // eslint-disable-next-line no-await-in-loop
      const r = await workOne(worker, change, signal, unit);
      if (tail) {
        if (change.kind === 'document') worked.push(change.document.id);
        // eslint-disable-next-line no-await-in-loop
        await store.ledgerRecord(consumer, change.seq, r.attempts, r.outcome);
      } else {
        ledger.push({
          seq: change.seq,
          attempts: r.attempts,
          outcome: r.outcome,
        });
      }
      emitted.push(...r.docs);
      enrich.push(...r.enrich);
      if (r.outcome === 'done' && change.kind === 'document')
        clear.push(change.document.id);
      staged +=
        r.docs.reduce((n, d) => n + textBytes(d), 0) +
        r.enrich.reduce((n, e) => n + textBytes(e), 0);
      // eslint-disable-next-line no-await-in-loop
      if (staged >= SUB_COMMIT_BYTES) await flush();
      else if (!tail && Date.now() - savedAt >= REDRIVE_SAVE_EVERY_MS)
        // eslint-disable-next-line no-await-in-loop
        await save();
      if (tail) cursor = change.seq;
    }
    if (tail) {
      await flush(cursor);
      return true;
    }
    await flush();
    if (signal.aborted) return false; // before the ledger write
    // Only now resolve the page's ledger entries — its skips and worked
    // outcomes in ONE statement (one round trip per entry was 2.1M of them
    // through the DB worker bridge). A crash between the commit and this
    // write leaves the entries as they were and the next re-drive re-works
    // them: at-least-once, by design.
    if (ledger.length) await store.ledgerRecordMany(consumer, ledger);
    return true;
  };

  /** A re-drive: pages of a worker's own backlog (`page` names the seqs
   *  after a watermark), each drained like the tail drains the feed.
   *
   *  No re-drive starts once stopAll() began, also across the re-key await,
   *  and a running one is registered so stopAll() aborts and awaits it
   *  before teardown. #59 §0: until every deferred row is keyed on its
   *  document's current seq, a re-drive could resolve a stale seq to nothing
   *  and skip it for good, or race the repair: a no-op until then; the
   *  repair's completion wakes us. */
  const redrive = async (
    worker: Worker,
    page: (consumer: string, after: Seq, limit: number) => Promise<Seq[]>,
  ): Promise<RedriveResult> => {
    if (ctx.stopping) return undefined;
    if (!(await store.ledgerRekeyed())) return { skipped: 'rekey-pending' };
    // The gate awaited the store: stopAll() may have begun meanwhile.
    if (ctx.stopping) return undefined;
    const consumer = workerConsumerName(worker);
    const abort = new AbortController();
    let finished!: () => void;
    const entry = {
      abort,
      done: new Promise<void>((r) => {
        finished = r;
      }),
    };
    activeRedrives.add(entry);
    try {
      // Keyset paging over the backlog, NOT a snapshot of it: both the seq
      // list and the materialized page are bounded by REDRIVE_PAGE, so peak
      // footprint is a function of the page size and never of the backlog
      // (2,136,099 deferred entries once made ~2 GB of live main heap).
      //
      // `after` advances monotonically, which is also what terminates the
      // loop: an entry that defers AGAIN sits below the watermark, so this
      // run will not re-select it and spin forever. The next scheduled
      // re-drive picks it up.
      let after: Seq = 0;
      for (;;) {
        if (abort.signal.aborted) return undefined; // between pages
        // eslint-disable-next-line no-await-in-loop
        const seqs = await page(consumer, after, REDRIVE_PAGE);
        if (seqs.length === 0) return undefined;
        after = seqs[seqs.length - 1];
        // eslint-disable-next-line no-await-in-loop
        const changes = await store.changesAt(seqs);
        // #59 §0: a seq no document carries any more resolves to nothing:
        // the document was purged, or changed and was fed again under its
        // new seq. Resolve the row terminally so it stops being selected.
        const found = new Set(changes.map((c) => c.seq));
        const resolved: LedgerEntry[] = seqs
          .filter((seq) => !found.has(seq))
          .map((seq) => ({ seq, attempts: 0, outcome: 'skip' }));
        // eslint-disable-next-line no-await-in-loop
        const drained = await drainPage(
          worker,
          consumer,
          changes,
          abort.signal,
          {
            kind: 'redrive',
            resolved,
          },
        );
        if (!drained) return undefined;
      }
    } catch (err) {
      // Stopped mid-page: nothing of this page was recorded in the ledger,
      // so its entries are found again by the next run.
      if (abort.signal.aborted) return undefined;
      throw err;
    } finally {
      activeRedrives.delete(entry);
      finished();
    }
  };

  /** #59 §3a: seed `consumer` from `documents` instead of replaying the whole
   *  change log. Runs when the consumer has no row, a half-done seed
   *  (`seed:<consumer>` exists), or a cursor below the published prune
   *  floor. The real row sits at `h0` (head at seed start) from the first
   *  moment, so `pending` and the prune floor are right while seeding; a
   *  document that changes meanwhile comes again through feed(h0), which is
   *  idempotent (emissions key on (consumer, seq)). Returns false when
   *  stopped mid-seed — the seed row keeps the last committed page.
   *  A half-done seed resumes ONLY while its snapshot is still feedable: the
   *  real row exists and h0 >= the published floor. Otherwise (the retired
   *  sweep dropped the real row, or pruning passed h0 while the consumer was
   *  away) feed(h0) would start inside a deleted interval, so the seed
   *  restarts at the current head. */
  const seedConsumer = async (
    worker: Worker,
    consumer: string,
    signal: AbortSignal,
  ): Promise<boolean> => {
    const cursor = await store.consumerRow(consumer);
    const floor = (await store.changesFloor()) ?? 0;
    const seed = await store.consumerRow(seedConsumerName(consumer));
    const feedable = cursor !== null && cursor >= floor;
    if (feedable && seed === null) return true; // nothing to seed
    let after: Seq = seed ?? 0;
    if (!feedable) {
      // beginSeed resets seed:<consumer> to 0 with the new h0.
      await store.beginSeed(consumer, await store.headSeq());
      after = 0;
    }
    const h0 = await store.consumerCursor(consumer);
    const reads = deps.reads ?? store.read;
    const pageSize = deps.seedPageSize ?? SEED_PAGE;
    let gateClosed = false;
    try {
      for (;;) {
        if (signal.aborted) return false;
        // eslint-disable-next-line no-await-in-loop
        const page = await reads.seedPage!({
          afterSeq: after,
          throughSeq: h0,
          limit: pageSize,
        });
        if (page.length === 0) break;
        let emitted: DocumentInput[] = [];
        let enrich: EnrichInput[] = [];
        let clear: string[] = [];
        let ledger: LedgerEntry[] = [];
        let staged = 0;
        const worked: string[] = [];
        // As attach's dropBatch: nothing crashed, so clear the session.bump
        // counters of what returned. The seed cursor stays put and the
        // unflushed ledger entries are discarded with their outputs. No
        // consumer cursor: the real row stays at h0 (#147 §4 contract).
        const dropPage = () =>
          worked.length
            ? store.commit({ consumer, clearAttempts: worked }).catch(() => {})
            : undefined;
        /** One bounded seed write: an admitted `convert` unit like every
         *  consumer flush (#147 §4). It carries the outputs and the ledger
         *  outcomes worked so far in ONE transaction, under the REAL consumer
         *  (its synthetic worker account), and never a consumer `cursor` — the
         *  real row stays at h0 (#59 §3a). Only the page's last flush carries
         *  `seedCursor`: a crash after an intermediate flush re-works the page
         *  from the old seed cursor (idempotent: emissions key on
         *  (consumer, seq), the ledger upserts). */
        const flush = async (seedCursor?: Seq): Promise<void> => {
          const hasOutput =
            emitted.length > 0 ||
            enrich.length > 0 ||
            clear.length > 0 ||
            ledger.length > 0;
          if (!hasOutput && seedCursor === undefined) return;
          let release: () => void;
          try {
            release = await admission.acquire('convert', signal);
          } catch (err) {
            if (signal.aborted) await dropPage();
            throw err;
          }
          try {
            await store.commit({
              consumer,
              ...(seedCursor !== undefined ? { seedCursor } : {}),
              ledger: ledger.length ? ledger : undefined,
              documents: emitted.length ? emitted : undefined,
              enrich: enrich.length ? enrich : undefined,
              clearAttempts: clear.length ? clear : undefined,
            });
          } catch (err) {
            // A closed role gate mid-commit: seedConsumer stops silently.
            if ((err as { code?: unknown })?.code === 'SYNC_READ_ONLY')
              gateClosed = true;
            throw err;
          } finally {
            release();
          }
          emitted = [];
          enrich = [];
          clear = [];
          ledger = [];
          staged = 0;
        };
        for (const document of page) {
          if (signal.aborted) {
            // eslint-disable-next-line no-await-in-loop
            await dropPage();
            return false;
          }
          const change: Change = {
            seq: document.seq,
            kind: 'document',
            document,
          };
          let matched = false;
          try {
            matched = worker.matches(change);
          } catch (err) {
            logs.log(
              `worker:${worker.name}`,
              'warn',
              `matches() threw on seq ${change.seq} — treated as non-match: ${String(err)}`,
            );
          }
          if (!matched) continue;
          // eslint-disable-next-line no-await-in-loop
          const r = await workOne(worker, change, signal, 'convert');
          worked.push(document.id);
          ledger.push({
            seq: change.seq,
            attempts: r.attempts,
            outcome: r.outcome,
          });
          emitted.push(...r.docs);
          enrich.push(...r.enrich);
          if (r.outcome === 'done') clear.push(document.id);
          staged +=
            r.docs.reduce((n, d) => n + textBytes(d), 0) +
            r.enrich.reduce((n, e) => n + textBytes(e), 0);
          // eslint-disable-next-line no-await-in-loop
          if (staged >= SUB_COMMIT_BYTES) await flush();
        }
        after = page[page.length - 1].seq;
        // The page's last flush: its remaining outputs and ledger outcomes
        // plus the seed progress, in one transaction. A crash before it
        // re-works the page from the old seed cursor; after it, every deferral
        // behind the seed cursor already has its retry row.
        // eslint-disable-next-line no-await-in-loop
        await flush(after);
      }
      await store.endSeed(consumer);
      return true;
    } catch (err) {
      if (gateClosed) return false;
      throw err;
    }
  };

  return {
    setWorkLender(l: WorkLender | null): void {
      workLender = l;
    },
    /** A helper runs this worker's jobs right now. */
    lendsWork(worker: Worker): boolean {
      return (
        !!workLender &&
        worker.lendable === true &&
        !(deps.lendingAllowed && !deps.lendingAllowed()) &&
        workLender.takes(worker.name) &&
        workLender.ready(worker.name) &&
        !(worker.tasks ?? []).some((t) =>
          (deps.routedTasks?.() ?? []).includes(t),
        )
      );
    },

    attach(worker: Worker): Handle {
      const consumer = workerConsumerName(worker);
      const abort = new AbortController();
      let stopped = false;

      // The feed loop is an INFINITE consumer: one uncaught store rejection
      // would otherwise settle `done` and silently halt background processing
      // until app restart. The consumer cursor is durable and delivery is
      // at-least-once, so a DB-worker crash (coded transient by the worker
      // supervisor) is survivable by construction: back off and resume from
      // the committed cursor. Anything else — including DB_WORKER_DEAD after
      // the supervisor gave up — still stops the loop, as before.
      const done = retryTransient({
        signal: abort.signal,
        attempt: async (progress) => {
          // #59 §3a: a consumer with no row, a half-done seed, or a cursor
          // below the pruned floor is seeded from `documents` first.
          if (!(await seedConsumer(worker, consumer, abort.signal))) return;
          const start = await store.consumerCursor(consumer);
          for await (const changes of abortable(
            store.feed(start),
            abort.signal,
          )) {
            if (abort.signal.aborted) return;
            const drained = await drainPage(
              worker,
              consumer,
              changes,
              abort.signal,
              { kind: 'tail' },
            );
            if (!drained) return;
            progress(); // durable progress — a later crash starts fresh
          }
          // feed ended: only abortable() exhausting on abort
        },
        // A commit that raced the fence: the hold stops this worker.
        expected: (err) =>
          (err as { code?: unknown })?.code === 'SYNC_READ_ONLY'
            ? 'stop'
            : undefined,
        gaveUp: (err) =>
          logs.log(`worker:${worker.name}`, 'error', `stopped: ${String(err)}`),
        retrying: (err, n) =>
          logs.log(
            `worker:${worker.name}`,
            'warn',
            `feed interrupted by a DB worker crash — resuming (${n}/${FEED_RETRY_MAX}): ${String(err)}`,
          ),
      });

      // Worker keys never reach isRunning() (it prefixes 'account:'), but the
      // shared running map's shape asks every entry to answer active().
      // Two-arg then, not finally — see the account-loop twin above.
      let settled = false;
      void done.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );

      const handle: Handle & { active(): boolean } = {
        active: () => !settled,
        get status() {
          return stopped ? ('paused' as SyncStatus) : ('live' as SyncStatus);
        },
        async stats() {
          const c = await store.ledgerCounts(consumer);
          const pending = Math.max(
            0,
            (await store.headSeq()) - (await store.consumerCursor(consumer)),
          );
          return {
            pending,
            done: c.done,
            skipped: c.skip,
            failed: c.failed,
            deferred: c.deferred,
          };
        },
        async stop() {
          stopped = true;
          abort.abort();
          await done.catch(() => {});
          running.delete(consumer);
          attachedWorkers.delete(consumer);
        },
      };
      running.set(consumer, handle);
      attachedWorkers.add(consumer);
      return handle;
    },

    activeConsumers(): string[] {
      return [...attachedWorkers];
    },

    /** The changes the worker itself says the feed passed without an
     *  outcome (`missed`), worked like its deferred ones. A worker that
     *  declares none has nothing to repair. */
    async rerunMissed(worker: Worker): Promise<RedriveResult> {
      const { missed } = worker as Partial<WorkerWithMissed>;
      if (!missed) return undefined;
      return redrive(worker, (consumer, after, limit) =>
        missed({ consumer, after, limit }),
      );
    },

    async rerunDeferred(worker: Worker): Promise<RedriveResult> {
      return redrive(worker, (consumer, after, limit) =>
        store.ledgerDeferred(consumer, after, limit),
      );
    },
  };
}
