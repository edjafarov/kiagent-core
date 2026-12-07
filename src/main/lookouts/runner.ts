/**
 * Schedules the lookout passes. Two jobs from `createJobs`:
 *  - `lookouts.recover` (`kind: 'recover'`): tells the firings a crash or a
 *    change of leader left pending, at start and on taking the lead.
 *  - `lookouts.evaluate`: wakes when the earliest lookout is due. A run first
 *    retries the pending firings and expires lookouts past their end, and only
 *    then asks any source; it takes every due lookout in turn.
 *
 * `createJobs` runs one job at a time and holds the others back while recovery
 * of a start or a promotion runs, but not across a quick change of role, so
 * the two jobs also go through one promise chain here: a pass and a recovery
 * never overlap, and neither do two passes.
 *
 * Only the leading device evaluates. A pass that says "not the leading device"
 * ends the run without writing or rescheduling anything; taking the lead again
 * restarts the job.
 */
import {
  createJobs,
  type Jobs,
  type JobsDeps,
  type JobsRole,
} from '../../shared/extension-jobs';
import type { PassResult } from './evaluate';
import type { BlockRegistry } from './registry';
import type { LookoutsService } from './service';
import type { LookoutStoreClient } from './store-client';

export const RECOVER_JOB = 'lookouts.recover';
export const EVALUATE_JOB = 'lookouts.evaluate';
export const NOT_LEADING = 'not the leading device';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
/** Corpus changes wake the lookouts that follow the corpus at most this often:
 *  the first change wakes at once, the changes of the next minute are
 *  coalesced into one wake at its end. */
const CORPUS_GAP_MS = MIN;
const FIRINGS_KEPT_MS = 90 * DAY;
const RUNS_KEPT_MS = 30 * DAY;
const DRAFTS_KEPT_MS = DAY;

const isReadOnly = (e: unknown): boolean =>
  (e as { code?: unknown } | null)?.code === 'SYNC_READ_ONLY' ||
  (e as { name?: unknown } | null)?.name === 'SyncReadOnly';

/** The leader role for `createJobs`, from the sync service: this device leads
 *  while it is not read-only, and the open and close hooks run when the role
 *  changes (the same change `sync.role` tells the extensions). */
export function jobsRole(sync: {
  readOnly(): boolean;
  onRole(cb: (role: { leader: boolean }) => void): void;
}): JobsRole {
  const openers: (() => void)[] = [];
  const closers: (() => void)[] = [];
  let led = !sync.readOnly();
  sync.onRole((role) => {
    if (role.leader === led) return;
    led = role.leader;
    for (const fn of led ? openers : closers) fn();
  });
  return {
    isLeader: () => !sync.readOnly(),
    onOpen: (fn) => void openers.push(fn),
    onClose: (fn) => void closers.push(fn),
  };
}

export interface LookoutRunner {
  start(): void;
  stop(): Promise<void>;
  /** Runs an evaluation now (what a wake-up does). */
  trigger(): Promise<void>;
}

