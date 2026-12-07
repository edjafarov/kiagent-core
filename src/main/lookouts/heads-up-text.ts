import type { HeadsUpInput } from '../attention/heads-up';
import type { LookoutFiring } from './types';

export const TITLE_MAX = 80;
export const DETAIL_MAX = 160;
export const FROM_MAX = 60;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

/** One line, at most `max` code points: every run of whitespace or control
 *  characters becomes one space BEFORE the cut. */
export function oneLine(text: string, max: number): string {
  const flat = text
    // eslint-disable-next-line no-control-regex
    .replace(/[\s\u0000-\u001f\u007f-\u009f]+/gu, ' ')
    .trim();
  return Array.from(flat).slice(0, max).join('').trim();
}

export function fromLine(lookoutName: string): string {
  return oneLine(`Lookout: ${lookoutName}`, FROM_MAX);
}

/** The heads-up that tells a firing. Its id is the firing's, so telling the
 *  same firing twice adds nothing the second time. */
export function firingHeadsUp(
  lookoutName: string,
  firing: LookoutFiring,
  now: number,
): HeadsUpInput {
  const detail = oneLine(firing.items[0]?.detail ?? '', DETAIL_MAX);
  return {
    id: `core.lookouts:${firing.id}`,
    producer: 'core.lookouts',
    title: oneLine(firing.title, TITLE_MAX) || oneLine(lookoutName, TITLE_MAX),
    detail: detail === '' ? null : detail,
    from: fromLine(lookoutName),
    notify: firing.told === 'push',
    expiresAt: now + SEVEN_DAYS_MS,
    action: {
      id: 'open',
      label: 'Open',
      target: {
        view: 'lookouts',
        params: { lookoutId: firing.lookoutId, firingId: firing.id },
      },
    },
  };
}

/** The id prefix of every broken heads-up of one lookout. */
export const brokenPrefix = (lookoutId: string): string =>
  `core.lookouts:broken:${lookoutId}`;

/** The one heads-up for a lookout that stopped working. Each time it breaks
 *  is its own episode with its own id (`...:<lookoutId>:<pass time>`): the
 *  attention ledger never shows an id again once it has been resolved, so a
 *  lookout that is resumed and breaks again must not reuse the old one. */
export function brokenHeadsUp(
  lookoutId: string,
  lookoutName: string,
  message: string,
  now: number,
): HeadsUpInput {
  const open = 'Lookout "';
  const close = '" stopped working';
  const room = TITLE_MAX - open.length - close.length;
  const detail = oneLine(message, DETAIL_MAX);
  return {
    id: `${brokenPrefix(lookoutId)}:${now}`,
    producer: 'core.lookouts',
    title: `${open}${oneLine(lookoutName, room)}${close}`,
    detail: detail === '' ? null : detail,
    from: fromLine(lookoutName),
    notify: true,
    expiresAt: now + SEVEN_DAYS_MS,
    action: {
      id: 'open',
      label: 'Open',
      target: { view: 'lookouts', params: { lookoutId } },
    },
  };
}
