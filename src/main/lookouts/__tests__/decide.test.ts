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