export function createLookoutRunner(d: {
  store: LookoutStoreClient;
  evaluator: {
    pass(lookoutId: string, signal: AbortSignal): Promise<PassResult>;
    recover(signal: AbortSignal): Promise<void>;
  };
  blocks: Pick<BlockRegistry, 'block'>;
  /** Told when a lookout was created or changed, so the due time is asked again. */
  service: Pick<LookoutsService, 'onChanged'>;
  role: JobsRole;
  power?: JobsDeps['power'];
  onResume?: JobsDeps['onResume'];
  /** The corpus committed documents or accounts (core's store commit hook). */
  onCommit(fn: () => void): (() => void) | void;
  /** Called after each recorded pass and after a recovery run: what the
   *  Lookouts screens show (checks, firings, state) may have changed. */
  onPass?(): void;
  now(): number;
  log(level: 'warn', message: string): void;
  /** Timer hooks of `createJobs`, for tests. */
  timers?: Pick<JobsDeps, 'setTimer' | 'clearTimer' | 'after' | 'cancelAfter'>;
}): LookoutRunner {
  const jobs: Jobs = createJobs({
    role: d.role,
    power: d.power,
    onResume: d.onResume,
    log: d.log,
    now: d.now,
    ...d.timers,
  });

  // One thing at a time, whichever job it came from.
  let tail: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = tail.then(work, work);
    tail = next.catch(() => undefined);
    return next;
  };

  let lastPrune = Number.NEGATIVE_INFINITY;
  let lastCorpusWake = Number.NEGATIVE_INFINITY;
  let stopped = false;
  let trailing: unknown = null;
  const after =
    d.timers?.after ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const cancelAfter =
    d.timers?.cancelAfter ??
    ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>));
  const offs: (() => void)[] = [];

  const hintPass = (): void => {
    try {
      d.onPass?.();
    } catch (e) {
      d.log('warn', `lookouts: change hint failed: ${String(e)}`);
    }
  };

  async function pruneOncePerDay(): Promise<void> {
    const at = d.now();
    if (at - lastPrune < DAY) return;
    await d.store.prune({
      firingsBefore: at - FIRINGS_KEPT_MS,
      runsBefore: at - RUNS_KEPT_MS,
      draftsBefore: at - DRAFTS_KEPT_MS,
    });
    lastPrune = at;
  }

  async function evaluate(signal: AbortSignal): Promise<void> {
    try {
      // Retry what was left pending, and end what ran out, before asking
      // any source.
      await d.evaluator.recover(signal);
      hintPass();
      if (signal.aborted) return;
      await d.store.expireEnded(d.now());
      for (const { id, everyMin } of await d.store.due(d.now())) {
        if (signal.aborted || stopped) return;
        const startedAt = d.now();
        // eslint-disable-next-line no-await-in-loop
        const result = await d.evaluator.pass(id, signal);
        if (result.note === NOT_LEADING) return;
        // Nothing was decided: it was paused, deleted or the lead was lost.
        if (result.note === 'not active' || result.note === 'stopped') continue;
        // Also after `unavailable` and `error`: they are tried again on the
        // lookout's own cadence, not in a tight loop.
        // eslint-disable-next-line no-await-in-loop
        await d.store.recordRun(id, {
          nextRunAt: startedAt + everyMin * MIN,
          lastCheckAt: startedAt,
          lastResult: result.note,
          lastOutcome: result.outcome,
          line: `${result.outcome}: ${result.note}`,
        });
        hintPass();
      }
      if (!signal.aborted) await pruneOncePerDay();
    } catch (e) {
      // This device is not (or no longer) the one that writes.
      if (!isReadOnly(e)) throw e;
    }
  }

  jobs.add(RECOVER_JOB, {
    kind: 'recover',
    run: (signal) =>
      serial(async () => {
        await d.evaluator.recover(signal);
        hintPass();
      }),
  });
  jobs.add(EVALUATE_JOB, {
    dueAt: () => d.store.earliestDue(),
    run: (signal) => serial(() => evaluate(signal)),
  });

  /** The corpus changed: the lookouts that follow it check now. */
  function corpusChanged(): void {
    if (stopped || !d.role.isLeader()) return;
    const wait = lastCorpusWake + CORPUS_GAP_MS - d.now();
    if (wait <= 0) {
      void wakeFollowers();
      return;
    }
    if (trailing !== null) return;
    trailing = after(() => {
      trailing = null;
      void wakeFollowers();
    }, wait);
  }

  async function wakeFollowers(): Promise<void> {
    if (stopped || !d.role.isLeader()) return;
    lastCorpusWake = d.now();
    try {
      const wake = (await d.store.activeSources())
        .filter((s) => d.blocks.block(s.block)?.decl.wakesOnCorpus === true)
        .map((s) => s.id);
      if (wake.length === 0) return;
      await d.store.markDue(wake);
      jobs.reschedule(EVALUATE_JOB);
    } catch (e) {
      if (!isReadOnly(e)) {
        d.log('warn', `lookouts: corpus wake failed: ${String(e)}`);
      }
    }
  }

  return {
    start() {
      const offCommit = d.onCommit(corpusChanged);
      if (offCommit) offs.push(offCommit);
      // A created, resumed or stopped lookout changes when the next is due.
      offs.push(d.service.onChanged(() => jobs.reschedule(EVALUATE_JOB)));
      jobs.start();
    },
    async stop() {
      stopped = true;
      if (trailing !== null) cancelAfter(trailing);
      trailing = null;
      offs.splice(0).forEach((off) => off());
      await jobs.stop();
    },
    trigger: () => jobs.trigger(EVALUATE_JOB),
  };
}
