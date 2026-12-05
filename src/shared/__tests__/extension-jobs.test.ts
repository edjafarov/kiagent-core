import { createJobs, type JobSpec } from '../extension-jobs';

function rig(leader = true) {
  const openers: Array<() => void> = [];
  const closers: Array<() => void> = [];
  const state = { leader };
  const ticks: Array<() => void> = [];
  const cleared: unknown[] = [];
  const handlers = new Map<string, () => void>();
  const log = jest.fn();
  const jobs = createJobs({
    role: {
      isLeader: () => state.leader,
      onOpen: (fn) => void openers.push(fn),
      onClose: (fn) => void closers.push(fn),
    },
    events: {
      on: (name, fn) => {
        handlers.set(name, () => fn(undefined));
        return () => void handlers.delete(name);
      },
    },
    log,
    setTimer: (fn) => ticks.push(fn),
    clearTimer: (t) => void cleared.push(t),
  });
  return {
    jobs,
    log,
    ticks,
    cleared,
    handlers,
    open() {
      state.leader = true;
      openers.forEach((fn) => fn());
    },
    close() {
      state.leader = false;
      closers.forEach((fn) => fn());
    },
  };
}

/** A job whose runs are finished by hand. */
function manual(spec: Partial<JobSpec> = {}) {
  const signals: AbortSignal[] = [];
  const ends: Array<() => void> = [];
  const job: JobSpec = {
    ...spec,
    run: (signal) =>
      new Promise<void>((resolve) => {
        signals.push(signal);
        ends.push(resolve);
      }),
  };
  return { job, signals, ends };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('createJobs', () => {
  it('runs at start, on its timer and on its events', async () => {
    const r = rig();
    const run = jest.fn(async () => {});
    r.jobs.add('a', { run, everyMs: 1000, on: ['x'] });
    r.jobs.start();
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
    r.ticks[0]();
    await settle();
    r.handlers.get('x')!();
    await settle();
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('atStart false waits for a wake-up', async () => {
    const r = rig();
    const run = jest.fn(async () => {});
    r.jobs.add('a', { run, atStart: false });
    r.jobs.start();
    await settle();
    expect(run).not.toHaveBeenCalled();
    await r.jobs.trigger('a');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('never runs a job twice at once; triggers during a run ask for exactly one more', async () => {
    const r = rig();
    const m = manual({ atStart: false });
    r.jobs.add('a', m.job);
    r.jobs.start();
    const first = r.jobs.trigger('a');
    const second = r.jobs.trigger('a');
    void r.jobs.trigger('a');
    expect(m.signals).toHaveLength(1);
    let done = false;
    void second.then(() => {
      done = true;
    });
    m.ends[0]();
    await settle();
    // the follow-up is running, and the coalesced promise waits for it
    expect(m.signals).toHaveLength(2);
    expect(done).toBe(false);
    m.ends[1]();
    await first;
    await settle();
    expect(done).toBe(true);
    expect(m.signals).toHaveLength(2);
  });

  it('a leader-only job does not run on a copy, and runs on promotion', async () => {
    const r = rig(false);
    const run = jest.fn(async () => {});
    const everywhere = jest.fn(async () => {});
    const quiet = jest.fn(async () => {});
    r.jobs.add('a', { run });
    r.jobs.add('b', { run: everywhere, leaderOnly: false });
    r.jobs.add('c', { run: quiet, onLead: false });
    r.jobs.start();
    await r.jobs.trigger('a');
    await settle();
    expect(run).not.toHaveBeenCalled();
    expect(everywhere).toHaveBeenCalledTimes(1);
    r.open();
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
    expect(quiet).not.toHaveBeenCalled();
    // a job that runs everywhere is not re-run by a promotion
    expect(everywhere).toHaveBeenCalledTimes(1);
  });

  it('demotion aborts a running leader-only job and leaves the others alone', async () => {
    const r = rig();
    const lead = manual();
    const any = manual({ leaderOnly: false });
    r.jobs.add('lead', lead.job);
    r.jobs.add('any', any.job);
    r.jobs.start();
    r.close();
    expect(lead.signals[0].aborted).toBe(true);
    expect(any.signals[0].aborted).toBe(false);
    lead.ends[0]();
    any.ends[0]();
    await settle();
  });

  it('demotion mid-run then promotion before it returns: one new run with a fresh signal', async () => {
    const r = rig();
    const m = manual();
    r.jobs.add('a', m.job);
    r.jobs.start();
    r.close();
    r.open();
    expect(m.signals).toHaveLength(1);
    expect(m.signals[0].aborted).toBe(true);
    m.ends[0]();
    await settle();
    expect(m.signals).toHaveLength(2);
    expect(m.signals[1].aborted).toBe(false);
    m.ends[1]();
    await settle();
    expect(m.signals).toHaveLength(2);
  });

  it('a throw is logged once and the job runs again next time', async () => {
    const r = rig();
    let n = 0;
    r.jobs.add('a', {
      atStart: false,
      run: async () => {
        n += 1;
        if (n === 1) throw new Error('boom');
      },
    });
    r.jobs.start();
    await r.jobs.trigger('a');
    expect(r.log).toHaveBeenCalledWith('warn', 'job a failed: boom');
    await r.jobs.trigger('a');
    expect(n).toBe(2);
    expect(r.log).toHaveBeenCalledTimes(1);
  });

  it('stop aborts, clears timers and events, waits for runs, and ends triggering', async () => {
    const r = rig();
    const m = manual({ everyMs: 1000, on: ['x'] });
    r.jobs.add('a', m.job);
    r.jobs.start();
    let stopped = false;
    const stopping = r.jobs.stop().then(() => {
      stopped = true;
    });
    await settle();
    expect(m.signals[0].aborted).toBe(true);
    expect(stopped).toBe(false);
    expect(r.cleared).toHaveLength(1);
    expect(r.handlers.size).toBe(0);
    m.ends[0]();
    await stopping;
    await r.jobs.trigger('a');
    r.open();
    await settle();
    expect(m.signals).toHaveLength(1);
  });

  it('refuses a late add, a duplicate and an unknown name', () => {
    const r = rig();
    r.jobs.add('a', { run: async () => {} });
    expect(() => r.jobs.add('a', { run: async () => {} })).toThrow(/twice/);
    r.jobs.start();
    expect(() => r.jobs.add('b', { run: async () => {} })).toThrow(
      /after start/,
    );
    expect(() => r.jobs.trigger('nope')).toThrow(/no job named nope/);
  });
});

/** A rig whose one-shot timers and clock the test drives. */
function dueRig(leader = true) {
  const openers: Array<() => void> = [];
  const closers: Array<() => void> = [];
  const powerListeners: Array<() => void> = [];
  const state = { leader, now: 1_000_000, parked: false };
  const shots: Array<{ fn: () => void; ms: number; cancelled: boolean }> = [];
  const periods: Array<{ fn: () => void; cleared: boolean }> = [];
  const log = jest.fn();
  const resumes: Array<() => void> = [];
  const heard = new Map<
    string,
    Set<(payload: unknown, meta?: { from: string }) => void>
  >();
  const jobs = createJobs({
    role: {
      isLeader: () => state.leader,
      onOpen: (fn) => void openers.push(fn),
      onClose: (fn) => void closers.push(fn),
    },
    power: {
      parked: () => state.parked,
      onChange: (fn) => {
        powerListeners.push(fn);
        return () => void powerListeners.splice(powerListeners.indexOf(fn), 1);
      },
    },
    events: {
      on: (name, fn) => {
        const set = heard.get(name) ?? new Set();
        heard.set(name, set);
        set.add(fn);
        return () => void set.delete(fn);
      },
    },
    log,
    setTimer: (fn) => {
      const p = { fn, cleared: false };
      periods.push(p);
      return p;
    },
    clearTimer: (t) => {
      (t as { cleared: boolean }).cleared = true;
    },
    after: (fn, ms) => {
      const shot = { fn, ms, cancelled: false };
      shots.push(shot);
      return shot;
    },
    cancelAfter: (t) => {
      (t as { cancelled: boolean }).cancelled = true;
    },
    now: () => state.now,
    onResume: (fn) => {
      resumes.push(fn);
      return () => void resumes.splice(resumes.indexOf(fn), 1);
    },
  });
  return {
    jobs,
    log,
    /** The computer woke from sleep. */
    wakeUp: () => resumes.forEach((fn) => fn()),
    /** Core says the corpus changed (or somebody else claims it did). */
    corpusChanged: (from = 'platform') =>
      heard.get('corpus.changed')?.forEach((fn) => fn({}, { from })),
    listening: () => resumes.length,
    /** An event a job asked to be woken by. */
    event: (name: string) => heard.get(name)?.forEach((fn) => fn({})),
    /** On battery and warm, or not any more. */
    park(parked: boolean) {
      state.parked = parked;
      powerListeners.forEach((fn) => fn());
    },
    powerListening: () => powerListeners.length,
    state,
    shots,
    periods,
    /** The one-shot timers still waiting. */
    waiting: () => shots.filter((s) => !s.cancelled),
    open() {
      state.leader = true;
      openers.forEach((fn) => fn());
    },
    close() {
      state.leader = false;
      closers.forEach((fn) => fn());
    },
  };
}

describe('a job that says when it is next due', () => {
  it('sleeps until that time, runs once, and asks again', async () => {
    const r = dueRig();
    const run = jest.fn(async () => {});
    let due: number | null = r.state.now + 40_000;
    r.jobs.add('a', { run, atStart: false, dueAt: () => due });
    r.jobs.start();
    await settle();
    expect(r.periods).toHaveLength(0);
    expect(r.waiting().map((s) => s.ms)).toEqual([40_000]);
    expect(run).not.toHaveBeenCalled();

    r.state.now += 40_000;
    due = r.state.now + 90_000;
    r.shots[0].fn();
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
    expect(r.shots.map((s) => s.ms)).toEqual([40_000, 90_000]);
  });

  it('sets no timer while nothing is due, and one when asked to look again', async () => {
    const r = dueRig();
    let due: number | null = null;
    r.jobs.add('a', { run: async () => {}, atStart: false, dueAt: () => due });
    r.jobs.start();
    await settle();
    expect(r.shots).toHaveLength(0);

    due = r.state.now + 5_000;
    r.jobs.reschedule('a');
    await settle();
    expect(r.waiting().map((s) => s.ms)).toEqual([5_000]);

    // An earlier due time replaces the timer; it does not add a second one.
    due = r.state.now + 1_000;
    r.jobs.reschedule('a');
    await settle();
    expect(r.waiting().map((s) => s.ms)).toEqual([1_000]);
  });

  it('a due time already past runs at once at start, but after a run waits a second', async () => {
    const r = dueRig();
    const run = jest.fn(async () => {});
    r.jobs.add('a', { run, atStart: false, dueAt: () => r.state.now - 10 });
    r.jobs.start();
    await settle();
    expect(r.shots.map((s) => s.ms)).toEqual([0]);
    r.shots[0].fn();
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
    // The run left the work due: no spinning.
    expect(r.shots.map((s) => s.ms)).toEqual([0, 1_000]);
  });

  it('a due time far away is slept in steps of at most six hours', async () => {
    const r = dueRig();
    const run = jest.fn(async () => {});
    const due = r.state.now + 30 * 24 * 3600_000;
    r.jobs.add('a', { run, atStart: false, dueAt: () => due });
    r.jobs.start();
    await settle();
    expect(r.shots.map((s) => s.ms)).toEqual([6 * 3600_000]);
    r.state.now += 6 * 3600_000;
    r.shots[0].fn();
    await settle();
    // Not due yet: it looked again and did not run.
    expect(run).not.toHaveBeenCalled();
    expect(r.shots).toHaveLength(2);
  });

  it('a failing dueAt is logged and leaves the job without a timer', async () => {
    const r = dueRig();
    r.jobs.add('a', {
      run: async () => {},
      atStart: false,
      dueAt: () => {
        throw new Error('no table');
      },
    });
    r.jobs.start();
    await settle();
    expect(r.shots).toHaveLength(0);
    expect(r.log).toHaveBeenCalledWith(
      'warn',
      'job a could not say when it is due: no table',
    );
  });

  it('a leader-only job has no timer on a copy and gets one on promotion', async () => {
    const r = dueRig(false);
    r.jobs.add('a', {
      run: async () => {},
      atStart: false,
      onLead: false,
      dueAt: () => r.state.now + 7_000,
    });
    r.jobs.start();
    await settle();
    expect(r.shots).toHaveLength(0);
    r.open();
    await settle();
    expect(r.waiting().map((s) => s.ms)).toEqual([7_000]);
  });

  it('when the computer wakes from sleep the job is asked again: its timer may be late', async () => {
    const r = dueRig();
    const run = jest.fn(async () => {});
    const due = r.state.now + 5 * 3600_000;
    r.jobs.add('a', { run, atStart: false, dueAt: () => due });
    r.jobs.add('b', { run: async () => {}, everyMs: 1_000, atStart: false });
    r.jobs.start();
    await settle();
    expect(r.waiting().map((s) => s.ms)).toEqual([5 * 3600_000]);

    // Eight hours asleep: the due time is behind us.
    r.state.now += 8 * 3600_000;
    r.wakeUp();
    await settle();
    expect(r.waiting().map((s) => s.ms)).toEqual([0]);
    expect(r.periods).toHaveLength(1);

    await r.jobs.stop();
    expect(r.listening()).toBe(0);
  });

  it('stop cancels the timer and a late answer sets none', async () => {
    const r = dueRig();
    let answer: (at: number) => void = () => {};
    let asked = 0;
    r.jobs.add('a', {
      run: async () => {},
      atStart: false,
      dueAt: () => {
        asked += 1;
        return asked === 1
          ? r.state.now + 3_000
          : new Promise<number>((resolve) => {
              answer = resolve;
            });
      },
    });
    r.jobs.start();
    await settle();
    r.jobs.reschedule('a');
    await r.jobs.stop();
    answer(r.state.now + 1);
    await settle();
    expect(r.waiting()).toEqual([]);
  });
});

describe('pausing a job', () => {
  it('a job paused before start has no clock; resume gives it one', async () => {
    const r = dueRig();
    const run = jest.fn(async () => {});
    r.jobs.add('a', { run, everyMs: 15_000, atStart: false });
    r.jobs.pause('a');
    r.jobs.start();
    await settle();
    expect(r.periods).toHaveLength(0);

    r.jobs.resume('a');
    expect(r.periods).toHaveLength(1);
    r.periods[0].fn();
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
    // Resuming a running clock adds no second one.
    r.jobs.resume('a');
    expect(r.periods).toHaveLength(1);
  });

  it('pause stops a running clock and a due timer; a trigger still runs the job', async () => {
    const r = dueRig();
    const run = jest.fn(async () => {});
    r.jobs.add('a', { run, everyMs: 15_000, atStart: false });
    r.jobs.add('b', {
      run: async () => {},
      atStart: false,
      dueAt: () => r.state.now + 2_000,
    });
    r.jobs.start();
    await settle();
    r.jobs.pause('a');
    r.jobs.pause('b');
    expect(r.periods[0].cleared).toBe(true);
    expect(r.waiting()).toEqual([]);

    await r.jobs.trigger('a');
    expect(run).toHaveBeenCalledTimes(1);

    r.jobs.resume('b');
    await settle();
    expect(r.waiting().map((s) => s.ms)).toEqual([2_000]);
  });

  it('a paused job is not started by the start-up run', async () => {
    const r = dueRig();
    const run = jest.fn(async () => {});
    r.jobs.add('a', { run, everyMs: 1_000 });
    r.jobs.pause('a');
    r.jobs.start();
    await settle();
    expect(run).not.toHaveBeenCalled();
  });
});

describe('a job that follows the corpus', () => {
  it('runs at the first change, and once more when the gap is over however many changes came meanwhile', async () => {
    const r = dueRig();
    const run = jest.fn(async () => {});
    r.jobs.add('follow', { run, atStart: false, onCorpusMs: 10_000 });
    r.jobs.start();
    await settle();
    expect(r.periods).toHaveLength(0);
    expect(run).not.toHaveBeenCalled();

    r.corpusChanged();
    await settle();
    expect(run).toHaveBeenCalledTimes(1);

    r.state.now += 4_000;
    r.corpusChanged();
    r.corpusChanged();
    r.corpusChanged();
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
    expect(r.waiting().map((s) => s.ms)).toEqual([6_000]);

    r.state.now += 6_000;
    r.waiting()[0].fn();
    await settle();
    expect(run).toHaveBeenCalledTimes(2);

    // A change after a quiet gap runs it at once again.
    r.state.now += 10_000;
    r.corpusChanged();
    await settle();
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("is woken only by the platform's own event", async () => {
    const r = dueRig();
    const run = jest.fn(async () => {});
    r.jobs.add('follow', { run, atStart: false, onCorpusMs: 10_000 });
    r.jobs.start();
    r.corpusChanged('kiagent.other');
    await settle();
    expect(run).not.toHaveBeenCalled();
  });

  it('a job that says when it is due is asked again instead of run', async () => {
    const r = dueRig();
    const run = jest.fn(async () => {});
    let due: number | null = null;
    r.jobs.add('next-meeting', {
      run,
      atStart: false,
      dueAt: () => due,
      onCorpusMs: 30_000,
    });
    r.jobs.start();
    await settle();
    expect(r.waiting()).toEqual([]);

    due = r.state.now + 120_000;
    r.corpusChanged();
    await settle();
    expect(run).not.toHaveBeenCalled();
    expect(r.waiting().map((s) => s.ms)).toEqual([120_000]);
  });

  it('a device that does not lead is not woken, and stop drops a wake that was waiting', async () => {
    const copy = dueRig(false);
    const idle = jest.fn(async () => {});
    copy.jobs.add('follow', { run: idle, atStart: false, onCorpusMs: 10_000 });
    copy.jobs.start();
    copy.corpusChanged();
    await settle();
    expect(idle).not.toHaveBeenCalled();
    expect(copy.waiting()).toEqual([]);

    const r = dueRig();
    const run = jest.fn(async () => {});
    r.jobs.add('follow', { run, atStart: false, onCorpusMs: 10_000 });
    r.jobs.start();
    r.corpusChanged();
    await settle();
    r.state.now += 1_000;
    r.corpusChanged();
    expect(r.waiting().map((s) => s.ms)).toEqual([9_000]);
    await r.jobs.stop();
    expect(r.waiting()).toEqual([]);
    r.corpusChanged();
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe('on battery and warm', () => {
  it("a job's own wake-ups do not run it, and one run makes up for them when the rule lifts", async () => {
    const r = dueRig();
    const run = jest.fn(async () => {});
    r.jobs.add('a', { run, everyMs: 60_000, on: ['x.changed'], onCorpusMs: 0 });
    r.state.parked = true;
    r.jobs.start(); // the run at start
    r.periods[0].fn(); // its timer
    r.event('x.changed'); // its event
    r.corpusChanged(); // the corpus
    await settle();
    expect(run).toHaveBeenCalledTimes(0);

    r.park(false);
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
    // nothing is owed any more: a second lift runs nothing
    r.park(false);
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('the feature asking still runs it, and a job that keeps a person waiting is never parked', async () => {
    const r = dueRig();
    const asked = jest.fn(async () => {});
    const brief = jest.fn(async () => {});
    r.jobs.add('asked', { run: asked, atStart: false });
    r.jobs.add('brief', { run: brief, everyMs: 60_000, always: true });
    r.state.parked = true;
    r.jobs.start();
    await r.jobs.trigger('asked');
    r.periods[0].fn();
    await settle();
    expect(asked).toHaveBeenCalledTimes(1);
    // at start and on its timer
    expect(brief).toHaveBeenCalledTimes(2);
  });

  it('a due time that passes is kept: the job runs when the rule lifts and is asked again after', async () => {
    const r = dueRig();
    const run = jest.fn(async () => {});
    r.jobs.add('a', { run, atStart: false, dueAt: () => r.state.now + 5_000 });
    r.jobs.start();
    await settle();
    r.state.parked = true;
    r.waiting()[0].fn();
    await settle();
    expect(run).toHaveBeenCalledTimes(0);
    r.park(false);
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
    // asked again after the run: a timer waits for the next due time
    expect(r.waiting().length).toBeGreaterThan(0);
  });

  it('promotion while parked owes one run; demotion forgets it', async () => {
    const r = dueRig(false);
    const run = jest.fn(async () => {});
    r.jobs.add('a', { run });
    r.state.parked = true;
    r.jobs.start();
    r.open();
    await settle();
    expect(run).toHaveBeenCalledTimes(0);
    r.close();
    r.park(false);
    await settle();
    expect(run).toHaveBeenCalledTimes(0);
    r.state.parked = true;
    r.open();
    r.park(false);
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('a run already going is not stopped, and stop stops listening', async () => {
    const r = dueRig();
    const m = manual({ atStart: true });
    r.jobs.add('a', m.job);
    r.jobs.start();
    await settle();
    r.park(true);
    expect(m.signals[0].aborted).toBe(false);
    m.ends[0]();
    expect(r.powerListening()).toBe(1);
    await r.jobs.stop();
    expect(r.powerListening()).toBe(0);
  });
});

describe('recover jobs', () => {
  it('run at start before every other job, which waits until they have ended', async () => {
    const r = dueRig();
    const order: string[] = [];
    const fix = manual({ kind: 'recover' });
    r.jobs.add('work', {
      run: async () => void order.push('work'),
    });
    r.jobs.add('asked', {
      atStart: false,
      run: async () => void order.push('asked'),
    });
    r.jobs.add('fix', fix.job);
    r.jobs.start();
    const asked = r.jobs.trigger('asked');
    await settle();
    expect(fix.signals).toHaveLength(1);
    expect(order).toEqual([]);
    fix.ends[0]();
    await asked;
    await settle();
    expect(order.sort()).toEqual(['asked', 'work']);
  });

  it('run again on taking the lead, before the jobs that run on promotion', async () => {
    const r = dueRig(false);
    const order: string[] = [];
    const fix = manual({ kind: 'recover' });
    r.jobs.add('work', { run: async () => void order.push('work') });
    r.jobs.add('fix', fix.job);
    r.jobs.start();
    await settle();
    // a copy: neither runs
    expect(fix.signals).toHaveLength(0);
    r.open();
    await settle();
    expect(fix.signals).toHaveLength(1);
    expect(order).toEqual([]);
    fix.ends[0]();
    await settle();
    expect(order).toEqual(['work']);
  });

  it('a recover job that fails is logged and the others still run', async () => {
    const r = dueRig();
    const work = jest.fn(async () => {});
    r.jobs.add('fix', {
      kind: 'recover',
      run: async () => {
        throw new Error('half a file');
      },
    });
    r.jobs.add('work', { run: work });
    r.jobs.start();
    await settle();
    expect(r.log).toHaveBeenCalledWith('warn', 'job fix failed: half a file');
    expect(work).toHaveBeenCalledTimes(1);
  });

  it('are never parked', async () => {
    const r = dueRig();
    const fix = jest.fn(async () => {});
    r.jobs.add('fix', { kind: 'recover', run: fix });
    r.state.parked = true;
    r.jobs.start();
    await settle();
    expect(fix).toHaveBeenCalledTimes(1);
  });

  it('losing the lead during recovery aborts it and the waiting job does not run', async () => {
    const r = dueRig();
    const fix = manual({ kind: 'recover' });
    const work = jest.fn(async () => {});
    r.jobs.add('fix', fix.job);
    r.jobs.add('work', { run: work });
    r.jobs.start();
    await settle();
    r.close();
    expect(fix.signals[0].aborted).toBe(true);
    fix.ends[0]();
    await settle();
    expect(work).toHaveBeenCalledTimes(0);
  });

  it('stop during recovery aborts it, waits for it, and the waiting job never runs', async () => {
    const r = dueRig();
    const fix = manual({ kind: 'recover' });
    const work = jest.fn(async () => {});
    r.jobs.add('fix', fix.job);
    r.jobs.add('work', { run: work });
    r.jobs.start();
    await settle();
    let stopped = false;
    const stop = r.jobs.stop().then(() => {
      stopped = true;
    });
    await settle();
    expect(fix.signals[0].aborted).toBe(true);
    expect(stopped).toBe(false);
    fix.ends[0]();
    await stop;
    expect(work).toHaveBeenCalledTimes(0);
  });

  it('cannot have a clock of their own', () => {
    const r = dueRig();
    const run = async () => {};
    expect(() =>
      r.jobs.add('a', { kind: 'recover', run, everyMs: 1_000 }),
    ).toThrow('recover job a cannot have a clock');
    expect(() =>
      r.jobs.add('b', { kind: 'recover', run, dueAt: () => null }),
    ).toThrow('recover job b cannot have a clock');
    expect(() =>
      r.jobs.add('c', { kind: 'recover', run, onCorpusMs: 1_000 }),
    ).toThrow('recover job c cannot have a clock');
    expect(() => r.jobs.add('d', { kind: 'recover', run, on: ['x'] })).toThrow(
      'recover job d cannot have a clock',
    );
  });
});
