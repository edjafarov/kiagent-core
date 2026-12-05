/** The decision table: what a device does next about leading, with no peer
 *  and no database. */
import type { LeaseSnapshot, SyncPhaseWire } from '../contracts';
import { decide, type DecideInput } from '../sync-decide';

const ME = 'me';
const lease = (o: Partial<LeaseSnapshot>): DecideInput['lease'] => ({
  isMaster: false,
  reason: 'follower',
  approved: true,
  holder: null,
  epoch: 3,
  ...o,
});
const status = (
  phase: SyncPhaseWire,
  o: Partial<DecideInput['status']> = {},
): DecideInput['status'] => ({
  phase,
  steppedDown: false,
  joined: true,
  epoch: 3,
  headPending: false,
  ...o,
});
const ask = (
  l: DecideInput['lease'],
  s: DecideInput['status'],
  canAskLead = true,
) => decide({ lease: l, status: s, deviceId: ME, canAskLead });

const holder = lease({ isMaster: true, reason: 'holder', holder: ME });
const solo = lease({ isMaster: true, reason: 'solo', holder: ME });
const other = lease({ holder: 'other' });

describe('the lease names this device the holder', () => {
  it.each([
    [
      'a follower takes over and asks what to relay',
      status('follower', { epoch: 2 }),
      { do: 'lead', epoch: 3, from: 'follower', relay: 'ask' },
    ],
    [
      'a device that never led seeds',
      status('alone', { joined: false, epoch: 0 }),
      { do: 'seed', epoch: 3 },
    ],
    [
      'a joining device seeds',
      status('joining', { joined: false, epoch: 0 }),
      { do: 'seed', epoch: 3 },
    ],
    [
      'a leader granted a newer epoch moves into it first',
      status('leader', { epoch: 2 }),
      { do: 'lead', epoch: 3, from: 'leader', relay: false },
    ],
    [
      'a fenced leader granted a newer epoch moves into it before it opens',
      status('leader-fenced', { epoch: 2, headPending: true }),
      { do: 'lead', epoch: 3, from: 'leader', relay: false },
    ],
    [
      'a fenced leader publishes its head and opens',
      status('leader-fenced'),
      { do: 'open-head', publish: true },
    ],
    [
      'a leader with its head pending publishes it',
      status('leader', { headPending: true }),
      { do: 'open-head', publish: true },
    ],
    ['an open leader serves', status('leader'), { do: 'wait', why: 'leading' }],
  ])('%s', (_name, s, expected) => {
    expect(ask(holder, s)).toEqual(expected);
  });
});

describe('the lease says this device leads on its own', () => {
  it.each([
    [
      'a boot-fenced leader opens on the lease',
      solo,
      status('leader-fenced'),
      { do: 'open-lease' },
    ],
    [
      'a signed-out fenced leader opens on the lease',
      lease({ isMaster: true, reason: 'not-signed-in' }),
      status('leader-fenced'),
      { do: 'open-lease' },
    ],
    [
      'a solo fenced leader with its head pending opens through the head',
      solo,
      status('leader-fenced', { headPending: true }),
      { do: 'open-head', publish: false },
    ],
    [
      'an unjoined fenced leader with its head pending stays closed',
      lease({ isMaster: true, reason: 'unjoined' }),
      status('leader-fenced', { headPending: true }),
      { do: 'wait', why: 'head-pending' },
    ],
    [
      'an open leader has nothing to do',
      solo,
      status('leader'),
      { do: 'wait', why: 'settled' },
    ],
    [
      'a lone device has nothing to do',
      solo,
      status('alone', { joined: false, epoch: 0 }),
      { do: 'wait', why: 'settled' },
    ],
    [
      'a follower left alone under a newer lease takes the history over, relaying nothing',
      solo,
      status('follower', { epoch: 2 }),
      { do: 'lead', epoch: 3, from: 'follower', relay: false },
    ],
    [
      'a follower left alone under the lease it already has asks for the lead',
      solo,
      status('follower', { epoch: 3 }),
      { do: 'ask-lead' },
    ],
    [
      'a follower the account no longer trusts does not take over',
      lease({ isMaster: true, reason: 'solo', approved: false }),
      status('follower', { epoch: 2 }),
      { do: 'wait', why: 'settled' },
    ],
    [
      'a follower that never finished joining does not take over',
      solo,
      status('follower', { epoch: 2, joined: false }),
      { do: 'wait', why: 'settled' },
    ],
    [
      'a signed-out follower stays a follower',
      lease({ isMaster: true, reason: 'not-signed-in' }),
      status('follower', { epoch: 2 }),
      { do: 'wait', why: 'settled' },
    ],
  ])('%s', (_name, l, s, expected) => {
    expect(ask(l, s)).toEqual(expected);
  });

  it('a follower left alone that cannot ask registration waits', () => {
    expect(ask(solo, status('follower', { epoch: 3 }), false)).toEqual({
      do: 'wait',
      why: 'settled',
    });
  });
});

describe('the lease names another device', () => {
  it.each([
    [
      'an open leader steps down',
      status('leader'),
      { do: 'demote', to: 'other' },
    ],
    [
      'a fenced leader steps down',
      status('leader-fenced'),
      { do: 'demote', to: 'other' },
    ],
    [
      'a device that already stepped down owes only its relaunch',
      status('follower', { steppedDown: true }),
      { do: 'relaunch' },
    ],
    [
      'a follower keeps following',
      status('follower'),
      { do: 'wait', why: 'settled' },
    ],
    [
      'a device that never led has nothing to step down from',
      status('alone', { joined: false, epoch: 0 }),
      { do: 'wait', why: 'settled' },
    ],
  ])('%s', (_name, s, expected) => {
    expect(ask(other, s)).toEqual(expected);
  });

  it.each([
    ['no holder is named', lease({ holder: null })],
    ['the holder named is this device', lease({ holder: ME })],
  ])('a leader does not step down when %s', (_name, l) => {
    expect(ask(l, status('leader'))).toEqual({ do: 'wait', why: 'settled' });
    expect(ask(l, status('follower', { steppedDown: true }))).toEqual({
      do: 'wait',
      why: 'settled',
    });
  });
});
