// What the parts of the engine share: its limits, its waits and the small
// helpers every loop uses.

import type {
  Credentials,
  DocumentInput,
  Inference,
  Lane,
  LogLevel,
  Query,
  Seq,
  Source,
  Worker,
} from '@shared/contracts';

import { isDbWorkerTransientError } from '../../db/worker-client';

import { type Admission } from '../admission';
import type { CoreStore } from '../store/store';

export interface LogSink {
  log(
    scope: string,
    level: LogLevel,
    msg: string,
    fields?: Record<string, unknown>,
  ): void;
}

export interface EngineDeps {
  store: CoreStore;
  /** #59 §3a: where a new consumer's seed pages are read. Production passes
   *  the read worker (boot's 'other' read plane) so paging never queues behind
   *  ingest; defaults to `store.read`. */
  reads?: Query;
  /** Seed page size — tests only (default SEED_PAGE). */
  seedPageSize?: number;
  sources: { get(id: string): Source | undefined };
  /** The plane. `seeWithMeta` is optional so engine fakes that never call
   *  it keep compiling; a session's `seeWithMeta` throws when absent. */
  inference: Inference & {
    seeWithMeta?(
      image: Uint8Array,
      prompt: string,
      opts?: {
        mime?: string;
        lane?: Lane;
        task?: string;
        signal?: AbortSignal;
      },
    ): Promise<{ text: string; providerId: string; modelId: string }>;
    /** Optional so engine fakes keep compiling; absent = nothing may. */
    mayBecomeReady?(kind: 'see' | 'read'): boolean;
    hasProvider?(kind: 'see' | 'read'): boolean;
  };
  /** The commit-path conversion stage: binary in, markdown out. Deterministic
   *  parsers only — text-poor results are left for a vision worker ('defer').
   *  `signal` cancels a queued or running converter job (pause/stop). */
  convert(input: DocumentInput, signal?: AbortSignal): Promise<DocumentInput>;
  /** #147 background admission. Optional: absent = admit at once. */
  admission?: Pick<Admission, 'acquire'>;
  /** May work leave this device at all? False while the user has background
   *  processing turned off. Absent = yes. */
  lendingAllowed?: () => boolean;
  /** The inference tasks routed to another provider here: a worker naming
   *  one of them is not lent as a whole job. Absent = none. */
  routedTasks?: () => string[];
  logs: LogSink;
  /** Per-source OAuth refreshers. The PLATFORM refreshes tokens before a
   *  session hands them out — no refresh logic in any source. */
  refreshers?: Map<string, (creds: Credentials) => Promise<Credentials | null>>;
}

export const BACKOFF_BASE_MS = 1_000;
export const BACKOFF_CAP_MS = 5 * 60_000;
export const SOURCE_MAX_RETRIES = 5;
/** Consecutive DB-worker-crash retries an infinite feed consumer
 *  (attach/project) tolerates before giving up. The worker supervisor's own
 *  crash-loop breaker converts a persistent crash into a non-transient
 *  DB_WORKER_DEAD long before this budget matters — it exists so a bug in
 *  that classification can never turn a consumer into a hot retry loop. */
export const FEED_RETRY_MAX = 5;

/** Iterate, but stop the moment the signal aborts — even while the source
 *  iterator is parked awaiting new data (the live feed blocks on commits).
 *
 *  Exported for `__tests__/abortable-leak.test.ts` only — the retention this
 *  guards against is invisible through the public engine surface. */
