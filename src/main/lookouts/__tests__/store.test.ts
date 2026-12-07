import Database from 'better-sqlite3';

import { migrate } from '../../core/store/schema';
import { SyncReadOnly } from '../../core/sync/role';
import { createLookoutStore, type LookoutStore } from '../store';
import type { LookoutDefinition } from '../types';

const HOUR = 60 * 60 * 1000;
const T0 = 1_700_000_000_000;

const definition: LookoutDefinition = {
  source: { block: 'mail.thread', params: { q: 'x' } },
  when: {
    fire: 'once',
    baseline: 'ignore_existing',
    waitMin: 7200,
    everyMin: 60,
  },
  steps: [],
  endings: [],
  tell: { notify: 'push', capPerDay: 3 },
};

const version = {
  definition,
  description: 'no reply in five days',
  blocks: [{ id: 'mail.thread', owner: 'core', title: 'Mail' }],
  egress: ['none'],
};

const dbs: Database.Database[] = [];
let now = T0;
let readOnly = false;

function open(): { db: Database.Database; store: LookoutStore } {
  const db = new Database(':memory:');
  dbs.push(db);
  migrate(db);
  return {
    db,
    store: createLookoutStore(db, { readOnly: () => readOnly, now: () => now }),
  };
}

function draft(store: LookoutStore, id = 'lk1') {
  return store.saveDraft({
    id,
    name: 'Reply watch',
    request: 'tell me if nobody replies',
    createdBy: { client: 'claude', transport: 'stdio' },
    endAt: null,
    version,
  });
}

const firing = (id: string) => ({
  id,
  lookoutId: 'lk1',
  version: 1,
  at: T0,
  status: 'pending' as const,
  told: 'push' as const,
  items: [{ key: 'k1', data: { n: 1 } }],
  title: 'Nobody replied',
  body: null,
});

beforeEach(() => {
  now = T0;
  readOnly = false;
});
afterEach(() => {
  for (const d of dbs) if (d.open) d.close();
  dbs.length = 0;
});

