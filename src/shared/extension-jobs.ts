/** Background jobs for an extension, handed out as `host.jobs` (platform
 *  2.23.0). A feature declares the work; this owns its lifetime: the timer,
 *  one run at a time, the leader gate, the power rule, the abort signal, and
 *  teardown.
 *
 *  It does not own checkpoints, backoff, ordering between jobs, or what counts
 *  as a failure. A job that must follow another awaits `trigger('other')` or
 *  checks its own gate. State that changes a run stays a feature variable set
 *  before `trigger`; `run` gets the signal and nothing else.
 *
 *  Two ways to wake on time: `everyMs` for work that has to look, and `dueAt`
 *  for work that knows when it is next needed, so nothing wakes while nothing
 *  is due. Work that follows the documents wakes on `onCorpusMs`, when core
 *  says something was committed, not on a clock. A feature that is switched
 *  off pauses its jobs.
 *
 *  Power: while the computer runs on battery and is warm (the rule that parks
 *  the cadence jobs of core's scheduler), a job's own wake-ups do not run it:
 *  its timer, its due time, a corpus change, an event, the run at start and
 *  the run on taking the lead. What was missed is made up with one run when
 *  the rule lifts. `trigger` still runs it: that is the feature asking. A job
 *  that keeps a person's time (`always`) is never parked.
 *
 *  Recovery: a job of `kind: 'recover'` puts right what a crash or a change
 *  of leader left behind. The recover jobs run at start and on taking the
 *  lead, and every other job waits until they have ended. */

/** Core's platform event after documents or accounts were committed
 *  (platform 2.22.0). No payload: a follower reads on from its own cursor. */
export const CORPUS_CHANGED = 'corpus.changed';
/** Core's platform events for the power rule (platform 2.23.0): `{ parked }`
 *  when the rule starts or stops applying, and an empty payload when the
 *  computer wakes from sleep. */
export const POWER_PARKED = 'power.parked';
export const POWER_RESUMED = 'power.resumed';

/** A sleep longer than this is cut short and the due time asked again, so a
 *  clock that was set, or a time zone that changed, is noticed within it. A
 *  computer that slept is not: its timers stop with it, which is what
 *  `onResume` is for. */
const MAX_SLEEP_MS = 6 * 3600_000;
/** After a run, the next one waits at least this long, so a run that leaves
 *  its work due cannot spin. */
const AFTER_RUN_FLOOR_MS = 1_000;

export interface JobSpec {
  /** Loops over many batches check `signal.aborted` between batches. */
  run(signal: AbortSignal): Promise<void>;
  /** Recurring wake-up. */
  everyMs?: number;
  /** When the job is next needed, in epoch ms; null when nothing is waiting.
   *  The job runs once at that time. Asked at start, after every run, and
   *  when the feature calls `reschedule` because the answer changed. */
  dueAt?: () => number | null | Promise<number | null>;
  /** Event names that wake it. */
  on?: string[];
  /** Wakes when core says the corpus changed, at most once per this many
   *  ms: the first change wakes it at once, the changes that follow within
   *  the gap wake it once more when the gap is over. A job with `dueAt` is
   *  asked again instead of run. Needs `events`. */
  onCorpusMs?: number;
  /** Runs only while this device leads; aborted when it stops. Default true. */
  leaderOnly?: boolean;
  /** Runs when this device starts leading. Default true. */
  onLead?: boolean;
  /** Runs once at `start()`. Default true. */
  atStart?: boolean;
  /** Never parked by the power rule: work a person is waiting on at a given
   *  time (a brief before a meeting, a delivery to the phone). Default
   *  false. */
  always?: boolean;
  /** `'recover'`: runs at start and on taking the lead, before every other
   *  job, and never parks. It has no clock of its own: `everyMs`, `dueAt`,
   *  `on` and `onCorpusMs` are refused. */
  kind?: 'recover';
}

