import type { AttentionActionWire, AttentionItemWire } from '@shared/attention';
import {
  ATTENTION_NOTIFY,
  type AttentionNotifyPayload,
} from '@shared/contracts';

import type { AttentionActionPolicy } from './action-policy';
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
  add(input: HeadsUpInput): Promise<{ added: boolean }>;
}

/** An attention item that tells this device and bundled extensions once, the
 *  first time its id is seen. */
export function createHeadsUp(d: {
  attention: Pick<AttentionService, 'add'>;
  policy: AttentionActionPolicy;
  showDesktop(n: { title: string; body: string }): void;
  emit(event: 'attention.notify', payload: AttentionNotifyPayload): void;
  now(): number;
}): HeadsUp {
  return {
    async add(input) {
      const at = d.now();
      const action =
        input.action && d.policy.views.includes(input.action.target.view)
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
        d.showDesktop({
          title: input.from,
          body: input.detail ? `${input.title} — ${input.detail}` : input.title,
        });
        d.emit(ATTENTION_NOTIFY, {
          id: input.id,
          title: input.title,
          detail: input.detail,
          from: input.from,
        });
      }
      return { added: result.added };
    },
  };
}
