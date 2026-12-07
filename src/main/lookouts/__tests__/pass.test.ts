import Database from 'better-sqlite3';

import { migrate } from '../../core/store/schema';
import { SyncReadOnly } from '../../core/sync/role';
import { createLookoutPass, type LookoutPassOps } from '../pass';
import { createLookoutStore, type LookoutStore } from '../store';
import type { LookoutDefinition } from '../types';

const T0 = 1_700_000_000_000;

const def: LookoutDefinition = {
  source: { block: 'core/test', params: {} },
  when: { fire: 'once', baseline: 'include_existing', everyMin: 15 },
  steps: [],
  endings: [],
  tell: { notify: 'push', capPerDay: 5 },
};

describe('pass operations', () => {
  let db: Database.Database;
  let store: LookoutStore;
  let ops: LookoutPassOps;
  let readOnly: boolean;

  beforeEach(() => {
    readOnly = false;
    db = new Database(':memory:');
    migrate(db);
    store = createLookoutStore(db, { readOnly: () => readOnly, now: () => T0 });
    ops = createLookoutPass(db, { readOnly: () => readOnly, now: () => T0 });
    store.saveDraft({
      id: 'lk',
      name: 'Watch',
      request: 'r',
      createdBy: { client: null, transport: 'stdio' },
      endAt: null,
      version: { definition: def, description: 'd', blocks: [], egress: [] },
    });
    store.activate('lk', 1);
  });
  afterEach(() => db.close());

  const answer = (...keys: string[]) => ({
    kind: 'answer' as const,
    items: keys.map((key) => ({ key, data: {} })),
  });

  it('settle writes nothing when the active version is no longer the one polled', () => {
    expect(
      ops.settle({
        lookoutId: 'lk',
        version: 2,
        result: answer('a'),
        now: T0,
        firingId: 'f1',
      }),
    ).toEqual({ outcome: 'nothing', note: 'not active' });
    expect(store.keys('lk')).toEqual([]);
    expect(store.sourceState('lk')).toBeNull();
  });

  it('settle decides on the ledger as it is now: two settles with the same answer fire once', () => {
    const first = ops.settle({
      lookoutId: 'lk',
      version: 1,
      result: answer('a'),
      now: T0,
      firingId: 'f1',
    });
    const second = ops.settle({
      lookoutId: 'lk',
      version: 1,
      result: answer('a'),
      now: T0,
      firingId: 'f2',
    });
    expect(first.outcome).toBe('fired');
    expect(second).toEqual({ outcome: 'nothing', note: 'nothing new' });
    expect(store.pendingFirings().map((f) => f.id)).toEqual(['f1']);
  });

  it('finishing a firing twice changes nothing the second time', () => {
    ops.settle({
      lookoutId: 'lk',
      version: 1,
      result: answer('a'),
      now: T0,
      firingId: 'f1',
    });
    expect(ops.finish({ firingId: 'f1', status: 'told', now: T0 })).toEqual({
      stopped: true,
    });
    store.setState('lk', 'active');
    expect(
      ops.finish({ firingId: 'f1', status: 'skipped', reason: 'x', now: T0 }),
    ).toEqual({ stopped: false });
    expect(store.firing('f1')).toMatchObject({
      status: 'told',
      attentionId: 'core.lookouts:f1',
    });
    expect(store.get('lk')?.state).toBe('active');
  });

  it('a read-only copy refuses every operation with SyncReadOnly', () => {
    readOnly = true;
    expect(() => ops.begin({ lookoutId: 'lk', now: T0 })).toThrow(SyncReadOnly);
    expect(() =>
      ops.settle({
        lookoutId: 'lk',
        version: 1,
        result: answer('a'),
        now: T0,
        firingId: 'f',
      }),
    ).toThrow(SyncReadOnly);
    expect(() =>
      ops.finish({ firingId: 'f', status: 'told', now: T0 }),
    ).toThrow(SyncReadOnly);
    expect(ops.pending()).toEqual([]);
  });
});