describe('lookout store', () => {
  it('saves a draft with version 1, idempotently, and keeps it unlisted until activated', () => {
    const { store } = open();
    const l = draft(store);
    expect(l).toMatchObject({
      id: 'lk1',
      state: 'active',
      activeVersion: null,
      createdAt: T0,
      deletedAt: null,
      createdBy: { client: 'claude', transport: 'stdio' },
    });
    now = T0 + 5;
    expect(draft(store).createdAt).toBe(T0);
    expect(store.list()).toEqual([]);
    store.activate('lk1', 1);
    store.activate('lk1', 1);
    expect(store.list().map((x) => x.id)).toEqual(['lk1']);
    expect(store.get('lk1')?.activeVersion).toBe(1);
  });

  it('a pass commits key changes, source state and the firing together', () => {
    const { db, store } = open();
    draft(store);
    store.commitPass({
      lookoutId: 'lk1',
      keyChanges: [
        { key: 'k1', status: 'waiting', firstSeenAt: T0, waitUntil: T0 + HOUR },
      ],
      sourceState: { cursor: 7 },
      firing: firing('f1'),
    });
    expect(store.keys('lk1')).toEqual([
      {
        key: 'k1',
        status: 'waiting',
        firstSeenAt: T0,
        waitUntil: T0 + HOUR,
        firedAt: null,
      },
    ]);
    expect(store.pendingFirings().map((f) => f.id)).toEqual(['f1']);
    expect(
      db.prepare(`SELECT state_json s FROM lookout_source_state`).get(),
    ).toEqual({ s: '{"cursor":7}' });

    // A second firing with the same id makes the firing insert throw.
    expect(() =>
      store.commitPass({
        lookoutId: 'lk1',
        keyChanges: [{ key: 'k2', status: 'baseline', firstSeenAt: T0 }],
        sourceState: { cursor: 8 },
        firing: firing('f1'),
      }),
    ).toThrow();
    expect(store.keys('lk1').map((k) => k.key)).toEqual(['k1']);
    expect(
      db.prepare(`SELECT state_json s FROM lookout_source_state`).get(),
    ).toEqual({ s: '{"cursor":7}' });
  });

  it('a pass upserts a key and leaves source state alone when none is given', () => {
    const { db, store } = open();
    draft(store);
    store.commitPass({
      lookoutId: 'lk1',
      keyChanges: [
        { key: 'k1', status: 'waiting', firstSeenAt: T0, waitUntil: T0 + HOUR },
      ],
      sourceState: { a: 1 },
    });
    store.commitPass({
      lookoutId: 'lk1',
      keyChanges: [{ key: 'k1', status: 'fired', firedAt: T0 + 2 * HOUR }],
    });
    expect(store.keys('lk1')).toEqual([
      {
        key: 'k1',
        status: 'fired',
        firstSeenAt: T0,
        waitUntil: T0 + HOUR,
        firedAt: T0 + 2 * HOUR,
      },
    ]);
    expect(
      db.prepare(`SELECT state_json s FROM lookout_source_state`).get(),
    ).toEqual({
      s: '{"a":1}',
    });
  });

  it('a pass without source state still leaves a source-state row (null), and reads it back', () => {
    const { store } = open();
    draft(store);
    expect(store.sourceState('lk1')).toBeNull();
    store.commitPass({
      lookoutId: 'lk1',
      keyChanges: [{ key: 'k1', status: 'baseline', firstSeenAt: T0 }],
    });
    expect(store.sourceState('lk1')).toEqual({ state: null });
    store.commitPass({
      lookoutId: 'lk1',
      keyChanges: [],
      sourceState: { cursor: 3 },
    });
    expect(store.sourceState('lk1')).toEqual({ state: { cursor: 3 } });
    store.commitPass({ lookoutId: 'lk1', keyChanges: [] });
    expect(store.sourceState('lk1')).toEqual({ state: { cursor: 3 } });
  });

  it('finishes a firing and lists firings newest first', () => {
    const { store } = open();
    draft(store);
    store.commitPass({
      lookoutId: 'lk1',
      keyChanges: [],
      firing: firing('f1'),
    });
    store.commitPass({
      lookoutId: 'lk1',
      keyChanges: [],
      firing: { ...firing('f2'), at: T0 + 10 },
    });
    store.finishFiring('f1', {
      status: 'told',
      attentionId: 'att1',
      note: 'ok',
    });
    expect(store.pendingFirings().map((f) => f.id)).toEqual(['f2']);
    const all = store.firings('lk1', 10);
    expect(all.map((f) => f.id)).toEqual(['f2', 'f1']);
    expect(all[1]).toMatchObject({
      status: 'told',
      attentionId: 'att1',
      note: 'ok',
    });
    expect(store.firings('lk1', 1)).toHaveLength(1);
  });

  it('a deleted lookout is not listed', () => {
    const { store } = open();
    draft(store);
    store.activate('lk1', 1);
    now = T0 + 9;
    store.softDelete('lk1');
    expect(store.list()).toEqual([]);
    expect(store.get('lk1')?.deletedAt).toBe(T0 + 9);
    expect(store.countLive()).toBe(0);
  });

  it('counts only listed lookouts that are active or broken', () => {
    const { store } = open();
    for (const id of ['a', 'b', 'c', 'd']) {
      draft(store, id);
      store.activate(id, 1);
    }
    draft(store, 'unactivated');
    store.setState('b', 'paused');
    store.setState('c', 'broken', 'source gone');
    expect(store.countLive()).toBe(3);
    expect(store.get('c')).toMatchObject({
      state: 'broken',
      stateReason: 'source gone',
    });
    store.setState('c', 'active');
    expect(store.get('c')?.stateReason).toBeNull();
  });

  it('a draft older than 24 hours is pruned with its versions, an activated one is not', () => {
    const { db, store } = open();
    draft(store, 'old-draft');
    draft(store, 'old-active');
    store.activate('old-active', 1);
    now = T0 + 25 * HOUR;
    draft(store, 'new-draft');
    store.prune({
      firingsBefore: 0,
      runsBefore: 0,
      draftsBefore: now - 24 * HOUR,
    });
    expect(store.get('old-draft')).toBeNull();
    expect(store.get('old-active')).not.toBeNull();
    expect(store.get('new-draft')).not.toBeNull();
    expect(
      db
        .prepare(`SELECT lookout_id FROM lookout_versions ORDER BY lookout_id`)
        .all(),
    ).toEqual([{ lookout_id: 'new-draft' }, { lookout_id: 'old-active' }]);
  });

  it('prunes old firings and run lines only', () => {
    const { store } = open();
    draft(store);
    store.commitPass({
      lookoutId: 'lk1',
      keyChanges: [],
      firing: { ...firing('old'), at: 100 },
    });
    store.commitPass({
      lookoutId: 'lk1',
      keyChanges: [],
      firing: { ...firing('new'), at: 900 },
    });
    now = 100;
    store.logRun('lk1', 'old line');
    now = 900;
    store.logRun('lk1', 'new line');
    store.prune({ firingsBefore: 500, runsBefore: 500, draftsBefore: 0 });
    expect(store.firings('lk1', 10).map((f) => f.id)).toEqual(['new']);
    expect(store.runs('lk1', 10)).toEqual([{ at: 900, line: 'new line' }]);
  });

  it('keeps runtime, marks due and reports the earliest due active lookout', () => {
    const { store } = open();
    expect(store.earliestDue()).toBeNull();
    draft(store, 'a');
    draft(store, 'b');
    store.activate('a', 1);
    store.activate('b', 1);
    expect(store.earliestDue()).toBe(T0);
    store.setRuntime('a', {
      nextRunAt: T0 + 3 * HOUR,
      lastResult: 'ok',
      errors: 0,
    });
    store.setRuntime('b', { nextRunAt: T0 + HOUR, lastCheckAt: T0 });
    expect(store.runtime('a')).toEqual({
      nextRunAt: T0 + 3 * HOUR,
      lastCheckAt: null,
      lastResult: 'ok',
      errors: 0,
    });
    expect(store.earliestDue()).toBe(T0 + HOUR);
    store.setState('b', 'paused');
    expect(store.earliestDue()).toBe(T0 + 3 * HOUR);
    now = T0 + 50;
    store.markDue(['a', 'ghost']);
    expect(store.runtime('a')?.nextRunAt).toBe(T0 + 50);
    expect(store.runtime('ghost')?.nextRunAt).toBe(T0 + 50);
    expect(store.earliestDue()).toBe(T0 + 50);
  });

  it('writes refuse on a read-only device and reads still work', () => {
    const { store } = open();
    draft(store);
    store.activate('lk1', 1);
    readOnly = true;
    const writes: (() => unknown)[] = [
      () => draft(store, 'x'),
      () => store.activate('lk1', 1),
      () => store.setState('lk1', 'paused'),
      () => store.softDelete('lk1'),
      () => store.commitPass({ lookoutId: 'lk1', keyChanges: [] }),
      () => store.finishFiring('f', { status: 'told' }),
      () => store.setRuntime('lk1', { errors: 1 }),
      () => store.logRun('lk1', 'x'),
      () => store.markDue(['lk1']),
      () => store.prune({ firingsBefore: 1, runsBefore: 1, draftsBefore: 1 }),
    ];
    for (const w of writes) expect(w).toThrow(SyncReadOnly);
    expect(store.get('lk1')?.state).toBe('active');
    expect(store.list()).toHaveLength(1);
    expect(store.keys('lk1')).toEqual([]);
    expect(store.pendingFirings()).toEqual([]);
    expect(store.firings('lk1', 5)).toEqual([]);
    expect(store.runtime('lk1')).toBeNull();
    expect(store.version('lk1', 1)?.description).toBe('no reply in five days');
  });
});
