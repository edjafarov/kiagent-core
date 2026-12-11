/**
 * The lookout tools: an AI app sets up a standing request ("tell me when the
 * landlord answers") that the app checks on a schedule and tells the person
 * about once. Every tool only calls `coreOps.run` with the lookouts operations
 * (lookouts/ops.ts), so each works the same on the leading device, on a
 * follower and over stdio. The service checks the payloads; the tools check
 * the outer shape and turn a refusal into a sentence.
 */
import { LOOKOUT_LIMITS } from '@shared/lookouts';
import type { McpTool } from '@shared/contracts';

import type { CoreOpName, CoreOps } from '../../ops';
import { addDays, localDayStart } from '../../../calendar-out/local-time';
import { currentClient, currentTransport } from '../transport-context';

type Run = Pick<CoreOps, 'run'>;

const ID_MAX = 100;
const MESSAGE_MAX = 300;
const ACTIONS = ['pause', 'resume', 'stop', 'delete'] as const;

export const lookoutCatalogDescription =
  'List what a lookout can watch: the blocks and ready-made recipes, the limits, and how to set one up. A lookout is a standing request the app checks on a schedule and tells the person about once. Call this before preview_lookout.';

export const lookoutCatalogInputSchema = {
  type: 'object',
  properties: {},
} as const;

export const lookoutHow =
  'Call preview_lookout first, with the request and either a recipe and its parameters or a definition; it checks them and shows a sample, and saves nothing yet. ' +
  "Give a display (a summary of the request in the person's terms and the assumptions you made) and, if the person wants one, ends_on. " +
  'Compare the steps it returns with what the person asked, and put right any difference and any problem it lists. ' +
  'To change a lookout that exists, pass its lookout_id to preview_lookout: the change becomes a new version of the same lookout. ' +
  'Show the person the description, the steps and the sample. Only when they agree, call create_lookout with the draft_id from the preview.';

export const previewLookoutDescription =
  'Check a lookout and show what it would watch, without creating it. Use a recipe from lookout_catalog, or a definition built from its blocks. ' +
  "Give display: a summary of the request in the person's terms, and an assumption for each place where the request left something open (when two readings differ a lot, ask the person first). " +
  'The result has steps, written by the app from what will really run: compare them with what the person asked, and put right any difference, before you call create_lookout. ' +
  'To change a lookout that exists, pass its lookout_id: create_lookout then adds a new version of the same lookout. ' +
  'Always call this before create_lookout, and show the person the summary, the steps and the sample.';

export const previewLookoutInputSchema = {
  type: 'object',
  properties: {
    request: {
      type: 'string',
      maxLength: 500,
      description: "The person's request in their own words.",
    },
    name: {
      type: 'string',
      maxLength: 80,
      description: 'Optional short name.',
    },
    recipe: {
      type: 'string',
      description: 'A recipe id from lookout_catalog.',
    },
    params: {
      type: 'object',
      description: "The recipe's parameters.",
    },
    definition: {
      type: 'object',
      description: 'A definition built from blocks, instead of a recipe.',
    },
    display: {
      type: 'object',
      description:
        'Plain words for the person: summary (the request in their terms, at most 400 characters) and assumptions (up to 6 short sentences, each something you decided where the request left it open).',
      properties: {
        summary: { type: 'string', maxLength: 400 },
        assumptions: {
          type: 'array',
          maxItems: 6,
          items: { type: 'string', maxLength: 300 },
        },
      },
      required: ['summary'],
    },
    lookout_id: {
      type: 'string',
      maxLength: ID_MAX,
      description:
        'To change a lookout that exists, its id. The result is a draft that adds a new version of that same lookout when you call create_lookout; items it already found are kept and not told again. It must check the same source (and use the same recipe, if any).',
    },
    ends_on: {
      type: ['string', 'null'],
      description:
        'Optional date (YYYY-MM-DD) the lookout ends on, at the end of that day. Within a year from today. On a change, left out keeps the end date; null clears it.',
    },
  },
  required: ['request'],
} as const;

export const createLookoutDescription =
  'Create the lookout the person agreed to, from the draft_id that preview_lookout gave. A draft made with lookout_id applies the change as a new version of that lookout instead of creating another. A draft lasts 24 hours. Call preview_lookout first.';

export const createLookoutInputSchema = {
  type: 'object',
  properties: {
    draft_id: {
      type: 'string',
      maxLength: ID_MAX,
      description: 'The draft_id from preview_lookout.',
    },
  },
  required: ['draft_id'],
} as const;

export const listLookoutsDescription =
  "List the person's lookouts, or with an id show one: its request, description, steps, the items it found, recent firings and last check. That id is what preview_lookout takes as lookout_id to change it.";

