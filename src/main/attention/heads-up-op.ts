/**
 * The `headsup.add` core operation: checks what an AI app asked to tell the
 * person, applies the per-app limits and the mute, and adds the heads-up.
 * Runs on the leading device; the same operation id is answered once by
 * the core operations layer, so a repeated delivery counts once.
 */
import { clientKey, mutedClientNames } from '@shared/user-pref-keys';
import type { CorePrefs } from '../core/prefs';
import type { CoreOps } from '../core/ops';
import type { HeadsUp } from './heads-up';
import type { HeadsUpLimits } from './heads-up-limits';
import { safeText } from './validate';

const WEEK_MS = 7 * 24 * 60 * 60_000;
const FROM_MAX = 60;
const characters = (s: string): number => Array.from(s).length;

type Answer = { delivered: 'notified' | 'shown' };

export function registerHeadsUpOp(d: {
  coreOps: Pick<CoreOps, 'handle'>;
  headsUp: HeadsUp;
  limits: HeadsUpLimits;
  prefs: Pick<CorePrefs, 'getCore'>;
  now(): number;
}): void {
  const work = async (
    args: unknown,
    ctx: { client: string | null; opId: string },
  ): Promise<Answer> => {
    const a = (args && typeof args === 'object' ? args : {}) as Record<
      string,
      unknown
    >;
    const { title, body } = a;
    if (
      typeof title !== 'string' ||
      characters(title) < 1 ||
      characters(title) > 80
    )
      throw new Error('The title must be 1 to 80 characters.');
    if (!safeText(title, 80))
      throw new Error('The title must be one line of plain text.');
    if (title.trim() === '') throw new Error('The title must not be blank.');
    if (
      body !== undefined &&
      (typeof body !== 'string' || !safeText(body, 160))
    )
      throw new Error('The body must be one line of at most 160 characters.');

    const taken = d.limits.take(ctx.client);
    if (!taken.ok)
      throw new Error(
        `Too many heads-ups from this app. Try again in ${taken.retryAfterS} seconds.`,
      );

    const client = ctx.client === null ? '' : clientKey(ctx.client);
    const muted =
      client !== '' &&
      mutedClientNames(d.prefs.getCore('core.headsup')).includes(client);
    const from =
      client === ''
        ? 'An AI app'
        : Array.from(client).slice(0, FROM_MAX).join('');
    const result = await d.headsUp.add({
      id: `core.heads-up:${ctx.opId}`,
      producer: 'core.heads-up',
      title,
      detail: body === undefined || body === '' ? null : body,
      from,
      notify: !muted,
      expiresAt: d.now() + WEEK_MS,
    });
    if (result.rejected)
      throw new Error(`The heads-up could not be added: ${result.rejected}`);
    return { delivered: muted ? 'shown' : 'notified' };
  };

  d.coreOps.handle('headsup.add', work);
  // Which AI apps asked to notify: the leader's own in-memory record, so a
  // follower's Settings can list them.
  d.coreOps.handle('headsup.clients', async () => ({ seen: d.limits.seen() }));
}
