import type { SyncRoleWire } from '@shared/contracts';

import { createHostJobs } from '../host-jobs';

const ROLE: SyncRoleWire = {
  leader: true,
  follower: false,
  multiDevice: false,
  epoch: 0,
  priorRenewedAt: null,
  reason: 'solo',
};

function rig(
  opts: {
    parked?: boolean;
    role?: () => Promise<SyncRoleWire>;
  } = {},
) {
  const heard = new Map<
    string,
    Set<(payload: unknown, meta?: { from: string }) => void>
  >();
  const logs: string[] = [];
  const sleeps: number[] = [];
  const h = createHostJobs({
    events: {
      on(name, fn) {
        const set = heard.get(name) ?? new Set();
        heard.set(name, set);
        set.add(fn);
        return () => void set.delete(fn);
      },
    },
    role: { get: opts.role ?? (async () => ROLE) },
    parked: opts.parked ?? false,
    log: (_level, message) => void logs.push(message),
    sleep: async (ms) => void sleeps.push(ms),
  });
  return {
    ...h,
    logs,
    sleeps,
    emit: (name: string, payload: unknown, from = 'platform') =>
      heard.get(name)?.forEach((fn) => fn(payload, { from })),
    listeners: () => [...heard.values()].reduce((n, set) => n + set.size, 0),
  };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('host.jobs', () => {
  it('without a gate of its own, a leader job runs once core has said this device leads', async () => {
    let answer: (r: SyncRoleWire) => void = () => {};
    const r = rig({
      role: () =>
        new Promise<SyncRoleWire>((resolve) => {
          answer = resolve;
        }),
    });
    const run = jest.fn(async () => {});
    const anywhere = jest.fn(async () => {});
    const jobs = r.jobs.create();
    jobs.add('lead', { run });
    jobs.add('anywhere', { run: anywhere, leaderOnly: false });
    jobs.start();
    await settle();
    expect(run).toHaveBeenCalledTimes(0);
    expect(anywhere).toHaveBeenCalledTimes(1);
    answer(ROLE);
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('follows the role as it changes, from the platform only', async () => {
    const r = rig({ role: async () => ({ ...ROLE, leader: false }) });
    const signals: AbortSignal[] = [];
    const jobs = r.jobs.create();
    jobs.add('lead', {
      run: (signal) =>
        new Promise<void>((resolve) => {
          signals.push(signal);
          signal.addEventListener('abort', () => resolve());
        }),
    });
    jobs.start();
    await settle();
    expect(signals).toHaveLength(0);
    r.emit('sync.role', ROLE, 'some.extension');
    await settle();
    expect(signals).toHaveLength(0);
    r.emit('sync.role', ROLE);
    await settle();
    expect(signals).toHaveLength(1);
    r.emit('sync.role', { ...ROLE, leader: false });
    expect(signals[0].aborted).toBe(true);
  });

  it('an answer that arrives after a role event does not undo the event', async () => {
    let answer: (r: SyncRoleWire) => void = () => {};
    const r = rig({
      role: () =>
        new Promise<SyncRoleWire>((resolve) => {
          answer = resolve;
        }),
    });
    const run = jest.fn(async () => {});
    const jobs = r.jobs.create();
    jobs.add('lead', { run });
    jobs.start();
    r.emit('sync.role', { ...ROLE, leader: false });
    answer(ROLE); // older than the event
    await settle();
    expect(run).toHaveBeenCalledTimes(0);
  });

  it('asks who leads four times, waiting longer each time, then says so and waits for a change', async () => {
    let asked = 0;
    const r = rig({
      role: async () => {
        asked += 1;
        throw new Error('host not ready');
      },
    });
    const run = jest.fn(async () => {});
    const jobs = r.jobs.create();
    jobs.add('lead', { run });
    jobs.start();
    await settle();
    expect(asked).toBe(4);
    expect(r.sleeps).toEqual([500, 1000, 1500]);
    expect(r.logs).toEqual([
      'jobs: could not ask who leads, leader-only jobs wait for the next change: host not ready',
    ]);
    r.emit('sync.role', ROLE);
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("uses the extension's own gate when it brings one, and never asks core", async () => {
    const role = jest.fn(async () => ROLE);
    const r = rig({ role });
    const run = jest.fn(async () => {});
    const jobs = r.jobs.create({
      role: { isLeader: () => false, onOpen: () => {}, onClose: () => {} },
    });
    jobs.add('lead', { run });
    jobs.start();
    await settle();
    expect(role).not.toHaveBeenCalled();
    expect(run).toHaveBeenCalledTimes(0);
  });

  it('starts parked when the host started parked, and runs what was missed when the platform lifts the rule', async () => {
    const r = rig({ parked: true });
    const run = jest.fn(async () => {});
    const jobs = r.jobs.create();
    jobs.add('a', { run, leaderOnly: false });
    jobs.start();
    await settle();
    expect(run).toHaveBeenCalledTimes(0);
    r.emit('power.parked', { parked: false }, 'some.extension');
    await settle();
    expect(run).toHaveBeenCalledTimes(0);
    r.emit('power.parked', { parked: false });
    await settle();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('when the computer wakes from sleep a job is asked again when it is due', async () => {
    const r = rig();
    const dueAt = jest.fn(() => null);
    const jobs = r.jobs.create();
    jobs.add('a', {
      run: async () => {},
      atStart: false,
      leaderOnly: false,
      dueAt,
    });
    jobs.start();
    await settle();
    expect(dueAt).toHaveBeenCalledTimes(1);
    r.emit('power.resumed', {});
    await settle();
    expect(dueAt).toHaveBeenCalledTimes(2);
  });

  it('a failed job is logged to the extension log, or to the log it was given', async () => {
    const r = rig();
    const own: string[] = [];
    const boom = async () => {
      throw new Error('no disk');
    };
    const a = r.jobs.create();
    a.add('a', { run: boom, leaderOnly: false });
    a.start();
    const b = r.jobs.create({ log: (_l, m) => void own.push(m) });
    b.add('b', { run: boom, leaderOnly: false });
    b.start();
    await settle();
    expect(r.logs).toEqual(['job a failed: no disk']);
    expect(own).toEqual(['job b failed: no disk']);
  });

  it('stopAll aborts every run of every set, waits for them, stops listening and refuses new sets', async () => {
    const r = rig();
    const signals: AbortSignal[] = [];
    const ends: Array<() => void> = [];
    const hang = (signal: AbortSignal) =>
      new Promise<void>((resolve) => {
        signals.push(signal);
        ends.push(resolve);
      });
    for (const name of ['a', 'b']) {
      const jobs = r.jobs.create();
      jobs.add(name, { run: hang, leaderOnly: false });
      jobs.start();
    }
    await settle();
    let stopped = false;
    const stop = r.stopAll().then(() => {
      stopped = true;
    });
    await settle();
    expect(signals.map((s) => s.aborted)).toEqual([true, true]);
    expect(stopped).toBe(false);
    ends.forEach((end) => end());
    await stop;
    expect(r.listeners()).toBe(0);
    expect(() => r.jobs.create()).toThrow('the extension is stopping');
  });
});
