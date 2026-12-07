/**
 * `notify_me` — an AI app tells the person one short thing ("the build
 * finished") on their phone and computer. The tool only forwards the call;
 * the `headsup.add` operation (attention/heads-up-op.ts) does the checking, the
 * limits, the mute and the heads-up itself, on the leading device.
 */
import type { CoreOps } from '../../ops';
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
