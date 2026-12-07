/**
 * The built-in MCP tool set — a straight port of kiagent-ref's
 * src/main/mcp/register.ts tool dictionary (minus `query_sql`/`get_schema`;
 * see server.ts), rebuilt against `Query` instead of raw SQL. Every tool here
 * is `tier: 'standard'`. Read tools are bounded by `Query`. `send_draft`
 * requires the user's consent in chat and is subject to a per-account hourly
 * rate limit. `discard_draft` retains Outbox history and attempts to remove
 * the provider's mirrored draft (see outbound/service.ts).
 */
import type { McpTool, Query } from '@shared/contracts';
import type { CalendarToolApi } from '@main/calendar-out/service';
import type { OutboundToolApi } from '@main/outbound/service';

import type { CoreOps } from '../../ops';

import type { LocalPathOf } from './local-path';
import {
  makeRefreshTool,
  refreshDescription,
  refreshInputSchema,
  type McpSyncApi,
} from './refresh';
import { countDescription, countInputSchema, makeCountTool } from './count';
import {
  discardDraftDescription,
  discardDraftInputSchema,
  makeDiscardDraftTool,
} from './discard-draft';
import {
  digitalMemoryInfoDescription,
  digitalMemoryInfoInputSchema,
  makeDigitalMemoryInfoTool,
} from './digital-memory-info';
import {
  draftMessageDescription,
  draftMessageInputSchema,
  makeDraftMessageTool,
} from './draft-message';
import {
  draftReplyDescription,
  draftReplyInputSchema,
  makeDraftReplyTool,
} from './draft-reply';
import {
  draftEventDescription,
  draftEventInputSchema,
  makeDraftEventTool,
} from './draft-event';
import {
  findFreeTimeDescription,
  findFreeTimeInputSchema,
  makeFindFreeTimeTool,
} from './find-free-time';
import { getDescription, getInputSchema, makeGetTool } from './get';
import {
  listCalendarsDescription,
  listCalendarsInputSchema,
  makeListCalendarsTool,
} from './list-calendars';
import {
  getRelatedDescription,
  getRelatedInputSchema,
  makeGetRelatedTool,
} from './get-related';
import {
  listOutboxDescription,
  listOutboxInputSchema,
  makeListOutboxTool,
} from './list-outbox';
import { makeSearchTool, searchDescription, searchInputSchema } from './search';
import {
  makeSendDraftTool,
  sendDraftDescription,
  sendDraftInputSchema,
} from './send-draft';
import {
  makeReviseDraftTool,
  reviseDraftDescription,
  reviseDraftInputSchema,
} from './revise-draft';
import {
  makeNotifyMeTool,
  notifyMeDescription,
  notifyMeInputSchema,
} from './notify-me';
import { makeLookoutTools } from './lookouts';
import {
  makeScheduleDraftsTool,
  scheduleDraftsDescription,
  scheduleDraftsInputSchema,
} from './schedule-drafts';

/** When no outbound service exists on this transport (a stdio sibling with
 *  no proxy), the tools still register — the tool LIST must not drift
 *  between transports — but every call explains the situation. */
const unavailableOutbound: OutboundToolApi = {
  draftReply: unavailable,
  draftMessage: unavailable,
  listOutbox: unavailable,
  sendDraft: unavailable,
  reviseDraft: unavailable,
  discardDraft: unavailable,
  scheduleDrafts: unavailable,
};
const unavailableCalendar: CalendarToolApi = {
  listCalendars: unavailable,
  findFreeTime: unavailable,
  draftEvent: unavailable,
};
/** No sync backend on this transport (a stdio sibling): the tool lists, and
 *  a call says why it cannot run. */
const unavailableSync: McpSyncApi = {
  accounts: unavailableRefresh,
  runsHere: () => false,
  syncedOn: () => 'another device',
  hasJob: () => false,
  trigger: unavailableRefresh,
  isRunning: () => false,
};
async function unavailableRefresh(): Promise<never> {
  throw new Error(
    'Refresh is unavailable on this transport right now — the KIAgent app ' +
      'must be running; its HTTP MCP server handles refresh.',
  );
}
async function unavailable(): Promise<never> {
  throw new Error(
    'Outbound drafting is unavailable on this transport right now — the ' +
      'KIAgent app must be running; its HTTP MCP server handles drafts.',
  );
}