export const listLookoutsInputSchema = {
  type: 'object',
  properties: {
    id: {
      type: 'string',
      maxLength: ID_MAX,
      description: 'Optional: show this one lookout.',
    },
  },
} as const;

export const manageLookoutDescription =
  'Pause, resume, stop or delete one lookout, when the person asks.';

export const manageLookoutInputSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: ID_MAX },
    action: { type: 'string', enum: [...ACTIONS] },
  },
  required: ['id', 'action'],
} as const;

/** A date as "YYYY-MM-DD" to the last moment of that day, local time. */
function endOfDay(date: unknown): number {
  const ok =
    typeof date === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    addDays(date, 0) === date;
  if (!ok) throw new Error('ends_on must be a date like 2026-12-31.');
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return localDayStart(addDays(date as string, 1), tz) - 1;
}

function idOf(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > ID_MAX)
    throw new Error(`${what} must be the id you were given.`);
  return value;
}

/** A refusal as a sentence: the message, never a stack or an error name. */
async function asSentence<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    const message =
      e instanceof Error
        ? Array.from(e.message.replace(/\s+/g, ' ').trim())
            .slice(0, MESSAGE_MAX)
            .join('')
            .trim()
        : '';
    throw new Error(message === '' ? 'That did not work. Try again.' : message);
  }
}

const caller = () => ({
  client: currentClient(),
  transport: currentTransport(),
});

export function makeLookoutTools(deps: { coreOps: Run }): McpTool[] {
  const run = (op: CoreOpName, args: unknown) =>
    asSentence(() => deps.coreOps.run(op, args, caller()));

  return [
    {
      name: 'lookout_catalog',
      description: lookoutCatalogDescription,
      inputSchema: lookoutCatalogInputSchema,
      tier: 'standard',
      overview: true,
      call: async () => {
        const c = (await run('lookouts.catalog', {})) as Record<
          string,
          unknown
        >;
        return {
          blocks: c.blocks,
          recipes: c.recipes,
          limits: { maxLive: LOOKOUT_LIMITS.maxLive },
          how: lookoutHow,
        };
      },
    },
    {
      name: 'preview_lookout',
      description: previewLookoutDescription,
      inputSchema: previewLookoutInputSchema,
      tier: 'standard',
      call: async (args) => {
        if (typeof args.request !== 'string' || args.request.trim() === '')
          throw new Error('Say what the lookout is for in the request.');
        const { ends_on: endsOn, lookout_id: lookoutId, ...rest0 } = args;
        const sent = {
          ...rest0,
          ...(endsOn === undefined
            ? {}
            : { endAt: endsOn === null ? null : endOfDay(endsOn) }),
          ...(lookoutId === undefined
            ? {}
            : { lookoutId: idOf(lookoutId, 'The lookout_id') }),
        };
        const r = (await run('lookouts.preview', sent)) as {
          draftId?: string;
        } & Record<string, unknown>;
        const { draftId, ...rest } = r;
        return draftId === undefined ? rest : { ...rest, draft_id: draftId };
      },
    },
    {
      name: 'create_lookout',
      description: createLookoutDescription,
      inputSchema: createLookoutInputSchema,
      tier: 'standard',
      call: async (args) =>
        run('lookouts.create', {
          draftId: idOf(args.draft_id, 'The draft_id'),
        }),
    },
    {
      name: 'list_lookouts',
      description: listLookoutsDescription,
      inputSchema: listLookoutsInputSchema,
      tier: 'standard',
      call: async (args) => {
        if (args.id === undefined) {
          return { lookouts: await run('lookouts.list', {}) };
        }
        const detail = (await run('lookouts.get', {
          id: idOf(args.id, 'The id'),
        })) as {
          version: { description: string } | null;
          check: Record<string, unknown>;
        } | null;
        if (detail === null) throw new Error('There is no such lookout.');
        const { onDevice } = detail.check as { onDevice?: string };
        // The check log is for the app's page; an AI client gets the last check.
        const { recent: _recent, ...check } = detail.check;
        return {
          ...detail,
          check,
          description: detail.version?.description ?? null,
          ...(typeof onDevice === 'string'
            ? { checked: `Checked on ${onDevice}.` }
            : {}),
        };
      },
    },
    {
      name: 'manage_lookout',
      description: manageLookoutDescription,
      inputSchema: manageLookoutInputSchema,
      tier: 'standard',
      call: async (args) => {
        const id = idOf(args.id, 'The id');
        if (
          typeof args.action !== 'string' ||
          !(ACTIONS as readonly string[]).includes(args.action)
        )
          throw new Error('The action must be pause, resume, stop or delete.');
        return run('lookouts.manage', { id, action: args.action });
      },
    },
  ];
}
