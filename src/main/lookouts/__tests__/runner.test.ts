/** @jest-environment node */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';

import { openDb, type AppDb } from '../../db/app-db';
import { createHeadsUp } from '../../attention/heads-up';
import { createAttentionService } from '../../attention/service';
import { migrate } from '../../core/store/schema';
import type {
  LookoutBlockDecl,
  SourcePollInput,
  SourcePollResult,
} from '../../../shared/lookout-blocks';
import { createEvaluator } from '../evaluate';
import { createLookoutPassClient } from '../pass-client';
import { createBlockRegistry } from '../registry';
import { createLookoutRunner, type LookoutRunner } from '../runner';
import { createLookoutStore, type LookoutStore } from '../store';
import { createLookoutStoreClient } from '../store-client';
import type { LookoutDefinition, LookoutItem } from '../types';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.parse('2026-12-07T08:00:00.000Z');

const decl = (id: string, wakesOnCorpus: boolean): LookoutBlockDecl => ({
  id,
  role: 'source',
  title: id,
  description: 'A source the test controls',
  params: { type: 'object', properties: { q: { type: 'string' } } },
  summary: 'Watches the test',
  egress: null,
  cost: 'cheap',
  wakesOnCorpus,
});

const item = (key: string): LookoutItem => ({ key, data: {} });

const definition = (
  block: string,
  over: Partial<LookoutDefinition['when']> = {},
): LookoutDefinition => ({
  source: { block, params: { q: 'x' } },
  when: { fire: 'once', baseline: 'ignore_existing', everyMin: 60, ...over },
  steps: [],
  endings: [],
  tell: { notify: 'push', capPerDay: 5 },
});

