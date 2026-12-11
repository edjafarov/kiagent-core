import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';

import Database from 'better-sqlite3';

import { openDb, type AppDb } from '../../db/app-db';
import { createHeadsUp, type HeadsUp } from '../../attention/heads-up';
import { createAttentionService } from '../../attention/service';
import { SyncReadOnly } from '../../core/sync/role';
import { migrate } from '../../core/store/schema';
import type {
  LookoutBlockDecl,
  SourcePollInput,
  SourcePollResult,
} from '../../../shared/lookout-blocks';
import { createEvaluator } from '../evaluate';
import { createBlockRegistry } from '../registry';
import { createLookoutPass } from '../pass';
import {
  createLookoutPassClient,
  lookoutPassProcs,
  type LookoutPassClient,
} from '../pass-client';
import { createLookoutStore, type LookoutStore } from '../store';
import type { LookoutDefinition, LookoutItem } from '../types';

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.parse('2026-12-07T08:00:00.000Z');

const decl: LookoutBlockDecl = {
  id: 'core/test',
  role: 'source',
  title: 'Test source',
  description: 'A source the test controls',
  params: { type: 'object', properties: { q: { type: 'string' } } },
  summary: 'Watches the test',
  egress: null,
  cost: 'cheap',
};

const item = (key: string, extra: Partial<LookoutItem> = {}): LookoutItem => ({
  key,
  data: {},
  ...extra,
});

const definition = (
  over: {
    when?: Partial<LookoutDefinition['when']>;
    tell?: Partial<LookoutDefinition['tell']>;
    block?: string;
  } = {},
): LookoutDefinition => ({
  source: { block: over.block ?? 'core/test', params: { q: 'x' } },
  when: {
    fire: 'once',
    baseline: 'ignore_existing',
    everyMin: 15,
    ...over.when,
  },
  steps: [],
  endings: [],
  tell: { notify: 'push', capPerDay: 5, ...over.tell },
});

