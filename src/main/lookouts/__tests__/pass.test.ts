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
    store.activateDraft('lk', { max: 100, now: T0 });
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

  describe('stopWhenGone', () => {
    const WAIT = 60;
    const open = (when: Partial<LookoutDefinition['when']>) => {
      const d: LookoutDefinition = {
        ...def,
        when: { ...def.when, waitMin: WAIT, ...when },
      };
      store.saveDraft({
        id: 'sw',
        name: 'Nobody replied',
        request: 'r',
        createdBy: { client: null, transport: 'stdio' },
        endAt: null,
        version: { definition: d, description: 'd', blocks: [], egress: [] },
      });
      store.activateDraft('sw', { max: 100, now: T0 });
    };
    const settle = (items: string[], now: number, firingId?: string) =>
      ops.settle({
        lookoutId: 'sw',
        version: 1,
        result: answer(...items),
        now,
        ...(firingId ? { firingId } : {}),
      });

    it('a waiting key that goes gone stops the lookout with its reason, telling nothing', () => {
      open({ stopWhenGone: true });
      settle(['a'], T0, 'f1'); // waits
      expect(store.keys('sw')[0].status).toBe('waiting');
      expect(settle([], T0 + 10 * 60_000, 'f2')).toEqual({
        outcome: 'nothing',
        note: 'nothing left to wait for',
      });
      expect(store.keys('sw')[0].status).toBe('gone');
      expect(store.get('sw')).toMatchObject({
        state: 'stopped',
        stateReason: 'Nothing left to wait for',
      });
      expect(store.pendingFirings()).toEqual([]);
    });

    describe('a wait that ends after the mail was last checked', () => {
      const settleAsOf = (items: string[], now: number, asOf?: number) =>
        ops.settle({
          lookoutId: 'sw',
          version: 1,
          result: {
            ...answer(...items),
            ...(asOf !== undefined ? { asOf } : {}),
          },
          now,
          firingId: `f${now}`,
        });
      const END = T0 + WAIT * 60_000;

      it('keeps the key waiting, says why, and fires on the next check that is later', () => {
        open({});
        settleAsOf(['a'], T0, T0);
        expect(settleAsOf(['a'], END, END - 1)).toEqual({
          outcome: 'nothing',
          note: 'waiting for mail to be checked once more',
        });
        expect(store.keys('sw')[0].status).toBe('waiting');
        expect(settleAsOf(['a'], END + 60_000, END + 1).outcome).toBe('fired');
        expect(store.keys('sw')[0].status).toBe('fired');
      });

      it('fires as before when the answer has no asOf', () => {
        open({});
        settleAsOf(['a'], T0);
        expect(settleAsOf(['a'], END).outcome).toBe('fired');
      });

      it('does not stop a stopWhenGone lookout that is only held', () => {
        open({ stopWhenGone: true });
        settleAsOf(['a'], T0, T0);
        settleAsOf(['a'], END, END - 1);
        expect(store.get('sw')?.state).toBe('active');
      });
    });

    it('without the flag it stays active', () => {
      open({});
      settle(['a'], T0);
      expect(settle([], T0 + 10 * 60_000)).toEqual({
        outcome: 'nothing',
        note: 'nothing new',
      });
      expect(store.get('sw')?.state).toBe('active');
    });

    it('an old key going gone while a new key starts waiting keeps it active', () => {
      open({ stopWhenGone: true });
      settle(['a'], T0);
      expect(settle(['b'], T0 + 10 * 60_000)).toEqual({
        outcome: 'nothing',
        note: 'waiting on 1 item',
      });
      expect(store.get('sw')?.state).toBe('active');
    });

    it('a first pass that returns no rows keeps it active', () => {
      open({ stopWhenGone: true });
      expect(settle([], T0).outcome).toBe('nothing');
      expect(store.get('sw')?.state).toBe('active');
    });

    it('an unavailable pass keeps it active even with a gone key behind it', () => {
      open({ stopWhenGone: true });
      settle(['a'], T0);
      expect(
        ops.settle({
          lookoutId: 'sw',
          version: 1,
          result: { kind: 'unavailable', note: 'mail has not synced' },
          now: T0 + 10 * 60_000,
        }),
      ).toEqual({ outcome: 'unavailable', note: 'mail has not synced' });
      expect(store.get('sw')?.state).toBe('active');
    });

    it('baseline-only keys never trigger it: ignore_existing + wait stays active, a later new row waits and then goes gone', () => {
      open({ stopWhenGone: true, baseline: 'ignore_existing' });
      settle(['old1', 'old2'], T0);
      expect(store.keys('sw').map((k) => k.status)).toEqual([
        'baseline',
        'baseline',
      ]);
      expect(store.get('sw')?.state).toBe('active');
      settle(['old1', 'old2'], T0 + 10 * 60_000);
      expect(store.get('sw')?.state).toBe('active');
      settle(['old1', 'old2', 'new'], T0 + 20 * 60_000); // new waits
      expect(store.get('sw')?.state).toBe('active');
      expect(settle(['old1', 'old2'], T0 + 30 * 60_000)).toEqual({
        outcome: 'nothing',
        note: 'nothing left to wait for',
      });
      expect(store.get('sw')).toMatchObject({
        state: 'stopped',
        stateReason: 'Nothing left to wait for',
      });
    });

    it('a fired key never triggers it, whether the row stays or goes', () => {
      open({ stopWhenGone: true, stopAfterFirstFiring: false });
      settle(['a'], T0);
      expect(settle(['a'], T0 + WAIT * 60_000, 'f1').outcome).toBe('fired');
      expect(settle(['a'], T0 + 70 * 60_000).note).toBe('nothing new');
      expect(settle([], T0 + 80 * 60_000).note).toBe('nothing new');
      expect(store.get('sw')?.state).toBe('active');
    });

    it('without stopWhenGone a firing pass that leaves nothing waiting stops with the fired reason', () => {
      open({});
      settle(['a'], T0);
      expect(settle(['a'], T0 + WAIT * 60_000, 'f1').outcome).toBe('fired');
      expect(ops.finish({ firingId: 'f1', status: 'told', now: T0 })).toEqual({
        stopped: true,
      });
      expect(store.get('sw')).toMatchObject({
        state: 'stopped',
        stateReason: 'Told you once, then stopped',
      });
    });

    it('with stopWhenGone, a firing pass stopped by finish keeps the fired reason', () => {
      open({ stopWhenGone: true });
      settle(['a'], T0);
      expect(settle(['a'], T0 + WAIT * 60_000, 'f1').outcome).toBe('fired');
      ops.finish({ firingId: 'f1', status: 'told', now: T0 });
      expect(store.get('sw')).toMatchObject({
        state: 'stopped',
        stateReason: 'Told you once, then stopped',
      });
    });

    it('a pass that fires does not stop it for this reason', () => {
      open({ stopWhenGone: true, stopAfterFirstFiring: false });
      settle(['a'], T0);
      expect(settle(['a'], T0 + WAIT * 60_000, 'f1').outcome).toBe('fired');
      expect(store.get('sw')?.state).toBe('active');
    });
  });
});
