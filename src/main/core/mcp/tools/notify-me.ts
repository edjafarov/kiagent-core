/**
 * `notify_me` — an AI app tells the person one short thing ("the build
 * finished") on their phone and computer. The tool only forwards the call;
 * the `headsup.add` operation does the checking, the limits, the mute and the
 * heads-up itself, on the leading device.
 */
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
const MAX_MUTED = 50;
/** Answers already given, so a delivery repeated with the same opId is
 *  answered again without counting against the limits a second time. */
const REMEMBERED_OPS = 200;

/** The clients the person muted: `{ muted: string[] }`, anything else is none. */
export function mutedClients(raw: unknown): string[] {
  const muted =
    raw && typeof raw === 'object' ? (raw as { muted?: unknown }).muted : null;
  if (!Array.isArray(muted)) return [];
  return muted
    .filter((m): m is string => typeof m === 'string')
    .slice(0, MAX_MUTED);
}

export function registerHeadsUpOp(d: {
  coreOps: Pick<CoreOps, 'handle'>;
  headsUp: HeadsUp;
  limits: HeadsUpLimits;
  prefs: Pick<CorePrefs, 'getCore'>;
  now(): number;
}): void {
  const answered = new Map<string, { delivered: 'notified' | 'shown' }>();
  d.coreOps.handle('headsup.add', async (args, ctx) => {
    const earlier = answered.get(ctx.opId);
    if (earlier) return earlier;
    const a = (args && typeof args === 'object' ? args : {}) as Record<
      string,
      unknown
    >;
    const { title } = a;
    if (typeof title !== 'string' || title.length < 1 || title.length > 80)
      throw new Error('The title must be 1 to 80 characters.');
    const { body } = a;
    if (
      body !== undefined &&
      (typeof body !== 'string' || body.length > 160 || /[\r\n]/.test(body))
    )
      throw new Error('The body must be one line of at most 160 characters.');
    if (/[\r\n]/.test(title))
      throw new Error('The title must be 1 to 80 characters.');

    const taken = d.limits.take(ctx.client);
    if (!taken.ok)
      throw new Error(
        `Too many heads-ups from this app. Try again in ${taken.retryAfterS} seconds.`,
      );

    const muted =
      ctx.client !== null &&
      mutedClients(d.prefs.getCore('core.headsup')).includes(ctx.client);
    await d.headsUp.add({
      id: `core.heads-up:${ctx.opId}`,
      producer: 'core.heads-up',
      title,
      detail: body === undefined || body === '' ? null : body,
      from: ctx.client ?? 'An AI app',
      notify: !muted,
      expiresAt: d.now() + WEEK_MS,
    });
    const out = {
      delivered: muted ? ('shown' as const) : ('notified' as const),
    };
    answered.set(ctx.opId, out);
    if (answered.size > REMEMBERED_OPS)
      answered.delete(answered.keys().next().value as string);
    return out;
  });
}