describe('lookout runner', () => {
  let dir: string;
  let appDb: AppDb;
  let db: Database.Database;
  let store: LookoutStore;
  let now: number;
  let leader: boolean;
  let passReadOnly: boolean;
  let answers: Record<string, SourcePollResult | Error>;
  let polls: { block: string; input: SourcePollInput }[];
  let shots: { fn: () => void; ms: number; live: boolean }[];
  let openers: (() => void)[];
  let closers: (() => void)[];
  let commit: () => void;
  let changed: () => void;
  let runner: LookoutRunner;
  let attention: ReturnType<typeof createAttentionService>;
  let active: number;
  let maxActive: number;
  let passes: string[];
  let nextId: number;
  let hold: Promise<void> | null;
  let passedHints: number;

  const ok = (...keys: string[]): SourcePollResult => ({
    status: 'ok',
    items: keys.map(item),
  });

  function create(
    id: string,
    block: string,
    over = {},
    endAt: number | null = null,
  ) {
    store.saveDraft({
      id,
      name: id,
      request: 'r',
      createdBy: { client: null, transport: 'app' },
      endAt,
      version: {
        definition: definition(block, over),
        description: 'd',
        blocks: [{ id: block, owner: 'Core', title: block }],
        egress: [],
      },
    });
    // Made live before its end date, as a lookout with an end date is.
    store.activateDraft(id, {
      max: 100,
      now: endAt === null ? T0 : Math.min(T0, endAt - 1),
    });
  }

  /** Fires the newest timer that was set and not cancelled, at its time. */
  const fire = (): void => {
    const shot = [...shots].reverse().find((s) => s.live);
    if (!shot) throw new Error('no timer is waiting');
    shot.live = false;
    shot.fn();
  };
  const liveShots = () => shots.filter((s) => s.live);
  const waitFor = async (cond: () => boolean): Promise<void> => {
    for (let i = 0; i < 2000 && !cond(); i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise<void>((r) => {
        setImmediate(r);
      });
    }
    if (!cond()) throw new Error('condition never held');
  };
  const polled = (block: string) =>
    polls.filter((p) => p.block === block).length;

  function build(): void {
    const registry = createBlockRegistry();
    for (const [id, wakes] of [
      ['core/plain', false],
      ['core/wakes', true],
    ] as const) {
      registry.registerCore(decl(id, wakes), async (input) => {
        polls.push({ block: id, input });
        if (hold) await hold;
        const a = answers[id] ?? ok();
        if (a instanceof Error) throw a;
        return a;
      });
    }
    const headsUp = createHeadsUp({
      attention,
      showDesktop: jest.fn(),
      emit: jest.fn(),
      now: () => now,
    });
    const pass = createLookoutPassClient(
      { _conn: db },
      { readOnly: () => passReadOnly, now: () => now },
    );
    const evaluator = createEvaluator({
      pass,
      blocks: registry,
      headsUp,
      emitFired: jest.fn(),
      now: () => now,
      newId: () => {
        nextId += 1;
        return `f${nextId}`;
      },
    });
    // The same evaluator, counting how many calls overlap.
    const counted =
      <A extends unknown[], R>(f: (...a: A) => Promise<R>, name: string) =>
      async (...a: A): Promise<R> => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        passes.push(name === 'pass' ? `pass:${String(a[0])}` : name);
        try {
          return await f(...a);
        } finally {
          active -= 1;
        }
      };
    const storeClient = createLookoutStoreClient(
      { _conn: db },
      { readOnly: () => !leader, now: () => now },
    );
    runner = createLookoutRunner({
      store: storeClient,
      evaluator: {
        pass: counted(evaluator.pass, 'pass'),
        recover: counted(evaluator.recover, 'recover'),
      },
      blocks: registry,
      service: {
        onChanged: (fn) => {
          changed = fn;
          return () => undefined;
        },
      },
      role: {
        isLeader: () => leader,
        onOpen: (fn) => void openers.push(fn),
        onClose: (fn) => void closers.push(fn),
      },
      onCommit: (fn) => {
        commit = fn;
      },
      onPass: () => {
        passedHints += 1;
      },
      now: () => now,
      log: jest.fn(),
      timers: {
        after: (fn, ms) => {
          const shot = { fn, ms, live: true };
          shots.push(shot);
          return shot;
        },
        cancelAfter: (t) => {
          (t as { live: boolean }).live = false;
        },
        setTimer: () => ({}),
        clearTimer: () => undefined,
      },
    });
  }

  beforeEach(async () => {
    passedHints = 0;
    now = T0;
    leader = true;
    passReadOnly = false;
    answers = {};
    polls = [];
    shots = [];
    openers = [];
    closers = [];
    active = 0;
    maxActive = 0;
    passes = [];
    nextId = 0;
    hold = null;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lookouts-runner-'));
    appDb = await openDb(path.join(dir, 'attention.db'));
    attention = createAttentionService({
      db: appDb,
      onChanged: jest.fn(),
      policy: { views: ['lookouts'], paramKeys: ['lookoutId', 'firingId'] },
    });
    db = new Database(':memory:');
    migrate(db);
    store = createLookoutStore(db, { readOnly: () => false, now: () => now });
    build();
  });

  afterEach(async () => {
    await runner.stop();
    await attention.dispose();
    await appDb.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('checks a due lookout at start, writes when the next check is due, and logs the run', async () => {
    create('a', 'core/plain', { everyMin: 45 });
    runner.start();
    await waitFor(() => store.runtime('a') !== null);
    expect(store.runtime('a')).toEqual({
      nextRunAt: T0 + 45 * MIN,
      lastCheckAt: T0,
      lastResult: 'nothing new',
      lastOutcome: 'nothing',
      errors: 0,
    });
    expect(store.runs('a', 5)).toEqual([
      { at: T0, line: 'nothing: nothing new' },
    ]);
    // the next wake-up is set for then
    await waitFor(() => liveShots().length === 1);
    expect(liveShots()[0].ms).toBe(45 * MIN);
  });

  it('unavailable and error answers are tried again on the cadence, not at once', async () => {
    create('u', 'core/plain', { everyMin: 30 });
    create('e', 'core/wakes', { everyMin: 20 });
    answers['core/plain'] = { status: 'unavailable', reason: 'still syncing' };
    answers['core/wakes'] = new Error('boom');
    runner.start();
    await waitFor(
      () => store.runtime('u') !== null && store.runtime('e') !== null,
    );
    expect(store.runtime('u')).toMatchObject({
      nextRunAt: T0 + 30 * MIN,
      lastResult: 'still syncing',
      lastOutcome: 'unavailable',
    });
    expect(store.runtime('e')).toMatchObject({
      nextRunAt: T0 + 20 * MIN,
      lastResult: 'boom',
      lastOutcome: 'error',
      errors: 1,
    });
    expect(polls).toHaveLength(2);
  });

  it('a pending firing is told again at start before any source is asked, and an ended lookout is expired first and not asked', async () => {
    create('a', 'core/plain', { stopAfterFirstFiring: false });
    create('gone', 'core/plain', {}, T0 - 1);
    store.commitPass({
      lookoutId: 'a',
      keyChanges: [],
      firing: {
        id: 'left',
        lookoutId: 'a',
        version: 1,
        at: T0 - HOUR,
        status: 'pending',
        told: 'push',
        items: [item('k')],
        title: 'Left over',
        body: null,
      },
    });
    runner.start();
    await waitFor(() => polls.length === 1);
    await waitFor(() => store.runtime('a') !== null);
    expect(passes[0]).toBe('recover');
    expect(store.firing('left')?.status).toBe('told');
    expect((await attention.list()).map((i) => i.id)).toEqual([
      'core.lookouts:left',
    ]);
    expect(store.get('gone')?.state).toBe('expired');
    expect(passes.filter((p) => p === 'pass:gone')).toEqual([]);
    expect(polls).toHaveLength(1);
  });

  it('every run retries pending firings before it asks a source', async () => {
    create('a', 'core/plain', { stopAfterFirstFiring: false });
    runner.start();
    await waitFor(() => store.runtime('a') !== null);
    await runner.trigger();
    passes.length = 0;
    store.commitPass({
      lookoutId: 'a',
      keyChanges: [],
      firing: {
        id: 'late',
        lookoutId: 'a',
        version: 1,
        at: T0,
        status: 'pending',
        told: 'push',
        items: [item('k')],
        title: 'Late',
        body: null,
      },
    });
    store.markDue(['a']);
    await runner.trigger();
    expect(passes).toEqual(['recover', 'pass:a']);
    expect(store.firing('late')?.status).toBe('told');
  });

  it('a pass in progress and a recovery after a change of leader never overlap', async () => {
    create('a', 'core/plain');
    let release = () => {};
    hold = new Promise<void>((r) => {
      release = r;
    });
    runner.start();
    await waitFor(() => polls.length === 1);
    // the lead is lost and regained while the source is still being asked
    closers.forEach((fn) => fn());
    openers.forEach((fn) => fn());
    release();
    await waitFor(() => passes.filter((p) => p === 'recover').length >= 3);
    expect(maxActive).toBe(1);
  });

  it('a pass that says it is not the leading device ends the run: nothing written, nothing rescheduled', async () => {
    create('a', 'core/plain');
    create('b', 'core/plain');
    passReadOnly = true;
    runner.start();
    await waitFor(() => passes.includes('pass:a'));
    await runner.trigger();
    expect(passes.filter((p) => p.startsWith('pass:'))).toEqual([
      'pass:a',
      'pass:a',
    ]);
    expect(store.runtime('a')).toBeNull();
    expect(store.runtime('b')).toBeNull();
    expect(store.runs('a', 5)).toEqual([]);
    expect(polls).toEqual([]);
  });

  it('a follower does not evaluate, and starts when it takes the lead', async () => {
    leader = false;
    create('a', 'core/plain');
    runner.start();
    await runner.trigger();
    expect(passes).toEqual([]);
    expect(shots).toEqual([]);
    leader = true;
    openers.forEach((fn) => fn());
    await waitFor(() => store.runtime('a') !== null);
    expect(polled('core/plain')).toBe(1);
  });

  it('a corpus change makes a lookout check before its cadence is due', async () => {
    create('follows', 'core/wakes', { everyMin: 60 });
    create('plain', 'core/plain', { everyMin: 60 });
    runner.start();
    await waitFor(
      () =>
        store.runtime('follows') !== null && store.runtime('plain') !== null,
    );
    await waitFor(() => liveShots().length === 1);
    expect(polls).toHaveLength(2);

    now = T0 + 5 * MIN;
    commit();
    await waitFor(() => liveShots().some((s) => s.ms === 0));
    fire();
    await waitFor(() => polled('core/wakes') === 2);
    await waitFor(() => store.runtime('follows')?.nextRunAt === T0 + 65 * MIN);
    expect(polled('core/plain')).toBe(1);
    expect(store.runtime('plain')?.nextRunAt).toBe(T0 + HOUR);
  });

  it('changes within the minute after a wake are coalesced into one wake at its end', async () => {
    create('follows', 'core/wakes', { everyMin: 60 });
    runner.start();
    await waitFor(() => store.runtime('follows') !== null);
    await waitFor(() => liveShots().length === 1);

    now = T0 + 5 * MIN;
    commit();
    await waitFor(() => liveShots().some((s) => s.ms === 0));
    fire();
    await waitFor(() => polled('core/wakes') === 2);
    await waitFor(() => store.runtime('follows')?.nextRunAt === T0 + 65 * MIN);

    // Two more changes inside the minute: nothing starts now, one wake is
    // set for the end of the minute (the first change's time + 60 s).
    now = T0 + 5 * MIN + 30_000;
    commit();
    now = T0 + 5 * MIN + 45_000;
    commit();
    expect(liveShots().filter((s) => s.ms === 30_000)).toHaveLength(1);
    expect(polled('core/wakes')).toBe(2);
    expect(store.runtime('follows')?.nextRunAt).toBe(T0 + 65 * MIN);

    now = T0 + 6 * MIN;
    const trailing = liveShots().find((s) => s.ms === 30_000)!;
    trailing.live = false;
    trailing.fn();
    await waitFor(() => liveShots().some((s) => s.ms === 0));
    fire();
    await waitFor(() => polled('core/wakes') === 3);
    await waitFor(() => store.runtime('follows')?.nextRunAt === T0 + 66 * MIN);

    // A change after that minute wakes at once again.
    now = T0 + 6 * MIN + 61_000;
    commit();
    await waitFor(() => liveShots().some((s) => s.ms === 0));
    fire();
    await waitFor(() => polled('core/wakes') === 4);
  });

  it('stopping cancels a wake that is waiting for the end of the minute', async () => {
    create('follows', 'core/wakes', { everyMin: 60 });
    runner.start();
    await waitFor(() => store.runtime('follows') !== null);
    now = T0 + 5 * MIN;
    commit();
    await waitFor(() => liveShots().some((s) => s.ms === 0));
    fire();
    await waitFor(() => polled('core/wakes') === 2);
    now = T0 + 5 * MIN + 30_000;
    commit();
    expect(liveShots().some((s) => s.ms === 30_000)).toBe(true);
    await runner.stop();
    expect(liveShots().some((s) => s.ms === 30_000)).toBe(false);
  });

  it('tells its own window after a recorded pass, once per pass', async () => {
    create('a', 'core/plain');
    create('b', 'core/plain');
    runner.start();
    await waitFor(
      () => store.runtime('a') !== null && store.runtime('b') !== null,
    );
    // two recoveries (the start job and the run's own), then one per pass
    await waitFor(() => passedHints === 4);
    expect(passedHints).toBe(4);
  });

  it('a pass that fires is followed by a hint after its firing is recorded', async () => {
    create('a', 'core/plain', { baseline: 'include_existing' });
    answers['core/plain'] = ok('x');
    runner.start();
    await waitFor(() => store.firings('a', 5).length === 1);
    await waitFor(() => passedHints >= 2);
    expect(store.firings('a', 1)[0].status).toBe('told');
    expect(store.get('a')?.state).toBe('stopped');
  });

  it('a follower ignores a corpus change', async () => {
    leader = false;
    create('follows', 'core/wakes');
    runner.start();
    commit();
    await new Promise<void>((r) => {
      setImmediate(r);
    });
    expect(store.runtime('follows')).toBeNull();
    expect(shots).toEqual([]);
  });

  it('a created or resumed lookout asks again when the next check is due', async () => {
    runner.start();
    await runner.trigger();
    expect(liveShots()).toEqual([]);
    create('late', 'core/plain', { everyMin: 10 });
    changed();
    await waitFor(() => liveShots().some((s) => s.ms === 0));
  });

  it('never runs two passes, or a pass and a recovery, at once', async () => {
    for (const id of ['a', 'b', 'c']) create(id, 'core/plain');
    runner.start();
    const runs = [runner.trigger(), runner.trigger(), runner.trigger()];
    openers.forEach((fn) => fn());
    await Promise.all(runs);
    await waitFor(() => store.runtime('c') !== null);
    expect(maxActive).toBe(1);
  });

  it('prunes once a day: old settled firings go, a pending one stays, and not again the same day', async () => {
    create('a', 'core/plain');
    const old = (id: string, status: 'pending' | 'told') => {
      store.commitPass({
        lookoutId: 'a',
        keyChanges: [],
        firing: {
          id,
          lookoutId: 'a',
          version: 1,
          at: T0 - 100 * DAY,
          status: 'pending',
          told: 'push',
          items: [item('k')],
          title: 't',
          body: null,
        },
      });
      if (status === 'told') store.finishFiring(id, { status: 'told' });
    };
    old('old-told', 'told');
    runner.start();
    await waitFor(() => store.runtime('a') !== null);
    expect(store.firing('old-told')).toBeNull();

    old('later', 'told');
    await runner.trigger();
    expect(store.firing('later')).not.toBeNull();

    now = T0 + DAY + 1;
    await runner.trigger();
    expect(store.firing('later')).toBeNull();
  });

  it('a stop ends the runs and sets no more timers', async () => {
    create('a', 'core/plain');
    runner.start();
    await waitFor(() => store.runtime('a') !== null);
    await runner.stop();
    expect(liveShots()).toEqual([]);
  });
});
