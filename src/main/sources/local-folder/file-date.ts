import type fs from 'node:fs';

/** How far ahead of now a file's own date may be before it is not believed:
 *  a day covers clock skew and time zones between machines. */
export const FUTURE_SLACK_MS = 24 * 60 * 60 * 1000;

/**
 * When a file came to be, as an ISO string: its birth time where the
 * filesystem keeps one, else its mtime.
 *
 * A camera or phone with a wrong clock stamps both years ahead, and copying
 * the file keeps them, so such a file would sort first in every "newest"
 * listing. A date more than a day ahead of `now` falls back to ctime, which
 * no copy tool sets: it is when the file landed on this disk. If even that
 * is ahead (this machine's clock was wrong too), the date is `now`.
 */
export function fileCreatedIso(
  stats: Pick<fs.Stats, 'birthtime' | 'mtime' | 'ctime'>,
  now: number = Date.now(),
): string {
  const own =
    stats.birthtime && stats.birthtime.getTime() > 0
      ? stats.birthtime
      : stats.mtime;
  const limit = now + FUTURE_SLACK_MS;
  if (own.getTime() <= limit) return own.toISOString();
  if (stats.ctime && stats.ctime.getTime() <= limit)
    return stats.ctime.toISOString();
  return new Date(now).toISOString();
}
