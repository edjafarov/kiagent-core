import type { LookoutItem } from '../../shared/lookout-blocks';
import type { KeyChange, LookoutKey } from './store';
import type { LookoutDefinition } from './types';

export interface Decision {
  /** Ledger writes for keys that did not fire. */
  changes: KeyChange[];
  /** Items that fire now, in the order the source returned them. */
  fire: LookoutItem[];
  /** Keys still waiting after this pass. */
  waiting: number;
  /** How many of those waiting keys have run out their wait but are held
   *  because the answer is from a mail check that began before it ended.
   *  Absent when none. */
  held?: number;
}

/** The ledger comparison of one pass (spec section 8, steps 2 and 3), pure. */
export function decide(
  ledger: LookoutKey[],
  items: LookoutItem[],
  when: LookoutDefinition['when'],
  now: number,
  firstPass: boolean,
  /** When the data behind the answer was last known complete (epoch ms). A
   *  waiting key whose wait ended after that is not fired yet: a reply that
   *  arrived just before the wait ended may not be in the data. */
  asOf?: number,
): Decision {
  const known = new Map(ledger.map((k) => [k.key, k]));
  const returned = new Map<string, LookoutItem>();
  for (const it of items) if (!returned.has(it.key)) returned.set(it.key, it);
  const waitMs = when.waitMin === undefined ? null : when.waitMin * 60_000;
  const changes: KeyChange[] = [];
  const fire: LookoutItem[] = [];
  let waiting = 0;
  let held = 0;
  for (const it of returned.values()) {
    const seen = known.get(it.key);
    if (!seen) {
      if (firstPass && when.baseline === 'ignore_existing') {
        changes.push({ key: it.key, status: 'baseline', firstSeenAt: now });
      } else if (waitMs !== null) {
        changes.push({
          key: it.key,
          status: 'waiting',
          firstSeenAt: now,
          waitUntil: now + waitMs,
        });
        waiting += 1;
      } else {
        fire.push(it);
      }
    } else if (seen.status === 'waiting') {
      const until = seen.waitUntil ?? 0;
      if (until > now) waiting += 1;
      else if (asOf !== undefined && asOf < until) {
        waiting += 1;
        held += 1;
      } else fire.push(it);
    }
  }
  for (const seen of known.values()) {
    if (seen.status === 'waiting' && !returned.has(seen.key)) {
      changes.push({ key: seen.key, status: 'gone' });
    }
  }
  return { changes, fire, waiting, ...(held > 0 ? { held } : {}) };
}
