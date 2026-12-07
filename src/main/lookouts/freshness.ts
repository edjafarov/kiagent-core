import type { Account } from '../../shared/contracts';

const MIN_WINDOW_MIN = 30;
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
 *  within twice the lookout's cadence (at least 30 minutes): the window is
 *  doubled so a pass in flight does not flip a lookout to "could not check"
 *  between two cadence ticks. A source that never ends its pull never records
 *  a completed pass, so it is reported as never finished. */
export function createFreshness(d: {
  accounts(): Promise<Account[]>;
}): (
  accountIds: string[],
  everyMin: number,
  now: number,
) => Promise<string | null> {
  return async (accountIds, everyMin, now) => {
    const all = await d.accounts();
    const windowMs = 2 * Math.max(everyMin, MIN_WINDOW_MIN) * MINUTE;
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
      if (at < now - windowMs) {
        return `mail from ${account.identifier} has not finished syncing since ${localTime(at)}`;
      }
    }
    return null;
  };
}
