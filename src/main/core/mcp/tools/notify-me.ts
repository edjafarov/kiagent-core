/**
 * `notify_me` — an AI app tells the person one short thing ("the build
 * finished") on their phone and computer. The tool only forwards the call;
 * the `headsup.add` operation does the checking, the limits, the mute and the
 * heads-up itself, on the leading device.
 */
import { mutedClientNames } from '@shared/user-pref-keys';
import { safeText } from '../../../attention/validate';
import type { CorePrefs } from '../../prefs';
import type { CoreOps } from '../../ops';
import type { HeadsUp } from '../../../attention/heads-up';
import type { HeadsUpLimits } from '../../../attention/heads-up-limits';
import { currentClient, currentTransport } from '../transport-context';

export const notifyMeDescription =
  'Send the person one short heads-up on their phone and computer. Use it when a long job you were asked to do has ended, or when something they asked to be told about has happened. Not for progress updates.';

export const notifyMeInputSchema = {
  type: 'object',
  properties: {
    title: {
      type: 'string',
      maxLength: 80,
      description: 'What happened, in one short line (at most 80 characters).',
    },
    body: {
      type: 'string',
      maxLength: 160,
      description: 'Optional detail, one line (at most 160 characters).',
    },
  },
  required: ['title'],
} as const;

export function makeNotifyMeTool(deps: {
  coreOps: Pick<CoreOps, 'run'>;
}): (args: Record<string, unknown>) => Promise<unknown> {
  return (args) =>
    deps.coreOps.run('headsup.add', args, {
      client: currentClient(),
      transport: currentTransport(),
    });
}

const WEEK_MS = 7 * 24 * 60 * 60_000;
const FROM_MAX = 60;
/** Answers already given or being worked out, so a delivery repeated with the
 *  same opId (even at the same moment) is answered by the first one and
 *  counts against the limits once. */
const REMEMBERED_OPS = 200;

const characters = (s: string): number => Array.from(s).length;
/** Control characters of the C1 range, which the attention check lets by. */
const hasC1 = (s: string): boolean => /[\u0080-\u009f]/.test(s);
const plain = (s: string, max: number): boolean =>
  safeText(s, max) && !hasC1(s);

type Answer = { delivered: 'notified' | 'shown' };

export function registerHeadsUpOp(d: {
  coreOps: Pick<CoreOps, 'handle'>;
  headsUp: HeadsUp;
  limits: HeadsUpLimits;
  prefs: Pick<CorePrefs, 'getCore'>;
  now(): number;
}): void {
  const answers = new Map<string, Promise<Answer>>();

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
    if (!plain(title, 80))
      throw new Error('The title must be one line of plain text.');
    if (title.trim() === '') throw new Error('The title must not be blank.');
    if (body !== undefined && (typeof body !== 'string' || !plain(body, 160)))
      throw new Error('The body must be one line of at most 160 characters.');

    const taken = d.limits.take(ctx.client);
    if (!taken.ok)
      throw new Error(
        `Too many heads-ups from this app. Try again in ${taken.retryAfterS} seconds.`,
      );

    const muted =
      ctx.client !== null &&
      mutedClientNames(d.prefs.getCore('core.headsup')).includes(ctx.client);
    const from =
      ctx.client === null || ctx.client === ''
        ? 'An AI app'
        : Array.from(ctx.client).slice(0, FROM_MAX).join('');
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

  d.coreOps.handle('headsup.add', (args, ctx) => {
    const earlier = answers.get(ctx.opId);
    if (earlier) return earlier;
    const mine = work(args, ctx);
    answers.set(ctx.opId, mine);
    mine.catch(() => {
      // A refused or invalid delivery is judged afresh when retried.
      if (answers.get(ctx.opId) === mine) answers.delete(ctx.opId);
    });
    if (answers.size > REMEMBERED_OPS)
      answers.delete(answers.keys().next().value as string);
    return mine;
  });
}