export async function* abortable<T>(
  iterable: AsyncIterable<T>,
  signal: AbortSignal,
): AsyncGenerator<T> {
  const it = iterable[Symbol.asyncIterator]();
  try {
    for (;;) {
      if (signal.aborted) return;
      // The wakeup is armed FRESH each iteration and dropped on every exit
      // path. Racing one long-lived `aborted` promise instead — as this did
      // until 2026-08-09 — leaks: Promise.race subscribes a new reaction to
      // each input on every call, and a promise that never settles (the
      // healthy case: nothing ever aborts) never drains its reaction list. So
      // each iteration left a reaction pinning that iteration's settled race
      // promise, whose result is the yielded value. store.feed() yields up to
      // FEED_BATCH changes carrying whole Documents — markdown included — and
      // the attach/project consumers below iterate forever, so every batch
      // ever read stayed reachable: 3.09 GiB of a 4 GiB heap after ~25h, and
      // a main-process OOM. Same arm-then-drop discipline as feed()'s next().
      let fire!: () => void;
      const woke = new Promise<'aborted'>((resolve) => {
        fire = () => resolve('aborted');
      });
      signal.addEventListener('abort', fire, { once: true });
      try {
        const r = await Promise.race([it.next(), woke]);
        if (r === 'aborted' || r.done) return;
        yield r.value;
      } finally {
        // Also covers the suspended-at-yield case: a consumer that stops
        // iterating runs this through the generator's return path, so a
        // long-lived flaky source can never accrue listeners on the shared
        // per-account signal (Node warns past 10).
        signal.removeEventListener('abort', fire);
      }
    }
  } finally {
    void it.return?.();
  }
}

/** The engine's wait before retry number `n` (1 is the first): one second,
 *  doubling, at most five minutes. Rejects when stopped while waiting. */
export function backoff(n: number, signal: AbortSignal): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-use-before-define
  return sleep(
    Math.min(BACKOFF_BASE_MS * 2 ** (n - 1), BACKOFF_CAP_MS),
    signal,
  );
}

/** Runs `attempt` until it ends, for a consumer of the feed that must outlive
 *  a DB worker crash (a worker's tail, a projection). Such a crash is retried
 *  after `backoff`, up to FEED_RETRY_MAX in a row; `progress()` from the
 *  attempt says something durable happened, so the next crash counts from one
 *  again. Any other error ends the loop through `gaveUp`. Never rejects. */