/** What a feature holds: the jobs it declared, and their lifetime. */
export interface Jobs {
  add(name: string, spec: JobSpec): void;
  /** Runs the job unless it may not run now. A trigger during a run asks for
   *  exactly one more run after it; the promise covers that run too. */
  trigger(name: string): Promise<void>;
  /** The job's due time changed: ask it again. */
  reschedule(name: string): void;
  /** Takes the job's clock away: no timer, no start-up run, no run on
   *  promotion. An event or `trigger` still runs it. May be called before
   *  `start()`. */
  pause(name: string): void;
  /** Gives a paused job its clock back. It does not run the job. */
  resume(name: string): void;
  start(): void;
  /** Tells every run to stop and waits for them. Later triggers do nothing. */
  stop(): Promise<void>;
}

export interface JobsRole {
  isLeader(): boolean;
  onOpen(fn: () => void): void;
  onClose(fn: () => void): void;
}

export interface JobsDeps {
  role: JobsRole;
  /** The power rule: `parked()` now, and `onChange` when it starts or stops
   *  applying. Left out, nothing is ever parked. */
  power?: {
    parked(): boolean;
    onChange(fn: () => void): (() => void) | void;
  };
  events?: {
    on(
      name: string,
      fn: (payload: unknown, meta?: { from: string }) => void,
    ): () => void;
  };
  log(level: 'warn', message: string): void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  /** One-shot timer for `dueAt` jobs. */
  after?: (fn: () => void, ms: number) => unknown;
  cancelAfter?: (timer: unknown) => void;
  now?: () => number;
  /** Calls `fn` when the computer wakes from sleep. A timer set before the
   *  sleep may fire late by the time slept, so every `dueAt` job is asked
   *  again. May return its unsubscribe. */
  onResume?: (fn: () => void) => (() => void) | void;
}

interface Job {
  spec: JobSpec;
  /** Resolves when the current run and its coalesced follow-up have ended. */
  running: Promise<void> | null;
  again: boolean;
  abort: AbortController | null;
  paused: boolean;
  /** The `everyMs` timer. */
  period: unknown;
  /** The timer waiting for `dueAt`. */
  shot: unknown;
  /** Counts questions to `dueAt`, so a late answer sets no timer. */
  asked: number;
  /** When a corpus change last woke it, and the wake waiting for the gap. */
  corpusAt: number;
  corpusShot: unknown;
  /** A wake-up the power rule kept from running it. */
  missed: boolean;
}

