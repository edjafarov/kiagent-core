import type { OutboundToolApi } from '@main/outbound/service';

export const discardDraftDescription = `Discard a pending outbound draft when the user asks to cancel it. Pass a draft_id from draft_reply, draft_message or list_outbox. Returns the current status and whether this call discarded the draft.`;

export const discardDraftInputSchema = {
  type: 'object',
  properties: {
    draft_id: {
      type: 'string',
      minLength: 1,
      description: 'The ID of the outbound draft to discard',
    },
  },
  required: ['draft_id'],
} as const;

export function makeDiscardDraftTool(outbound: OutboundToolApi) {
  return async function discardDraft({ draft_id }: Record<string, unknown>) {
    if (typeof draft_id !== 'string' || !draft_id.trim())
      throw new Error('discard_draft: draft_id is required');
    return outbound.discardDraft({ draftId: draft_id });
  };
}
