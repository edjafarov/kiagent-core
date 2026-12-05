import { createScheduler } from '../scheduler';

function setup() {
  const store = {
    scheduleUpsert: jest.fn(async () => {}),
    scheduleAll: jest.fn(async () => []),
    scheduleDelete: jest.fn(async () => {}),
  };
  const sched = createScheduler(
    store as never,
    () => ({ onBattery: false, thermal: 'nominal' }) as never,
    { log: jest.fn() } as never,
  );
  return sched;
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

describe('scheduler trigger coalescing (#145)', () => {
  it('a trigger while the job runs earns exactly one follow-up run', async () => {
    const sched = setup();
    let release!: () => void;
    const run = jest.fn(
      () =>
        new Promise<void>((res) => {
          release = res;
        }),
    );
    await sched.register('worker:vision', 'manual', run);
    const first = sched.trigger('worker:vision');
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
    await sched.trigger('worker:vision');
    release();
    await flush();
    expect(run).toHaveBeenCalledTimes(2);
    release();
    await first;
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('many triggers during one run still coalesce into a single follow-up', async () => {
    const sched = setup();
    let release!: () => void;
    const run = jest.fn(
      () =>
        new Promise<void>((res) => {
          release = res;
        }),
    );
    await sched.register('worker:audio', 'manual', run);
    const first = sched.trigger('worker:audio');
    await flush();
    await sched.trigger('worker:audio');
    await sched.trigger('worker:audio');
    await sched.trigger('worker:audio');
    release();
    await flush();
    release();
    await first;
    expect(run).toHaveBeenCalledTimes(2);
  });
});

describe('the power rule', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  function powered() {
    const env = { onBattery: false, thermal: 'nominal' };
    const store = {
      scheduleUpsert: jest.fn(async () => {}),
      scheduleAll: jest.fn(async () => []),
      scheduleDelete: jest.fn(async () => {}),
    };
    const sched = createScheduler(store as never, () => env as never, {
      log: jest.fn(),
    } as never);
    return { sched, env, store };
  }

  it('holds on battery while warm, and in no other case', () => {
    const { sched, env } = powered();
    expect(sched.parked()).toBe(false);
    env.onBattery = true;
    expect(sched.parked()).toBe(false);
    env.thermal = 'fair';
    expect(sched.parked()).toBe(true);
    env.onBattery = false;
    expect(sched.parked()).toBe(false);
  });

  it('tells its listeners at the tick after it starts and after it stops holding, once each', async () => {
    const { sched, env } = powered();
    const heard: boolean[] = [];
    const off = sched.onParked((p) => heard.push(p));
    sched.start();
    await jest.advanceTimersByTimeAsync(30_000);
    expect(heard).toEqual([]);

    env.onBattery = true;
    env.thermal = 'serious';
    await jest.advanceTimersByTimeAsync(30_000);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(heard).toEqual([true]);

    env.thermal = 'nominal';
    await jest.advanceTimersByTimeAsync(30_000);
    expect(heard).toEqual([true, false]);

    off();
    env.thermal = 'fair';
    await jest.advanceTimersByTimeAsync(30_000);
    expect(heard).toEqual([true, false]);
    sched.stop();
  });

  it('a cadence job due while it holds is not run until it lifts', async () => {
    const { sched, env, store } = powered();
    const run = jest.fn(async () => {});
    await sched.register('job', { every: '1h' }, run);
    store.scheduleAll.mockResolvedValue([
      {
        jobId: 'job',
        cadence: { every: '1h' },
        lastRun: null,
        nextRun: '2000-01-01T00:00:00.000Z',
      },
    ] as never);
    env.onBattery = true;
    env.thermal = 'fair';
    sched.start();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(run).toHaveBeenCalledTimes(0);
    env.onBattery = false;
    await jest.advanceTimersByTimeAsync(30_000);
    expect(run).toHaveBeenCalledTimes(1);
    sched.stop();
  });
});
