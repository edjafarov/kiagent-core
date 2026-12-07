import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';

import { openDb, type AppDb } from '../../db/app-db';
import { createHeadsUp, type HeadsUp } from '../../attention/heads-up';
import { createAttentionService } from '../../attention/service';
import { migrate } from '../../core/store/schema';
import type {
  LookoutBlockDecl,
  SourcePollInput,
  SourcePollResult,
} from '../../../shared/lookout-blocks';
import { createEvaluator } from '../evaluate';
import { createBlockRegistry } from '../registry';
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
  params: { type: 'object', properties: {} },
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
    s: LookoutStore = store,
    h: HeadsUp = headsUp,
  ): ReturnType<typeof createEvaluator> =>
    createEvaluator({
      store: s,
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
    store.activate(id, 1);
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

  it('polls with the lookout cadence as everyMin, its saved state and the source params', async () => {
    const id = create(definition({ when: { everyMin: 45 } }));
    answer = { status: 'ok', items: [], state: { cursor: 1 } };
    await evaluator.pass(id, live);
    answer = ok();
    await evaluator.pass(id, live);
    expect(polls.map((p) => p.params)).toEqual([
      { q: 'x', everyMin: 45 },
      { q: 'x', everyMin: 45 },
    ]);
    expect(polls.map((p) => p.state)).toEqual([null, { cursor: 1 }]);
    expect(polls[0].now).toBe(T0);
  });

  it('a new one is told once', async () => {
    const id = create();
    answer = ok('a');
    await evaluator.pass(id, live);
    answer = ok(
      'a',
      item('b', { value: 'Invoice from Acme', data: { detail: 'due Friday' } }),
    );
    const result = await evaluator.pass(id, live);
    expect(result).toEqual({
      outcome: 'fired',
      note: 'told about 1 item',
      firingId: 'f1',
    });
    expect(store.firings(id, 5)).toEqual([
      {
        id: 'f1',
        lookoutId: id,
        version: 1,
        at: T0,
        status: 'told',
        told: 'push',
        items: [
          {
            key: 'b',
            value: 'Invoice from Acme',
            data: { detail: 'due Friday' },
          },
        ],
        title: 'Invoice from Acme',
        body: null,
        attentionId: 'core.lookouts:f1',
        note: null,
      },
    ]);
    expect(await listed()).toEqual(['core.lookouts:f1']);
    expect(shown).toEqual([
      {
        title: 'Lookout: Reply watch',
        body: 'Invoice from Acme — due Friday',
      },
    ]);
    expect(fired).toEqual([{ lookoutId: id, firingId: 'f1', told: 'push' }]);
    const [stored] = await attention.list();
    expect(stored.actions).toEqual([
      {
        id: 'open',
        label: 'Open',
        target: { view: 'lookouts', params: { lookoutId: id, firingId: 'f1' } },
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
    const first = await evaluatorFor(store, flaky).pass(id, live);
    expect(first).toMatchObject({ outcome: 'error', firingId: 'f1' });
    expect(store.pendingFirings().map((f) => f.id)).toEqual(['f1']);
    expect(store.get(id)?.state).toBe('active');
    expect(await listed()).toEqual([]);

    crash = false;
    const second = evaluatorFor(store, flaky);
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
    await evaluatorFor(store, addThenCrash).pass(id, live);
    expect(store.pendingFirings()).toHaveLength(1);
    await evaluator.recover(live);
    expect(shown).toHaveLength(1);
    expect(await listed()).toEqual(['core.lookouts:f1']);
    expect(store.pendingFirings()).toEqual([]);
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
    await evaluatorFor(store, flaky).pass(id, live);
    store.softDelete(id);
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
    const afterCommit: LookoutStore = {
      ...store,
      commitPass: (i) => {
        store.commitPass(i);
        lost2.abort();
      },
    };
    registry.registerCore(decl, async () => ok('a'));
    await evaluatorFor(afterCommit).pass(id, lost2.signal);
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
    expect(await listed()).toEqual([`core.lookouts:broken:${id}`]);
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
    const result = await evaluatorFor(store, refusing).pass(id, live);
    expect(result).toMatchObject({ outcome: 'fired', firingId: 'f1' });
    expect(store.firings(id, 1)[0]).toMatchObject({
      status: 'skipped',
      note: 'item refused: too long',
      attentionId: null,
    });
    expect(fired).toEqual([]);
    expect(store.keys(id)[0].status).toBe('fired');
    expect(store.get(id)?.state).toBe('stopped');
  });

  it('a title with a newline is made one line', async () => {
    const id = create();
    await evaluator.pass(id, live);
    answer = ok(
      item('a', {
        value: 'Line one\n\n  line\ttwo\u0007',
        data: { detail: 'first\r\nsecond' },
      }),
    );
    await evaluator.pass(id, live);
    const [stored] = await attention.list();
    expect(stored.title).toBe('Line one line two');
    expect(stored.detail).toBe('first second');
    expect(store.firings(id, 1)[0].title).toBe('Line one line two');
  });

  it('cuts a long title to 80 and a long detail to 160 code points', async () => {
    const id = create();
    await evaluator.pass(id, live);
    answer = ok(
      item('a', {
        value: '\u{1F600}'.repeat(100),
        data: { detail: 'd'.repeat(300) },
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
