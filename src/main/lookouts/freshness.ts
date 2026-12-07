import type { Account } from '../../shared/contracts';

/** The longest live pull cadence of the mail sources core ships is 15 minutes
 *  (gmail, imap; the folder sources run every 30), so a pass that started in
 *  the last hour is at most two cadences old. It does not grow with a
 *  lookout's own cadence: a daily lookout needs the same fresh mail. */
export const FRESH_WINDOW_MIN = 60;
const MINUTE = 60_000;

const two = (n: number): string => String(n).padStart(2, '0');

/** Local time, e.g. "2026-12-07 09:05". */
function localTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** The answer to "is mail from these accounts complete enough to say that
 *  something has NOT happened?" `null` means yes; otherwise one sentence.
 *
 *  An account is caught up when a sync pass that ran to its clean end STARTED
 *  within the last hour AND since this device last started or woke from sleep
 *  (a pass from before the sleep says nothing about mail that arrived while
 *  the laptop was closed). A source that never ends its pull never records a
 *  completed pass, so it is reported as never finished. */
export function createFreshness(d: {
  accounts(): Promise<Account[]>;
  /** The later of app start and the last resume from sleep (epoch ms). */
  since(): number;
}): (accountIds: string[], now: number) => Promise<string | null> {
  return async (accountIds, now) => {
    const all = await d.accounts();
    for (const id of accountIds) {
      const account = all.find((a) => a.id === id);
      if (!account) return `account ${id} is not connected`;
      if (account.status === 'needsReauth' || account.status === 'error') {
        return `${account.identifier} needs attention before this can be checked`;
      }
      if (account.status === 'backfilling') {
        return `mail from ${account.identifier} has not finished its first sync`;
      }
      const at = account.fullPassAt ? Date.parse(account.fullPassAt) : NaN;
      if (Number.isNaN(at)) {
        return `mail from ${account.identifier} has never finished syncing`;
      }
      if (at < now - FRESH_WINDOW_MIN * MINUTE) {
        return `mail from ${account.identifier} has not finished syncing since ${localTime(at)}`;
      }
      if (at < d.since()) {
        return `mail from ${account.identifier} has not been checked since this device woke up`;
      }
    }
    return null;
  };
}

/** The oldest `fullPassAt` among the given accounts (epoch ms), or undefined
 *  when one is missing or unreadable. Used after `createFreshness` said they
 *  are caught up. */
export function createPassAt(d: {
  accounts(): Promise<Account[]>;
}): (accountIds: string[]) => Promise<number | undefined> {
  return async (accountIds) => {
    const all = await d.accounts();
    let oldest: number | undefined;
    for (const id of accountIds) {
      const at = Date.parse(all.find((a) => a.id === id)?.fullPassAt ?? '');
      if (Number.isNaN(at)) return undefined;
      oldest = oldest === undefined ? at : Math.min(oldest, at);
    }
    return oldest;
  };
}