export function createJobs(d: JobsDeps): Jobs {
  // A job's timer never keeps the process alive on its own.
  const setTimer =
    d.setTimer ??
    ((fn: () => void, ms: number) => {
      const timer = setInterval(fn, ms);
      timer.unref?.();
      return timer;
    });
  const clearTimer =
    d.clearTimer ??
    ((t: unknown) => clearInterval(t as ReturnType<typeof setInterval>));
  const after =
    d.after ??
    ((fn: () => void, ms: number) => {
      const timer = setTimeout(fn, ms);
      timer.unref?.();
      return timer;
    });
  const cancelAfter =
    d.cancelAfter ??
    ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>));
  const now = d.now ?? (() => Date.now());
  const jobs = new Map<string, Job>();
  const offs: Array<() => void> = [];
  let started = false;
  let stopped = false;

  const leaderOnly = (j: Job) => j.spec.leaderOnly !== false;
  const allowed = (j: Job) =>
    started && !stopped && (!leaderOnly(j) || d.role.isLeader());
  const recovers = (j: Job) => j.spec.kind === 'recover';
  /** The power rule applies to this job now. */
  const parked = (j: Job) =>
    j.spec.always !== true && !recovers(j) && d.power?.parked() === true;
  /** The recover jobs of this start or this promotion, until they end. */
  let recovering: Promise<void> | null = null;

  /** Whether the job may have a clock now. */
  const clocked = (j: Job) => allowed(j) && !j.paused;
  const need = (name: string): Job => {
    const j = jobs.get(name);
    if (!j) throw new Error(`no job named ${name}`);
    return j;
  };

  const dropShot = (j: Job): void => {
    j.asked += 1;
    if (j.shot != null) cancelAfter(j.shot);
    j.shot = null;
  };
  const dropCorpusShot = (j: Job): void => {
    if (j.corpusShot != null) cancelAfter(j.corpusShot);
    j.corpusShot = null;
  };
  const dropClocks = (j: Job): void => {
    dropShot(j);
    dropCorpusShot(j);
    if (j.period != null) clearTimer(j.period);
    j.period = null;
  };

  /** Asks the job when it is next due and sets its one timer for then. The
   *  timer it had stays until the new answer is in. */
  const arm = async (name: string, j: Job, floorMs = 0): Promise<void> => {
    const { dueAt } = j.spec;
    if (!dueAt) return;
    if (!clocked(j)) {
      dropShot(j);
      return;
    }
    j.asked += 1;
    const { asked } = j;
    let due: number | null;
    try {
      due = await dueAt();
    } catch (e) {
      d.log(
        'warn',
        `job ${name} could not say when it is due: ${e instanceof Error ? e.message : String(e)}`,
      );
      return;
    }
    if (asked !== j.asked || !clocked(j)) return;
    dropShot(j);
    if (due == null) return;
    const wait = Math.max(floorMs, due - now());
    const sleep = Math.min(wait, MAX_SLEEP_MS);
    j.shot = after(() => {
      j.shot = null;
      // eslint-disable-next-line @typescript-eslint/no-use-before-define
      if (sleep < wait) void arm(name, j);
      // eslint-disable-next-line @typescript-eslint/no-use-before-define
      else wake(name, j);
    }, sleep);
  };

  const runOnce = async (name: string, j: Job): Promise<void> => {
    const abort = new AbortController();
    j.abort = abort;
    try {
      await j.spec.run(abort.signal);
    } catch (e) {
      // a run that was told to stop may throw on its way out
      if (!abort.signal.aborted)
        d.log(
          'warn',
          `job ${name} failed: ${e instanceof Error ? e.message : String(e)}`,
        );
    }
  };

  /** Runs the job unless it may not run now. A trigger during a run asks for
   *  exactly one more run after it; the promise covers that run too. */
  const trigger = (name: string): Promise<void> => {
    const j = need(name);
    if (!allowed(j)) return Promise.resolve();
    if (j.running) {
      j.again = true;
      return j.running;
    }
    j.running = (async () => {
      do {
        j.again = false;
        if (!recovers(j)) {
          // every other job waits until recovery has ended
          while (recovering) await recovering;
          if (!allowed(j)) break;
        }
        await runOnce(name, j);
      } while (j.again && allowed(j));
      j.again = false;
      j.abort = null;
      j.running = null;
      void arm(name, j, AFTER_RUN_FLOOR_MS);
    })();
    return j.running;
  };

  /** One of the job's own wake-ups: runs it unless the power rule parks it,
   *  and then remembers that one was missed. */
  const wake = (name: string, j: Job): void => {
    if (!allowed(j)) return;
    if (parked(j)) {
      j.missed = true;
      return;
    }
    void trigger(name);
  };

  /** Runs the recover jobs that may run now; the others wait for them. */
  const recover = (only: (j: Job) => boolean): void => {
    const runs: Promise<void>[] = [];
    for (const [name, j] of jobs)
      if (recovers(j) && only(j) && allowed(j)) runs.push(trigger(name));
    if (runs.length === 0) return;
    const before = recovering;
    const round: Promise<void> = Promise.all([before, ...runs]).then(() => {
      if (recovering === round) recovering = null;
    });
    recovering = round;
  };

  /** The corpus changed: wake the job now, or when its gap is over. */
  const corpusChanged = (name: string, j: Job): void => {
    if (!allowed(j) || j.corpusShot != null) return;
    const woken = () => {
      if (parked(j)) {
        j.missed = true;
        return;
      }
      j.corpusAt = now();
      if (j.spec.dueAt) void arm(name, j);
      else void trigger(name);
    };
    const wait = j.corpusAt + (j.spec.onCorpusMs ?? 0) - now();
    if (wait <= 0) {
      woken();
      return;
    }
    j.corpusShot = after(() => {
      j.corpusShot = null;
      if (allowed(j)) woken();
    }, wait);
  };

  const offResume = d.onResume?.(() => {
    for (const [name, j] of jobs) void arm(name, j);
  });
  const offPower = d.power?.onChange(() => {
    if (d.power?.parked()) return;
    // the rule lifted: one run for what was missed, and the due times again
    for (const [name, j] of jobs) {
      const { missed } = j;
      j.missed = false;
      void arm(name, j);
      if (missed) wake(name, j);
    }
  });
  d.role.onOpen(() => {
    recover(leaderOnly);
    for (const [name, j] of jobs) {
      if (!leaderOnly(j) || j.paused || recovers(j)) continue;
      void arm(name, j);
      if (j.spec.onLead !== false) wake(name, j);
    }
  });
  d.role.onClose(() => {
    for (const j of jobs.values()) {
      if (!leaderOnly(j)) continue;
      dropShot(j);
      dropCorpusShot(j);
      j.again = false;
      j.missed = false;
      j.abort?.abort();
    }
  });

  return {
    add(name: string, spec: JobSpec): void {
      if (started) throw new Error(`job ${name} added after start()`);
      if (jobs.has(name)) throw new Error(`job ${name} added twice`);
      if (
        spec.kind === 'recover' &&
        (spec.everyMs != null ||
          spec.dueAt ||
          spec.on?.length ||
          spec.onCorpusMs != null)
      )
        throw new Error(`recover job ${name} cannot have a clock`);
      jobs.set(name, {
        spec,
        running: null,
        again: false,
        abort: null,
        paused: false,
        period: null,
        shot: null,
        asked: 0,
        corpusAt: -Infinity,
        corpusShot: null,
        missed: false,
      });
    },
    trigger,
    /** The job's due time changed: ask it again. */
    reschedule(name: string): void {
      void arm(name, need(name));
    },
    /** Takes the job's clock away: no timer, no start-up run, no run on
     *  promotion. An event or `trigger` still runs it. May be called before
     *  `start()`. */
    pause(name: string): void {
      const j = need(name);
      j.paused = true;
      dropClocks(j);
    },
    /** Gives a paused job its clock back. It does not run the job. */
    resume(name: string): void {
      const j = need(name);
      j.paused = false;
      if (!started || stopped) return;
      if (j.spec.everyMs != null && j.period == null)
        j.period = setTimer(() => wake(name, j), j.spec.everyMs);
      void arm(name, j);
    },
    start(): void {
      if (started) return;
      started = true;
      recover(() => true);
      for (const [name, j] of jobs) {
        if (recovers(j)) continue;
        const woken = () => wake(name, j);
        if (j.spec.everyMs != null && !j.paused)
          j.period = setTimer(woken, j.spec.everyMs);
        for (const event of j.spec.on ?? [])
          if (d.events) offs.push(d.events.on(event, woken));
        if (j.spec.onCorpusMs != null && d.events)
          offs.push(
            d.events.on(CORPUS_CHANGED, (_payload, meta) => {
              // only core's own event: any extension can emit the name
              if (meta?.from === 'platform') corpusChanged(name, j);
            }),
          );
        void arm(name, j);
        if (j.spec.atStart !== false && !j.paused) woken();
      }
    },
    /** Tells every run to stop and waits for them. Later triggers do nothing. */
    async stop(): Promise<void> {
      stopped = true;
      offs.splice(0).forEach((off) => off());
      if (offResume) offResume();
      if (offPower) offPower();
      const waits: Promise<void>[] = [];
      for (const j of jobs.values()) {
        dropClocks(j);
        j.again = false;
        j.abort?.abort();
        if (j.running) waits.push(j.running);
      }
      await Promise.all(waits);
    },
  };
}
