/** A read-only copy drafts nothing: the outbox is the leader's (spec 7.6). The
 *  assistant gets a sentence it can act on instead of a raw SyncReadOnly. */
import type { OutboundToolApi } from './service';

const WRITES = [
  'draftReply',
  'draftMessage',
  'reviseDraft',
  'discardDraft',
] as const;

export function guardDraftTools<T extends OutboundToolApi>(
  api: T,
  sync: { readOnly(): boolean; masterName(): string | null },
): T {
  const sentence = (name: (typeof WRITES)[number]): Error => {
    const where = sync.masterName() ?? 'the device that leads';
    if (name === 'discardDraft')
      return new Error(
        `Discard this draft on ${where}: this device holds a read-only copy.`,
      );
    return new Error(
      `Draft this on ${where}: this device holds a read-only copy, so drafts are made on the device that leads.`,
    );
  };
  const guarded = Object.create(api) as T;
  for (const name of WRITES) {
    (guarded as Record<string, unknown>)[name] = async (a: never) => {
      if (sync.readOnly()) throw sentence(name);
      try {
        return await (api[name] as (a: never) => Promise<unknown>)(a);
      } catch (err) {
        if (err instanceof Error && err.name === 'SyncReadOnly')
          throw sentence(name);
        throw err;
      }
    };
  }
  return guarded;
}