export async function retryTransient(o: {
  signal: AbortSignal;
  attempt(progress: () => void): Promise<'again' | void>;
  /** An error that is no failure: `stop` ends the loop quietly, `again` runs
   *  the next attempt at once without counting. */
  expected?(err: unknown): 'stop' | 'again' | undefined;
  gaveUp(err: unknown): void;
  retrying(err: unknown, n: number): void;
}): Promise<void> {
  let retries = 0;
  for (;;) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const r = await o.attempt(() => {
        retries = 0;
      });
      if (r === 'again') continue;
      return;
    } catch (err) {
      if (o.signal.aborted) return;
      const known = o.expected?.(err);
      if (known === 'stop') return;
      if (known === 'again') continue;
      if (!isDbWorkerTransientError(err) || retries >= FEED_RETRY_MAX) {
        o.gaveUp(err);
        return;
      }
      retries += 1;
      o.retrying(err, retries);
      try {
        // eslint-disable-next-line no-await-in-loop
        await backoff(retries, o.signal);
      } catch {
        return; // stopped while backing off
      }
    }
  }
}

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('aborted'));
      return;
    }
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new Error('aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Mass-archive breaker thresholds: a reconcile diff that would archive more
 *  than MASS_ARCHIVE_RATIO of the account's live docs AND more than
 *  MASS_ARCHIVE_MIN_DOCS absolute is refused unless the account's config
 *  just changed. Small corpora (≤ the floor) stay breaker-free — a 3-doc
 *  test account archiving 2 is normal churn, not a listing bug. */
export const MASS_ARCHIVE_MIN_DOCS = 100;
export const MASS_ARCHIVE_RATIO = 0.5;

/** A one-shot pass on the mass-archive breaker (spec §5.6). `full` waives
 *  both refusals (the pass right after a Save that archived, a connect, a
 *  config edit). `ratio` waives only the >50% arm — the empty-listing refusal
 *  stays armed — and is what a first scope declaration or an unchanged
 *  re-save earns: a legitimate shrink, never an excuse for a broken listing. */
export type AllowanceKind = 'full' | 'ratio';

/** The scope ids an account's config declares, or `null` when it declares
 *  none. `folderRoots` (folder-scoped connectors), then the Drive-style
 *  `roots`, then local-folder `paths` — whichever is an array first. */
export function declaredScopeIds(
  config: Record<string, unknown>,
): string[] | null {
  const { folderRoots, roots, paths } = config;
  if (Array.isArray(folderRoots))
    return folderRoots.map((r) => String((r as { id: unknown }).id));
  if (Array.isArray(roots))
    return roots.map((r) =>
      String((r as { rootFolderId: unknown }).rootFolderId),
    );
  if (Array.isArray(paths) && paths.every((p) => typeof p === 'string'))
    return paths as string[];
  return null;
}
/** How many listing refs reconcile hands the store at a time. This is the ONLY
 *  reconcile structure that ever sits on this thread, so it — not the account —
 *  bounds the pass's memory. A connector may yield pages of any size; they get
 *  re-chunked to this. */
export const RECONCILE_STAGE_BATCH = 10_000;

/** Deferred entries pulled — and Documents materialized — per re-drive page.
 *  The re-drive's peak memory is a function of THIS, never of the backlog
 *  size: an unbounded read of a 2.1M-entry vision backlog put ~2 GB of live
 *  Documents on the main heap and killed the process (2026-08-24). Matched to
 *  FEED_BATCH, the live tail's equivalent bound. */
export const REDRIVE_PAGE = 500;
/** #59 §3a: live documents per seed page (one read-worker call each). */
export const SEED_PAGE = 500;

/** #147 §4 bounded writer units: a sub-commit (or a consumer flush) closes
 *  once it holds this much markdown/text … */
export const SUB_COMMIT_BYTES = 8 * 1024 * 1024;
/** A re-drive saves what it has at least this often. Model work (a picture
 *  description, a transcript) takes seconds per file and writes little text:
 *  by bytes alone a page of 500 files was held in memory for over an hour,
 *  nothing showed as done, and a quit lost all of it. */
export const REDRIVE_SAVE_EVERY_MS = 30_000;
/** … or this many documents — whichever comes first, and only ever at a
 *  source-item boundary. */
export const SUB_COMMIT_DOCS = 50;

/** UTF-8 bytes of the markdown a document carries into a writer unit — a
 *  real byte count: `.length` counts UTF-16 code units, which lets CJK text
 *  reach ~3× the bound before a flush. */
export const textBytes = (d: { markdown?: string | null }): number =>
  Buffer.byteLength(d.markdown ?? '', 'utf8');

/** What one worked change records in its work_ledger row — the store's own
 *  outcome union, which `workOne` hands back for its caller to record. */
export type LedgerOutcome = NonNullable<
  Parameters<CoreStore['ledgerRecord']>[3]
>;
export type LedgerEntry = Parameters<CoreStore['ledgerRecordMany']>[1][number];

/** Derives a worker's ledger consumer key. MUST be derived (never a hard-coded
 *  constant): the engine keys deferred work as `worker:<name>:v<version>`, so
 *  a caller that hard-codes this string desyncs the moment a worker's
 *  `version` bumps — deferred work then accrues under the new key while the
 *  caller keeps querying the old, now-permanently-empty one. */
export const workerConsumerName = (
  w: Pick<Worker, 'name' | 'version'>,
): string => `worker:${w.name}:v${w.version}`;

/** The config keys the folder-scope path owns. `roots` and `paths` are R1's
 *  one-train legacy mirrors of `folderRoots`, written by CORE (A-2) in the v3
 *  migration and in `applyFolderScope`; an old Marketplace connector reads
 *  them, so they must move together with the canonical key or the two shapes
 *  desync. TODO(folder-scope-train-2): drop the legacy mirror keys. */
export const SCOPE_KEYS = ['folderRoots', 'roots', 'paths'] as const;

export function pickScopeKeys(
  config: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of SCOPE_KEYS)
    if (Object.prototype.hasOwnProperty.call(config, key))
      out[key] = config[key];
  return out;
}

/** What a deferred-work re-drive did. `{ skipped: 'rekey-pending' }`: the
 *  one-shot ledger re-key repair (#59 §0) has not finished, so nothing ran
 *  and nothing was recorded; the repair's completion wakes the re-drive. */
export type RedriveResult = { skipped: 'rekey-pending' } | undefined;

/** A worker that can name the changes it should have worked and has no
 *  ledger outcome for (the feed passed them by): a page of their seqs after
 *  `after`, oldest first, at most `limit`. The engine works them on the
 *  worker's cadence (`rerunMissed`). */
export type WorkerWithMissed = Worker & {
  missed(q: { consumer: string; after: Seq; limit: number }): Promise<Seq[]>;
};
