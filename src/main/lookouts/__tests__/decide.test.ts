import { decide } from '../decide';
import type { LookoutKey } from '../store';
import type { LookoutDefinition } from '../types';

const NOW = 1_000_000;
const MIN = 60_000;

const when = (
  over: Partial<LookoutDefinition['when']> = {},
): LookoutDefinition['when'] => ({
  fire: 'once',
  baseline: 'ignore_existing',
  everyMin: 15,
  ...over,
});
const item = (key: string) => ({ key, data: {} });
const key = (
  k: string,
  status: LookoutKey['status'],
  waitUntil: number | null = null,
): LookoutKey => ({
  key: k,
  status,
  firstSeenAt: 1,
  waitUntil,
  firedAt: null,
});

describe('decide', () => {
  it('first pass with ignore_existing makes every key baseline and fires nothing', () => {
    expect(decide([], [item('a'), item('b')], when(), NOW, true)).toEqual({
      changes: [
        { key: 'a', status: 'baseline', firstSeenAt: NOW },
        { key: 'b', status: 'baseline', firstSeenAt: NOW },
      ],
      fire: [],
      waiting: 0,
    });
  });

  it('first pass with include_existing treats keys as new', () => {
    const d = decide(
      [],
      [item('a')],
      when({ baseline: 'include_existing' }),
      NOW,
      true,
    );
    expect(d.fire).toEqual([item('a')]);
    expect(d.changes).toEqual([]);
  });

  it('a new key without waitMin fires', () => {
    const d = decide(
      [key('a', 'baseline')],
      [item('a'), item('b')],
      when(),
      NOW,
      false,
    );
    expect(d).toEqual({ changes: [], fire: [item('b')], waiting: 0 });
  });

  it('a new key with waitMin is written waiting until now + waitMin', () => {
    const d = decide([], [item('a')], when({ waitMin: 90 }), NOW, false);
    expect(d).toEqual({
      changes: [
        {
          key: 'a',
          status: 'waiting',
          firstSeenAt: NOW,
          waitUntil: NOW + 90 * MIN,
        },
      ],
      fire: [],
      waiting: 1,
    });
  });

  it('a waiting key returned exactly at waitUntil fires; one millisecond earlier it does not', () => {
    const ledger = [key('a', 'waiting', NOW)];
    expect(
      decide(ledger, [item('a')], when({ waitMin: 5 }), NOW, false),
    ).toEqual({
      changes: [],
      fire: [item('a')],
      waiting: 0,
    });
    expect(
      decide(ledger, [item('a')], when({ waitMin: 5 }), NOW - 1, false),
    ).toEqual({
      changes: [],
      fire: [],
      waiting: 1,
    });
  });

  describe('a waiting key and the mail check behind the answer', () => {
    const ledger = [key('a', 'waiting', NOW)];
    const w = when({ waitMin: 5 });

    it('is not fired when the answer is from a pass that started before the wait ended', () => {
      const d = decide(ledger, [item('a')], w, NOW, false, NOW - 1);
      expect(d.fire).toEqual([]);
      expect(d.waiting).toBe(1);
      expect(d.held).toBe(1);
      expect(d.changes).toEqual([]);
    });

    it('fires when the pass started exactly when, or after, the wait ended', () => {
      expect(decide(ledger, [item('a')], w, NOW, false, NOW).fire).toEqual([
        item('a'),
      ]);
      const late = decide(ledger, [item('a')], w, NOW, false, NOW + 1);
      expect(late.fire).toEqual([item('a')]);
      expect(late.held).toBeUndefined();
    });

    it('fires as before when the answer says nothing about when it was checked', () => {
      expect(decide(ledger, [item('a')], w, NOW, false).fire).toEqual([
        item('a'),
      ]);
    });

    it('does not touch keys without a wait, and a held key that is gone still goes gone', () => {
      const d = decide([], [item('x')], when(), NOW, false, 1);
      expect(d.fire).toEqual([item('x')]);
      expect(decide(ledger, [], w, NOW, false, 1).changes).toEqual([
        { key: 'a', status: 'gone' },
      ]);
    });
  });

  it('a waiting key that is not returned becomes gone', () => {
    const d = decide(
      [key('a', 'waiting', NOW + MIN)],
      [],
      when({ waitMin: 5 }),
      NOW,
      false,
    );
    expect(d).toEqual({
      changes: [{ key: 'a', status: 'gone' }],
      fire: [],
      waiting: 0,
    });
  });

  it('the same key twice in one answer fires once', () => {
    expect(decide([], [item('a'), item('a')], when(), NOW, false).fire).toEqual(
      [item('a')],
    );
  });

  it('baseline, fired and gone keys never fire again', () => {
    const ledger = [key('a', 'baseline'), key('b', 'fired'), key('c', 'gone')];
    expect(
      decide(ledger, [item('a'), item('b'), item('c')], when(), NOW, false),
    ).toEqual({
      changes: [],
      fire: [],
      waiting: 0,
    });
  });
});