describe('evaluator', () => {
  let dir: string;
  let appDb: AppDb;
  let db: Database.Database;
  let store: LookoutStore;
  let client: LookoutPassClient;
  let readOnly: boolean;
  let now: number;
  let nextId: number;
  let answer: SourcePollResult | Error;
  let polls: SourcePollInput[];
  let shown: { title: string; body: string }[];
  let emitted: { event: string; payload: unknown }[];
  let fired: { lookoutId: string; firingId: string; told: string }[];
  let attention: ReturnType<typeof createAttentionService>;
  let headsUp: HeadsUp;
  let registry: ReturnType<typeof createBlockRegistry>;

  const ok = (...keys: (string | LookoutItem)[]): SourcePollResult => ({
    status: 'ok',
    items: keys.map((k) => (typeof k === 'string' ? item(k) : k)),
  });

  const evaluatorFor = (
    h: HeadsUp = headsUp,
    c: LookoutPassClient = client,
  ): ReturnType<typeof createEvaluator> =>
    createEvaluator({
      pass: c,
      blocks: registry,
      headsUp: h,
      emitFired: (p) => fired.push(p),
      now: () => now,
      newId: () => {
        nextId += 1;
        return `f${nextId}`;
      },
    });

  let evaluator: ReturnType<typeof createEvaluator>;
  const live = new AbortController().signal;

  function create(
    def: LookoutDefinition = definition(),
    blocks = [{ id: 'core/test', owner: 'Core', title: 'Test source' }],
    id = 'lk1',
  ): string {
    store.saveDraft({
      id,
      name: 'Reply watch',
      request: 'tell me about it',
      createdBy: { client: 'claude', transport: 'stdio' },
      endAt: null,
      version: {
        definition: def,
        description: 'watches',
        blocks,
        egress: [],
      },
    });
    store.activateDraft(id, { max: 100, now: T0 });
    return id;
  }

  const listed = async () => (await attention.list()).map((i) => i.id);

  beforeEach(async () => {
    now = T0;
    nextId = 0;
    readOnly = false;
    answer = ok();
    polls = [];
    shown = [];
    emitted = [];
    fired = [];
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lookouts-eval-'));
    appDb = await openDb(path.join(dir, 'attention.db'));
    attention = createAttentionService({
      db: appDb,
      onChanged: jest.fn(),
      policy: { views: ['lookouts'], paramKeys: ['lookoutId', 'firingId'] },
    });
    headsUp = createHeadsUp({
      attention,
      showDesktop: (n) => shown.push(n),
      emit: (event, payload) => emitted.push({ event, payload }),
      now: () => now,
    });
    db = new Database(':memory:');
    migrate(db);
    store = createLookoutStore(db, {
      readOnly: () => readOnly,
      now: () => now,
    });
    client = createLookoutPassClient(
      { _conn: db },
      { readOnly: () => readOnly, now: () => now },
    );
    registry = createBlockRegistry();
    registry.registerCore(decl, async (input) => {
      polls.push(input);
      if (answer instanceof Error) throw answer;
      return answer;
    });
    evaluator = evaluatorFor();
  });

  afterEach(async () => {
    await attention.dispose();
    await appDb.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('an existing item is baseline and is not told', async () => {
    const id = create();
    answer = ok('a', 'b');
    await expect(evaluator.pass(id, live)).resolves.toEqual({
      outcome: 'nothing',
      note: 'nothing new',
    });
    expect(store.keys(id).map((k) => [k.key, k.status])).toEqual([
      ['a', 'baseline'],
      ['b', 'baseline'],
    ]);
    expect(await listed()).toEqual([]);
    expect(shown).toEqual([]);
    expect(store.sourceState(id)).toEqual({ state: null });
    expect(store.get(id)?.state).toBe('active');
  });

  it('polls with the lookout cadence as everyMin (not a parameter), its saved state and the source params', async () => {
    const id = create(definition({ when: { everyMin: 45 } }));
    answer = { status: 'ok', items: [], state: { cursor: 1 } };
    await evaluator.pass(id, live);
    answer = ok();
    await evaluator.pass(id, live);
    expect(polls.map((p) => p.params)).toEqual([{ q: 'x' }, { q: 'x' }]);
    expect(polls.map((p) => p.everyMin)).toEqual([45, 45]);
    expect(polls.map((p) => p.state)).toEqual([null, { cursor: 1 }]);
    expect(polls[0].now).toBe(T0);
  });

  it('a new one is told once', async () => {
    const id = create();
    answer = ok('a');
    await evaluator.pass(id, live);
    answer = ok(
      'a',
      item('b', {
        title: 'Invoice from Acme',
        detail: 'due Friday',
        value: 'ignored',
      }),
    );
    const result = await evaluator.pass(id, live);
    expect(result).toEqual({
      outcome: 'fired',
      note: 'told about 1 item',
      firingId: 'f2',
    });
    expect(store.firings(id, 5)).toEqual([
      {
        id: 'f2',
        lookoutId: id,
        version: 1,
        at: T0,
        status: 'told',
        told: 'push',
        items: [
          {
            key: 'b',
            title: 'Invoice from Acme',
            detail: 'due Friday',
            value: 'ignored',
            data: {},
          },
        ],
        title: 'Invoice from Acme',
        body: null,
        attentionId: 'core.lookouts:f2',
        note: null,
      },
    ]);
    expect(await listed()).toEqual(['core.lookouts:f2']);
    expect(shown).toEqual([
      {
        title: 'Lookout: Reply watch',
        body: 'Invoice from Acme — due Friday',
      },
    ]);
    expect(fired).toEqual([{ lookoutId: id, firingId: 'f2', told: 'push' }]);
    const [stored] = await attention.list();
    expect(stored.actions).toEqual([
      {
        id: 'open',
        label: 'Open',
        target: { view: 'lookouts', params: { lookoutId: id, firingId: 'f2' } },
      },
    ]);
    expect(stored.expiresAt).toBe(T0 + 7 * 24 * HOUR);
  });

  it('stops after the first firing unless stopAfterFirstFiring is false', async () => {
    const id = create();
    await evaluator.pass(id, live);
    answer = ok('a');
    await evaluator.pass(id, live);
    expect(store.get(id)).toMatchObject({
      state: 'stopped',
      stateReason: 'Told you once, then stopped',
    });
    const before = polls.length;
    await expect(evaluator.pass(id, live)).resolves.toEqual({
      outcome: 'nothing',
      note: 'not active',
    });
    expect(polls).toHaveLength(before);
  });

  it('stopAfterFirstFiring false keeps the lookout active', async () => {
    const id = create(definition({ when: { stopAfterFirstFiring: false } }));
    await evaluator.pass(id, live);
    answer = ok('a');
    await evaluator.pass(id, live);
    expect(store.get(id)?.state).toBe('active');
    expect(store.get(id)?.stateReason).toBeNull();
  });

  it('the same key in the next pass is not told again', async () => {
    const id = create(definition({ when: { stopAfterFirstFiring: false } }));
    await evaluator.pass(id, live);
    answer = ok('a');
    await evaluator.pass(id, live);
    now += 15 * MIN;
    await expect(evaluator.pass(id, live)).resolves.toEqual({
      outcome: 'nothing',
      note: 'nothing new',
    });
    expect(store.firings(id, 5)).toHaveLength(1);
    expect(shown).toHaveLength(1);
    expect(store.keys(id)[0]).toMatchObject({
      key: 'a',
      status: 'fired',
      firedAt: T0,
    });
  });

  it('baseline include_existing tells existing items on the first pass', async () => {
    const id = create(definition({ when: { baseline: 'include_existing' } }));
    answer = ok('a', 'b');
    const result = await evaluator.pass(id, live);
    expect(result).toMatchObject({ outcome: 'fired', firingId: 'f1' });
    const [firing] = store.firings(id, 5);
    expect(firing.items.map((i) => i.key)).toEqual(['a', 'b']);
    expect(firing.title).toBe('2 things: Reply watch');
    expect(store.keys(id).map((k) => k.status)).toEqual(['fired', 'fired']);
  });

  it('with a wait, a key that stays is told after the wait', async () => {
    const id = create(definition({ when: { waitMin: 60 } }));
    await evaluator.pass(id, live);
    answer = ok('a');
    await expect(evaluator.pass(id, live)).resolves.toEqual({
      outcome: 'nothing',
      note: 'waiting on 1 item',
    });
    expect(store.keys(id)[0]).toMatchObject({
      status: 'waiting',
      firstSeenAt: T0,
      waitUntil: T0 + HOUR,
    });
    now = T0 + 59 * MIN;
    await expect(evaluator.pass(id, live)).resolves.toMatchObject({
      outcome: 'nothing',
    });
    expect(shown).toEqual([]);
    now = T0 + HOUR;
    await expect(evaluator.pass(id, live)).resolves.toMatchObject({
      outcome: 'fired',
    });
    expect(shown).toHaveLength(1);
    expect(store.keys(id)[0]).toMatchObject({
      status: 'fired',
      firedAt: T0 + HOUR,
    });
  });

  it('with a wait, an answer checked before the wait ended holds the key until a later check', async () => {
    const id = create(definition({ when: { waitMin: 60 } }));
    await evaluator.pass(id, live);
    answer = ok('a');
    await evaluator.pass(id, live);
    now = T0 + HOUR;
    answer = { status: 'ok', items: [item('a')], asOf: T0 + HOUR - 1 };
    await expect(evaluator.pass(id, live)).resolves.toEqual({
      outcome: 'nothing',
      note: 'waiting for mail to be checked once more',
    });
    expect(shown).toEqual([]);
    now = T0 + HOUR + 15 * MIN;
    answer = { status: 'ok', items: [item('a')], asOf: T0 + HOUR + 1 };
    await expect(evaluator.pass(id, live)).resolves.toMatchObject({
      outcome: 'fired',
    });
  });

  it('with a wait, a key that disappears becomes gone and is never told', async () => {
    const id = create(
      definition({ when: { waitMin: 60, stopAfterFirstFiring: false } }),
    );
    await evaluator.pass(id, live);
    answer = ok('a');
    await evaluator.pass(id, live);
    now = T0 + 30 * MIN;
    answer = ok();
    await evaluator.pass(id, live);
    expect(store.keys(id)[0].status).toBe('gone');
    now = T0 + 3 * HOUR;
    answer = ok('a');
    await expect(evaluator.pass(id, live)).resolves.toMatchObject({
      outcome: 'nothing',
    });
    expect(store.keys(id)[0].status).toBe('gone');
    expect(shown).toEqual([]);
    expect(store.firings(id, 5)).toEqual([]);
  });

  it('a restart between commit and telling: recover tells it exactly once', async () => {
    const id = create();
    await evaluator.pass(id, live);
    const real = headsUp;
    let crash = true;
    const flaky: HeadsUp = {
      add: async (i) => {
        if (crash) throw new Error('disk gone');
        return real.add(i);
      },
    };
    answer = ok('a');
    const first = await evaluatorFor(flaky).pass(id, live);
    expect(first).toMatchObject({ outcome: 'error', firingId: 'f1' });
    expect(store.pendingFirings().map((f) => f.id)).toEqual(['f1']);
    expect(store.get(id)?.state).toBe('active');
    expect(await listed()).toEqual([]);

    crash = false;
    const second = evaluatorFor(flaky);
    await second.recover(live);
    await second.recover(live);
    expect(await listed()).toEqual(['core.lookouts:f1']);
    expect(shown).toHaveLength(1);
    expect(store.pendingFirings()).toEqual([]);
    expect(store.firings(id, 5)[0]).toMatchObject({
      status: 'told',
      attentionId: 'core.lookouts:f1',
    });
    expect(fired).toEqual([{ lookoutId: id, firingId: 'f1', told: 'push' }]);
    expect(store.get(id)?.state).toBe('stopped');
  });

  it('recover after the heads-up was added but not recorded adds nothing again', async () => {
    const id = create();
    await evaluator.pass(id, live);
    const real = headsUp;
    const addThenCrash: HeadsUp = {
      add: async (i) => {
        await real.add(i);
        throw new Error('crashed after adding');
      },
    };
    answer = ok('a');
    await evaluatorFor(addThenCrash).pass(id, live);
    expect(store.pendingFirings()).toHaveLength(1);
    await evaluator.recover(live);
    expect(shown).toHaveLength(1);
    expect(await listed()).toEqual(['core.lookouts:f1']);
    expect(store.pendingFirings()).toEqual([]);
  });

  describe('a lookout deleted while its heads-up is being delivered', () => {
    /** Two lookouts, each with a firing left pending by a failed delivery. */
    async function twoPending(): Promise<void> {
      create(definition(), undefined, 'lk1');
      create(definition(), undefined, 'lk2');
      await evaluator.pass('lk1', live);
      await evaluator.pass('lk2', live);
      const real = headsUp;
      const down: HeadsUp = {
        add: async () => {
          throw new Error('disk gone');
        },
        resolve: real.resolve,
      };
      answer = ok('a');
      await evaluatorFor(down).pass('lk1', live);
      await evaluatorFor(down).pass('lk2', live);
      expect(store.pendingFirings()).toHaveLength(2);
    }

    it('recovery holds the first delivery, the second lookout is deleted: nothing of it is told, its words stay wiped, unrelated heads-ups stay', async () => {
      await twoPending();
      await headsUp.add({
        id: 'core.lookouts:unrelated',
        producer: 'core.lookouts',
        title: 'other',
        detail: null,
        from: 'x',
        notify: false,
        expiresAt: null,
      });
      const [first, second] = store.pendingFirings();
      let release: () => void = () => {};
      const gate = new Promise<void>((r) => {
        release = r;
      });
      let entered: () => void = () => {};
      const inFirst = new Promise<void>((r) => {
        entered = r;
      });
      let calls = 0;
      const real = headsUp;
      const held: HeadsUp = {
        add: async (i) => {
          calls += 1;
          if (calls === 1) {
            entered();
            await gate;
          }
          return real.add(i);
        },
        resolve: real.resolve,
      };
      const recovering = evaluatorFor(held).recover(live);
      await inFirst;
      store.manage(second.lookoutId, 'delete', now);
      release();
      await recovering;

      expect((await listed()).sort()).toEqual(
        ['core.lookouts:unrelated', `core.lookouts:${first.id}`].sort(),
      );
      expect(shown).toHaveLength(1);
      expect(fired.map((f) => f.firingId)).toEqual([first.id]);
      expect(store.firing(second.id)).toMatchObject({
        status: 'skipped',
        title: '',
        body: null,
        items: [],
      });
      expect(store.pendingFirings()).toEqual([]);
    });

    it('an ordinary delivery that the delete overtakes is taken back and not announced', async () => {
      create(definition(), undefined, 'lk1');
      await evaluator.pass('lk1', live);
      const real = headsUp;
      const overtaken: HeadsUp = {
        add: async (i) => {
          store.manage('lk1', 'delete', now);
          return real.add(i);
        },
        resolve: real.resolve,
      };
      answer = ok('a');
      await evaluatorFor(overtaken).pass('lk1', live);
      expect(await listed()).toEqual([]);
      expect(fired).toEqual([]);
      expect(store.firings('lk1', 5)[0]).toMatchObject({
        status: 'skipped',
        title: '',
        items: [],
      });
    });
  });

  it('recover marks a firing of a deleted lookout skipped', async () => {
    const id = create();
    await evaluator.pass(id, live);
    answer = ok('a');
    const flaky: HeadsUp = {
      add: async () => {
        throw new Error('down');
      },
    };
    await evaluatorFor(flaky).pass(id, live);
    store.manage(id, 'delete', T0);
    await evaluator.recover(live);
    expect(store.firings(id, 5)[0]).toMatchObject({
      status: 'skipped',
      note: 'lookout was deleted',
    });
    expect(await listed()).toEqual([]);
  });

  it('losing the lead mid-pass tells nothing twice', async () => {
    const id = create();
    await evaluator.pass(id, live);

    // Lead lost while the source is being asked: nothing is written.
    const lost = new AbortController();
    registry.registerCore(decl, async (input) => {
      polls.push(input);
      lost.abort();
      return ok('a');
    });
    await expect(evaluator.pass(id, lost.signal)).resolves.toMatchObject({
      outcome: 'nothing',
    });
    expect(store.keys(id)).toEqual([]);
    expect(store.pendingFirings()).toEqual([]);

    // Lead lost right after the commit: the firing stays pending.
    const lost2 = new AbortController();
    const afterCommit: LookoutPassClient = {
      ...client,
      settle: async (input) => {
        const out = await client.settle(input);
        lost2.abort();
        return out;
      },
    };
    registry.registerCore(decl, async () => ok('a'));
    await evaluatorFor(headsUp, afterCommit).pass(id, lost2.signal);
    expect(store.pendingFirings().map((f) => f.id)).toEqual(['f1']);
    expect(shown).toEqual([]);

    // The new leader: recover tells it; its own pass finds the key consumed.
    const newLeader = evaluatorFor();
    await newLeader.recover(live);
    store.setState(id, 'active');
    await newLeader.pass(id, live);
    expect(shown).toHaveLength(1);
    expect(store.firings(id, 5)).toHaveLength(1);
    expect(await listed()).toEqual(['core.lookouts:f1']);
  });

  it('unavailable changes nothing and is not an error, three times running', async () => {
    const id2 = create(definition(), undefined, 'lk2');
    answer = {
      status: 'unavailable',
      reason:
        'mail from me@example.com has not finished syncing since 2026-12-07 06:00',
    };
    for (let i = 0; i < 3; i += 1) {
      now += 15 * MIN;
      await expect(evaluator.pass(id2, live)).resolves.toEqual({
        outcome: 'unavailable',
        note: 'mail from me@example.com has not finished syncing since 2026-12-07 06:00',
      });
    }
    expect(store.get(id2)?.state).toBe('active');
    expect(store.keys(id2)).toEqual([]);
    expect(store.sourceState(id2)).toBeNull();
    expect(store.runtime(id2)?.errors ?? 0).toBe(0);
    expect(await listed()).toEqual([]);
  });

  it('a block still waiting to start could not check now: never counted toward broken', async () => {
    const id = create();
    registry = createBlockRegistry({ coreTimeoutMs: 1_000, coreWaitMs: 5 });
    registry.registerCore(decl, () => new Promise<never>(() => undefined), {
      reportsStart: true,
    });
    evaluator = evaluatorFor();
    for (let i = 0; i < 4; i += 1) {
      now += 15 * MIN;
      await expect(evaluator.pass(id, live)).resolves.toEqual({
        outcome: 'unavailable',
        note: 'KIAgent was too busy to start this check within 0.005 s',
      });
    }
    expect(store.get(id)?.state).toBe('active');
    expect(store.runtime(id)?.errors ?? 0).toBe(0);
    expect(await listed()).toEqual([]);
    expect(shown).toEqual([]);
  });

  it('a block that runs past its time-out once started is an error', async () => {
    const id = create();
    registry = createBlockRegistry({ coreTimeoutMs: 5, coreWaitMs: 1_000 });
    registry.registerCore(
      decl,
      (_i, _signal, started) => {
        started();
        return new Promise<never>(() => undefined);
      },
      { reportsStart: true },
    );
    evaluator = evaluatorFor();
    await expect(evaluator.pass(id, live)).resolves.toEqual({
      outcome: 'error',
      note: `block ${decl.id} timed out after 5 ms`,
    });
    expect(store.runtime(id)?.errors).toBe(1);
  });

  it('three errors make it broken with one heads-up; a fourth pass does not run', async () => {
    const id = create();
    answer = new Error('no such table: foo');
    await expect(evaluator.pass(id, live)).resolves.toEqual({
      outcome: 'error',
      note: 'no such table: foo',
    });
    expect(store.runtime(id)?.errors).toBe(1);
    await evaluator.pass(id, live);
    expect(store.get(id)?.state).toBe('active');
    expect(shown).toEqual([]);
    await evaluator.pass(id, live);
    expect(store.get(id)).toMatchObject({
      state: 'broken',
      stateReason: 'no such table: foo',
    });
    expect(await listed()).toEqual([`core.lookouts:broken:${id}:${T0}`]);
    expect(shown).toEqual([
      {
        title: 'Lookout: Reply watch',
        body: 'Lookout "Reply watch" stopped working — no such table: foo',
      },
    ]);
    const [item0] = await attention.list();
    expect(item0.actions).toEqual([
      {
        id: 'open',
        label: 'Open',
        target: { view: 'lookouts', params: { lookoutId: id } },
      },
    ]);
    expect(item0.expiresAt).toBe(T0 + 7 * 24 * HOUR);
    const before = polls.length;
    await expect(evaluator.pass(id, live)).resolves.toEqual({
      outcome: 'nothing',
      note: 'not active',
    });
    expect(polls).toHaveLength(before);
    expect(shown).toHaveLength(1);
  });

  it('a successful pass resets the error count', async () => {
    const id = create();
    answer = new Error('flaky');
    await evaluator.pass(id, live);
    await evaluator.pass(id, live);
    expect(store.runtime(id)?.errors).toBe(2);
    answer = ok();
    await evaluator.pass(id, live);
    expect(store.runtime(id)?.errors).toBe(0);
  });

  it('over the daily cap it is told quietly', async () => {
    const id = create(
      definition({
        when: { stopAfterFirstFiring: false },
        tell: { capPerDay: 2 },
      }),
    );
    await evaluator.pass(id, live);
    const told: string[] = [];
    for (const key of ['a', 'b', 'c']) {
      now += 10 * MIN;
      answer = ok(key);
      const r = await evaluator.pass(id, live);
      told.push(store.firings(id, 1)[0].told);
      expect(r.outcome).toBe('fired');
    }
    expect(told).toEqual(['push', 'push', 'quiet']);
    expect(shown).toHaveLength(2);
    expect(fired.map((f) => f.told)).toEqual(['push', 'push', 'quiet']);
    expect(await listed()).toHaveLength(3);
    // a day later the cap has room again
    now += 25 * HOUR;
    answer = ok('d');
    await evaluator.pass(id, live);
    expect(store.firings(id, 1)[0].told).toBe('push');
  });

  it('inside the cooldown it is told quietly', async () => {
    const id = create(
      definition({
        when: { stopAfterFirstFiring: false },
        tell: { cooldownMin: 60 },
      }),
    );
    await evaluator.pass(id, live);
    answer = ok('a');
    now += 10 * MIN;
    await evaluator.pass(id, live);
    answer = ok('b');
    now += 30 * MIN;
    await evaluator.pass(id, live);
    answer = ok('c');
    now += 61 * MIN;
    await evaluator.pass(id, live);
    expect(store.firings(id, 5).map((f) => f.told)).toEqual([
      'push',
      'quiet',
      'push',
    ]);
  });

  it('a quiet firing does not use the cap: the cap counts only firings that notified', async () => {
    const id = create(
      definition({
        when: { stopAfterFirstFiring: false },
        tell: { capPerDay: 1 },
      }),
    );
    await evaluator.pass(id, live);
    answer = ok('a');
    now += 10 * MIN; // push at +10 min
    await evaluator.pass(id, live);
    answer = ok('b');
    now += 10 * MIN; // over the cap: quiet at +20 min
    await evaluator.pass(id, live);
    // At +24 h 15 min the push has left the window; the quiet one has not.
    answer = ok('c');
    now = T0 + 24 * HOUR + 15 * MIN;
    await evaluator.pass(id, live);
    expect(store.firings(id, 5).map((f) => f.told)).toEqual([
      'push',
      'quiet',
      'push',
    ]);
  });

  it('a quiet firing does not restart the cooldown', async () => {
    const id = create(
      definition({
        when: { stopAfterFirstFiring: false },
        tell: { cooldownMin: 60 },
      }),
    );
    await evaluator.pass(id, live);
    answer = ok('a');
    now += 10 * MIN; // push at +10
    await evaluator.pass(id, live);
    answer = ok('b');
    now += 30 * MIN; // quiet at +40
    await evaluator.pass(id, live);
    answer = ok('c');
    now += 40 * MIN; // +80: the push is 70 min old; the quiet one is 40
    await evaluator.pass(id, live);
    expect(store.firings(id, 5).map((f) => f.told)).toEqual([
      'push',
      'quiet',
      'push',
    ]);
  });

  it('with other keys still waiting, a fired lookout keeps running', async () => {
    const id = create(definition({ when: { waitMin: 60 } }));
    await evaluator.pass(id, live);
    answer = ok('a');
    await evaluator.pass(id, live); // a waits until +60
    now += 30 * MIN;
    answer = ok('a', 'b');
    await evaluator.pass(id, live); // b waits until +90
    now += 30 * MIN; // +60: a fires, b still waits
    await evaluator.pass(id, live);
    expect(store.firings(id, 5)).toHaveLength(1);
    expect(store.get(id)?.state).toBe('active');
    now += 30 * MIN; // +90: b fires, nothing waits any more
    await evaluator.pass(id, live);
    expect(store.firings(id, 5)).toHaveLength(2);
    expect(store.get(id)).toMatchObject({
      state: 'stopped',
      stateReason: 'Told you once, then stopped',
    });
  });

  it('stopAfterFirstFiring true stops even with keys still waiting', async () => {
    const id = create(
      definition({ when: { waitMin: 60, stopAfterFirstFiring: true } }),
    );
    await evaluator.pass(id, live);
    answer = ok('a');
    await evaluator.pass(id, live);
    now += 30 * MIN;
    answer = ok('a', 'b');
    await evaluator.pass(id, live);
    now += 30 * MIN;
    await evaluator.pass(id, live);
    expect(store.get(id)?.state).toBe('stopped');
  });

  it('a quiet lookout tells nothing on the desktop', async () => {
    const id = create(definition({ tell: { notify: 'quiet' } }));
    await evaluator.pass(id, live);
    answer = ok('a');
    await evaluator.pass(id, live);
    expect(shown).toEqual([]);
    expect(emitted).toEqual([]);
    expect(store.firings(id, 1)[0]).toMatchObject({
      told: 'quiet',
      status: 'told',
    });
    expect(await listed()).toHaveLength(1);
  });

  it('a missing block parks the lookout with "needs <owner>"', async () => {
    const id = create(definition({ block: 'zotero/library' }), [
      { id: 'zotero/library', owner: 'Zotero', title: 'Library' },
    ]);
    answer = new Error('must not be asked');
    await expect(evaluator.pass(id, live)).resolves.toEqual({
      outcome: 'unavailable',
      note: 'needs Zotero',
    });
    expect(polls).toEqual([]);
    expect(store.get(id)?.state).toBe('active');
    expect(store.runtime(id)?.errors ?? 0).toBe(0);
  });

  it('a rejected heads-up marks the firing skipped with the reason and is not emitted as fired', async () => {
    const id = create();
    await evaluator.pass(id, live);
    const refusing: HeadsUp = {
      add: async () => ({ added: false, rejected: 'item refused: too long' }),
    };
    answer = ok('a');
    const result = await evaluatorFor(refusing).pass(id, live);
    expect(result).toMatchObject({ outcome: 'fired', firingId: 'f1' });
    expect(store.firings(id, 1)[0]).toMatchObject({
      status: 'skipped',
      note: 'item refused: too long',
      attentionId: null,
    });
    expect(fired).toEqual([]);
    expect(store.keys(id)[0].status).toBe('fired');
    expect(store.get(id)).toMatchObject({
      state: 'stopped',
      stateReason: 'Could not tell you: item refused: too long',
    });
  });

  it('a title with a newline is made one line', async () => {
    const id = create();
    await evaluator.pass(id, live);
    answer = ok(
      item('a', {
        title: 'Line one\n\n  line\ttwo\u0007',
        detail: 'first\r\nsecond',
      }),
    );
    await evaluator.pass(id, live);
    const [stored] = await attention.list();
    expect(stored.title).toBe('Line one line two');
    expect(stored.detail).toBe('first second');
    expect(store.firings(id, 1)[0].title).toBe('Line one line two');
  });

  it('without a title the heads-up uses the lookout name; value and data.detail are not text', async () => {
    const id = create();
    await evaluator.pass(id, live);
    answer = ok(
      item('a', { value: 'not a title', data: { detail: 'not a detail' } }),
    );
    await evaluator.pass(id, live);
    const [stored] = await attention.list();
    expect(stored.title).toBe('Reply watch');
    expect(stored.detail).toBeNull();
    expect(store.firings(id, 1)[0].title).toBe('Reply watch');
  });

  it('cuts a long title to 80 and a long detail to 160 code points', async () => {
    const id = create();
    await evaluator.pass(id, live);
    answer = ok(
      item('a', {
        title: '\u{1F600}'.repeat(100),
        detail: 'd'.repeat(300),
      }),
    );
    await evaluator.pass(id, live);
    const [stored] = await attention.list();
    expect(Array.from(stored.title)).toHaveLength(80);
    expect(stored.detail).toBe('d'.repeat(160));
  });

  it('a read-only store ends the pass quietly', async () => {
    const id = create();
    await evaluator.pass(id, live);
    answer = ok('a');
    readOnly = true;
    await expect(evaluator.pass(id, live)).resolves.toEqual({
      outcome: 'nothing',
      note: 'not the leading device',
    });
    expect(store.keys(id)).toEqual([]);
    expect(shown).toEqual([]);
    expect(store.get(id)?.state).toBe('active');
    await expect(evaluator.recover(live)).resolves.toBeUndefined();
  });

  it('a failing broken-heads-up does not hide the poll error', async () => {
    const id = create();
    const logged: string[] = [];
    const down: HeadsUp = {
      add: async () => {
        throw new Error('attention is down');
      },
    };
    const ev = createEvaluator({
      pass: client,
      blocks: registry,
      headsUp: down,
      emitFired: () => {},
      now: () => now,
      log: (m) => logged.push(m),
    });
    answer = new Error('no such table: foo');
    await ev.pass(id, live);
    await ev.pass(id, live);
    await expect(ev.pass(id, live)).resolves.toEqual({
      outcome: 'error',
      note: 'no such table: foo',
    });
    expect(store.get(id)?.state).toBe('broken');
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain('attention is down');
  });

  it('a parameter failure counts as an error', async () => {
    const id = create();
    store.setState(id, 'paused'); // keep the draft's version, change the source
    store.setState(id, 'active');
    const bad = create(
      { ...definition(), source: { block: 'core/test', params: { q: 5 } } },
      undefined,
      'lk-bad',
    );
    await expect(evaluator.pass(bad, live)).resolves.toEqual({
      outcome: 'error',
      note: 'block core/test: q must be text',
    });
    expect(store.runtime(bad)?.errors).toBe(1);
  });

  it('a lookout paused while the source was being asked is left alone', async () => {
    const id = create();
    await evaluator.pass(id, live);
    registry.registerCore(decl, async () => {
      store.setState(id, 'paused');
      return ok('a');
    });
    await expect(evaluator.pass(id, live)).resolves.toEqual({
      outcome: 'nothing',
      note: 'not active',
    });
    expect(store.keys(id)).toEqual([]);
    expect(store.pendingFirings()).toEqual([]);
  });

  describe('through the worker procedures', () => {
    // What the worker boundary does to arguments and results.
    const clone = <T>(v: T): T => v8.deserialize(v8.serialize(v)) as T;
    const viaProc = (): LookoutPassClient => {
      const procs = lookoutPassProcs(
        createLookoutPass(db, { readOnly: () => readOnly, now: () => now }),
      );
      return createLookoutPassClient({
        proc: async (name, args) => clone(procs[name](clone(args))),
      });
    };

    it('tells a new item once', async () => {
      const id = create();
      const ev = evaluatorFor(headsUp, viaProc());
      await ev.pass(id, live);
      answer = ok('a');
      await expect(ev.pass(id, live)).resolves.toMatchObject({
        outcome: 'fired',
      });
      expect(shown).toHaveLength(1);
      expect(store.get(id)?.state).toBe('stopped');
    });

    it('a read-only copy still ends the pass quietly', async () => {
      const id = create();
      const ev = evaluatorFor(headsUp, viaProc());
      readOnly = true;
      answer = ok('a');
      await expect(ev.pass(id, live)).resolves.toEqual({
        outcome: 'nothing',
        note: 'not the leading device',
      });
      await expect(ev.recover(live)).resolves.toBeUndefined();
      expect(polls).toEqual([]);
    });
  });

  it('a read-only error from a block is never counted toward broken', async () => {
    const id = create();
    answer = new SyncReadOnly('a block write');
    for (let i = 0; i < 4; i += 1) {
      await expect(evaluator.pass(id, live)).resolves.toEqual({
        outcome: 'nothing',
        note: 'not the leading device',
      });
    }
    expect(store.runtime(id)?.errors ?? 0).toBe(0);
    expect(store.get(id)?.state).toBe('active');
  });

  it('a lookout that is not active is not polled', async () => {
    const id = create();
    store.setState(id, 'paused');
    await expect(evaluator.pass(id, live)).resolves.toEqual({
      outcome: 'nothing',
      note: 'not active',
    });
    await expect(evaluator.pass('ghost', live)).resolves.toEqual({
      outcome: 'nothing',
      note: 'not active',
    });
    expect(polls).toEqual([]);
  });
});
