import { clientKey } from '@shared/user-pref-keys';

/** How often one AI app may send a heads-up: 10 in 10 minutes and 60 in a
 *  day, counted per client name (apps that give no name share one count).
 *  Kept in memory on the leading device; a restart starts the count over. */
/** Names tracked at once; past this the one seen longest ago is dropped. */
const MAX_CLIENTS = 200;
const WINDOWS = [
  { ms: 10 * 60_000, max: 10 },
  { ms: 24 * 60 * 60_000, max: 60 },
] as const;

export type HeadsUpTake = { ok: true } | { ok: false; retryAfterS: number };

export interface HeadsUpLimits {
  /** Counts one call, or refuses it (a refused call counts for nothing). */
  take(client: string | null): HeadsUpTake;
  /** Named clients that called, and when they last did (refused calls
   *  included). Unnamed callers are not listed. */
  seen(): { name: string; lastAt: number }[];
}

export function createHeadsUpLimits(d: { now(): number }): HeadsUpLimits {
  const calls = new Map<string | null, number[]>();
  const lastAt = new Map<string, number>();
  const longest = WINDOWS[WINDOWS.length - 1].ms;

  const forgetOldest = (): void => {
    while (lastAt.size > MAX_CLIENTS) {
      let oldest: string | null = null;
      for (const [name, at] of lastAt)
        if (oldest === null || at < (lastAt.get(oldest) as number))
          oldest = name;
      if (oldest === null) return;
      lastAt.delete(oldest);
      calls.delete(oldest);
    }
  };

  return {
    take(rawClient) {
      const client = rawClient === null ? null : clientKey(rawClient) || null;
      const now = d.now();
      if (client !== null) lastAt.set(client, now);
      const all = (calls.get(client) ?? []).filter((t) => now - t < longest);
      let waitMs = 0;
      for (const w of WINDOWS) {
        const inWindow = all.filter((t) => now - t < w.ms);
        if (inWindow.length >= w.max) {
          // The slot that frees first is the (count - max + 1)th oldest.
          const frees = inWindow[inWindow.length - w.max] + w.ms;
          waitMs = Math.max(waitMs, frees - now);
        }
      }
      calls.set(client, all);
      forgetOldest();
      if (waitMs > 0)
        return { ok: false, retryAfterS: Math.ceil(waitMs / 1000) };
      all.push(now);
      return { ok: true };
    },
    seen() {
      return [...lastAt].map(([name, at]) => ({ name, lastAt: at }));
    },
  };
}
