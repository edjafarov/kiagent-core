import type { AttentionActionWire, AttentionItemWire } from '@shared/attention';
import {
  ATTENTION_NOTIFY,
  type AttentionNotifyPayload,
} from '@shared/contracts';

import type { AttentionService } from './service';

export interface HeadsUpInput {
  id: string;
  producer: 'core.heads-up' | 'core.lookouts';
  title: string;
  detail: string | null;
  from: string;
  notify: boolean;
  expiresAt: number | null;
  action?: AttentionActionWire;
}

export interface HeadsUp {
  /** `rejected` says why the attention service refused the item. */
  add(input: HeadsUpInput): Promise<{ added: boolean; rejected?: string }>;
  /** Takes back an item this producer added (when the service can). */
  resolve?(producer: HeadsUpInput['producer'], id: string): Promise<void>;
}

/** An attention item that tells this device and bundled extensions once, the
 *  first time its id is seen. */
export function createHeadsUp(d: {
  /** The service's own policy decides which actions survive. */
  attention: Pick<AttentionService, 'add' | 'policy'> &
    Partial<Pick<AttentionService, 'resolve'>>;
  showDesktop(n: { title: string; body: string }): void;
  emit(event: 'attention.notify', payload: AttentionNotifyPayload): void;
  now(): number;
  log?: (message: string) => void;
}): HeadsUp {
  return {
    async resolve(producer, id) {
      await d.attention.resolve?.(producer, id);
    },
    async add(input) {
      const at = d.now();
      const action =
        input.action &&
        d.attention.policy.views.includes(input.action.target.view)
          ? [input.action]
          : [];
      const item: AttentionItemWire = {
        id: input.id,
        producer: input.producer,
        kind: 'happening',
        title: input.title,
        detail: input.detail,
        priority: 2,
        dueAt: null,
        expiresAt: input.expiresAt,
        createdAt: at,
        updatedAt: at,
        revision: 1,
        state: 'open',
        resolvedBy: null,
        actions: action,
        from: input.from,
      };
      const result = await d.attention.add(input.producer, item);
      if (result.added && input.notify) {
        // The item is stored: neither side effect may undo that or hide the
        // other one.
        const attempt = (what: string, run: () => void) => {
          try {
            run();
          } catch (error) {
            d.log?.(
              `heads-up ${what} failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        };
        attempt('desktop notification', () =>
          d.showDesktop({
            title: input.from,
            body: input.detail
              ? `${input.title} — ${input.detail}`
              : input.title,
          }),
        );
        attempt('event', () =>
          d.emit(ATTENTION_NOTIFY, {
            id: input.id,
            title: input.title,
            detail: input.detail,
            from: input.from,
          }),
        );
      }
      return result.rejected
        ? { added: false, rejected: result.rejected }
        : { added: result.added };
    },
  };
}