export interface BuiltinToolsOptions {
  query: Query;
  outbound?: OutboundToolApi;
  calendar?: CalendarToolApi;
  localPathOf?: LocalPathOf;
  sync?: McpSyncApi;
  /** Overviews of other tools, read at CALL time (see collectOverviews). */
  overviews?: () => Promise<Record<string, unknown>>;
  /** Core operations of the app; without them `notify_me` is not offered
   *  (a stdio sibling process has none until it is given a proxy). */
  coreOps?: Pick<CoreOps, 'run'>;
}

export function buildBuiltinTools({
  query,
  outbound,
  calendar,
  localPathOf,
  sync,
  overviews,
  coreOps,
}: BuiltinToolsOptions): McpTool[] {
  const out = outbound ?? unavailableOutbound;
  const cal = calendar ?? unavailableCalendar;
  const digitalMemoryInfo = makeDigitalMemoryInfoTool(query, overviews);
  return [
    {
      name: 'search',
      description: searchDescription,
      inputSchema: searchInputSchema,
      tier: 'standard',
      call: makeSearchTool(query, localPathOf),
    },
    {
      name: 'get',
      description: getDescription,
      inputSchema: getInputSchema,
      tier: 'standard',
      call: makeGetTool(query, localPathOf),
    },
    {
      name: 'count',
      description: countDescription,
      inputSchema: countInputSchema,
      tier: 'standard',
      call: makeCountTool(query),
    },
    {
      name: 'get_related',
      description: getRelatedDescription,
      inputSchema: getRelatedInputSchema,
      tier: 'standard',
      call: makeGetRelatedTool(query, localPathOf),
    },
    {
      name: 'digital_memory_info',
      description: digitalMemoryInfoDescription,
      inputSchema: digitalMemoryInfoInputSchema,
      tier: 'standard',
      call: async () => digitalMemoryInfo(),
    },
    {
      name: 'refresh',
      description: refreshDescription,
      inputSchema: refreshInputSchema,
      tier: 'standard',
      foreground: false,
      call: makeRefreshTool(sync ?? unavailableSync),
    },
    {
      name: 'draft_reply',
      description: draftReplyDescription,
      inputSchema: draftReplyInputSchema,
      tier: 'standard',
      call: makeDraftReplyTool(out),
    },
    {
      name: 'draft_message',
      description: draftMessageDescription,
      inputSchema: draftMessageInputSchema,
      tier: 'standard',
      call: makeDraftMessageTool(out),
    },
    {
      name: 'revise_draft',
      description: reviseDraftDescription,
      inputSchema: reviseDraftInputSchema,
      tier: 'standard',
      call: makeReviseDraftTool(out),
    },
    {
      name: 'discard_draft',
      description: discardDraftDescription,
      inputSchema: discardDraftInputSchema,
      tier: 'standard',
      call: makeDiscardDraftTool(out),
    },
    {
      name: 'list_outbox',
      description: listOutboxDescription,
      inputSchema: listOutboxInputSchema,
      tier: 'standard',
      call: makeListOutboxTool(out),
    },
    {
      name: 'send_draft',
      description: sendDraftDescription,
      inputSchema: sendDraftInputSchema,
      tier: 'standard',
      call: makeSendDraftTool(out),
    },
    {
      name: 'schedule_drafts',
      description: scheduleDraftsDescription,
      inputSchema: scheduleDraftsInputSchema,
      tier: 'standard',
      call: makeScheduleDraftsTool(out),
    },
    {
      name: 'list_calendars',
      description: listCalendarsDescription,
      inputSchema: listCalendarsInputSchema,
      tier: 'standard',
      call: makeListCalendarsTool(cal),
    },
    {
      name: 'find_free_time',
      description: findFreeTimeDescription,
      inputSchema: findFreeTimeInputSchema,
      tier: 'standard',
      call: makeFindFreeTimeTool(cal),
    },
    {
      name: 'draft_event',
      description: draftEventDescription,
      inputSchema: draftEventInputSchema,
      tier: 'standard',
      call: makeDraftEventTool(cal),
    },
    ...(coreOps
      ? [
          {
            name: 'notify_me',
            description: notifyMeDescription,
            inputSchema: notifyMeInputSchema,
            tier: 'standard' as const,
            call: makeNotifyMeTool({ coreOps }),
          },
          ...makeLookoutTools({ coreOps }),
        ]
      : []),
  ];
}

export type { SearchArgs, SearchHit } from './search';
export type { McpDocument } from './get';
export type { CountGroupBy } from './count';
export type { GetRelatedRelation, GetRelatedSummary } from './get-related';
export type { McpSyncApi } from './refresh';
export type { DigitalMemoryAccount } from './digital-memory-info';
