/**
 * The lookouts core operations. Registered on every device: the ones that
 * change anything (`preview`, `create`, `manage`) and `catalog` run on the
 * leading device, a follower forwards them; `list` and `get` read this
 * device's own copy and are never forwarded, so a follower needs its own
 * handler for them.
 */
import type { CoreOps } from '../core/ops';
import type { ManageAction } from './store';
import type { LookoutsService, PreviewInput } from './service';

const ACTIONS: readonly string[] = ['pause', 'resume', 'stop', 'delete'];

const asObject = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};

export function registerLookoutOps(
  coreOps: Pick<CoreOps, 'handle'>,
  service: LookoutsService,
): void {
  coreOps.handle('lookouts.preview', (args, ctx) =>
    service.preview(args as PreviewInput, ctx),
  );
  coreOps.handle('lookouts.create', async (args, ctx) => {
    const { draftId } = asObject(args);
    if (typeof draftId !== 'string' || draftId === '') {
      throw new Error('lookouts.create needs { draftId }.');
    }
    return service.create(draftId, ctx);
  });
  coreOps.handle('lookouts.manage', async (args, ctx) => {
    const { id, action } = asObject(args);
    if (
      typeof id !== 'string' ||
      id === '' ||
      typeof action !== 'string' ||
      !ACTIONS.includes(action)
    ) {
      throw new Error(
        'lookouts.manage needs { id, action }, with action pause, resume, stop or delete.',
      );
    }
    return service.manage(id, action as ManageAction, ctx);
  });
  coreOps.handle('lookouts.catalog', async () => service.catalog());
  coreOps.handle('lookouts.list', async (_args, ctx) => service.list(ctx), {
    where: 'here',
  });
  coreOps.handle(
    'lookouts.get',
    async (args, ctx) => {
      const { id } = asObject(args);
      if (typeof id !== 'string' || id === '') {
        throw new Error('lookouts.get needs { id }.');
      }
      return service.get(id, ctx);
    },
    { where: 'here' },
  );
}
