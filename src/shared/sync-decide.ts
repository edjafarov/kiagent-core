/** What a device does next about leading, from what the lease says and what
 *  core's sync status says. Pure: the caller carries the action out, reads the
 *  status again and asks again, until the answer is `wait`. */
import type { LeaseSnapshot, SyncStatusWire } from './contracts';

export type SyncDecision =
  /** Take the lead in `epoch`. `from` says what this device was: a follower
   *  the lease now names (`relay`: whether what it only applied from an
   *  interim leader must be asked about and re-published), or a leader moving
   *  into a newer grant. */
  | {
      do: 'lead';
      epoch: number;
      from: 'follower' | 'leader';
      relay: 'ask' | false;
    }
  /** A device with no history of leading starts the account's history. */
  | { do: 'seed'; epoch: number }
  /** Open with the pending head settled. `publish`: registration must record
   *  this device's head first; false when the account has no other device to
   *  read a stale one. */
  | { do: 'open-head'; publish: boolean }
  /** Open on the lease alone: nothing is pending. */
  | { do: 'open-lease' }
  /** Ask registration for the lead: the lease is still numbered for a leader
   *  that is gone. */
  | { do: 'ask-lead' }
  /** Another device leads: step down to follow `to`, then relaunch. */
  | { do: 'demote'; to: string }
  /** This device already stepped down and still owes its relaunch. */
  | { do: 'relaunch' }
  | { do: 'wait'; why: SyncWait };

export type SyncWait =
  /** Leading and open: serve. */
  | 'leading'
  /** The head is pending and the lease does not say the device is alone. */
  | 'head-pending'
  /** Nothing to do for this lease in this phase. */
  | 'settled';

export interface DecideInput {
  lease: Pick<
    LeaseSnapshot,
    'isMaster' | 'reason' | 'epoch' | 'holder' | 'approved'
  >;
  status: Pick<
    SyncStatusWire,
    'phase' | 'steppedDown' | 'joined' | 'epoch' | 'headPending'
  >;
  /** The id registration knows this device by. */
  deviceId: string;
  /** Registration can be asked for the lead from here. */
  canAskLead: boolean;
}

const wait = (why: SyncWait): SyncDecision => ({ do: 'wait', why });

export function decide(i: DecideInput): SyncDecision {
  const { lease, status } = i;
  const { phase } = status;
  const fenced = phase === 'leader-fenced';
  const numbered = typeof status.epoch === 'number';

  if (lease.isMaster && lease.reason === 'holder') {
    if (phase === 'follower')
      return { do: 'lead', epoch: lease.epoch, from: 'follower', relay: 'ask' };
    if (phase === 'alone' || phase === 'joining')
      return { do: 'seed', epoch: lease.epoch };
    // A tracking leader granted a newer epoch moves into it before it opens.
    if (numbered && lease.epoch > status.epoch)
      return { do: 'lead', epoch: lease.epoch, from: 'leader', relay: false };
    if (status.headPending || fenced) return { do: 'open-head', publish: true };
    return wait('leading');
  }

  if (lease.isMaster) {
    // Registration says this device leads on its own (solo, unjoined, signed
    // out).
    if (phase === 'follower') {
      // The leader this copy followed was removed and nobody else is left.
      // Only a device the account still trusts takes the history over.
      const leftAlone =
        status.joined &&
        lease.reason === 'solo' &&
        lease.approved === true &&
        numbered;
      if (!leftAlone) return wait('settled');
      if (lease.epoch > status.epoch)
        return {
          do: 'lead',
          epoch: lease.epoch,
          from: 'follower',
          relay: false,
        };
      return i.canAskLead ? { do: 'ask-lead' } : wait('settled');
    }
    if (status.headPending) {
      // A solo account has no other device to read a stale head. Every other
      // reason stays closed until registration records the head.
      if (lease.reason !== 'solo') return wait('head-pending');
      return fenced ? { do: 'open-head', publish: false } : wait('settled');
    }
    return fenced ? { do: 'open-lease' } : wait('settled');
  }

  const other = !!lease.holder && lease.holder !== i.deviceId;
  if (status.steppedDown) return other ? { do: 'relaunch' } : wait('settled');
  if ((phase === 'leader' || fenced) && other)
    return { do: 'demote', to: lease.holder as string };
  return wait('settled');
}
