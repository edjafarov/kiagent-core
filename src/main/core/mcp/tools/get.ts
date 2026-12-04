/**
 * `get` — fetches documents by id, projecting the internal `Document` into
 * the snake_case wire shape (`McpDocument`) MCP clients see. `id`/`ids`
 * batch semantics: an array in, an order-preserving array out with `null`
 * per miss.
 */
import type {
  Document,
  DocumentId,
  Query,
  TextStatus,
  TextStatusInfo,
} from '@shared/contracts';

import { textNote } from '../../text-status';
import { sourceUrlOf, type LocalPathOf } from './local-path';
import {
  ensureJsonResultFits,
  resolveMaxChars,
  truncateText,
} from './result-budget';

/** Children inlined per document. Enough for a chat day's media or a normal
 *  thread; a 200-message thread is paged through `get_related` instead. */
export const GET_CHILDREN_LIMIT = 20;
const CHILD_SNIPPET_CHARS = 280;
const MAX_BATCH_IDS = 25;
const DEFAULT_MAX_CHARS = 32_000;
const MAX_MAX_CHARS = 128_000;
const GET_RESULT_ADVICE =
  'Split the ids into smaller batches or lower max_chars. If a single document still exceeds the limit, use get_schema and query_sql to select only the needed columns or a slice of markdown with substr().';

export const getDescription = `Fetch a document by id; returns the markdown body, \`source_url\`, and metadata. Use after \`search\` when snippets aren't enough.
\`source_url\` is a deep link back to the original (a \`file://\` absolute path for local files, the app's web link for cloud sources; null when the source has none). Every document has a url — when presenting documents to the user, link each one, not just the first; if url is empty or non-http, cite by title and date.
\`children\` lists the document's child records (an email thread's messages, attachments, a chat's voice-note transcripts and photos) — id, type, title, created_at and a short text snippet, at most ${GET_CHILDREN_LIMIT}; \`children_total\` is the full count. A snippet is only the start of the text: \`get\` the child id for its markdown body, and \`get_related(children)\` pages past the first ${GET_CHILDREN_LIMIT}.
Batch mode: pass up to ${MAX_BATCH_IDS} document ids in \`ids\`. Returns an array in the same order, with \`null\` for ids that don't exist.
\`max_chars\` limits the markdown body per document in Unicode code points (default ${DEFAULT_MAX_CHARS}, max ${MAX_MAX_CHARS}). A shortened body includes \`truncated: true\`.
A file or attachment carries \`text_status\`: \`ready\` (its text is all here), \`partial\` (only part of it could be read), \`waiting\` (Kia has not read it yet — try again later) or \`none\` (Kia found no readable text in it, so an empty body does not mean an empty file). \`text_note\` is a sentence to pass on to the user; \`descriptions: "pending"\` means its pictures or scanned pages have still to be described. The serialized result has a 1 MiB limit.`;

export const getInputSchema = {
  type: 'object',
  properties: {
    id: {
      type: 'string',
      description: 'single document id. Mutually exclusive with `ids`.',
    },
    ids: {
      type: 'array',
      items: { type: 'string' },
      maxItems: MAX_BATCH_IDS,
      description: `batch: up to ${MAX_BATCH_IDS} document ids. Mutually exclusive with \`id\`.`,
    },
    max_chars: {
      type: 'integer',
      minimum: 1,
      maximum: MAX_MAX_CHARS,
      default: DEFAULT_MAX_CHARS,
      description: `Unicode code points of markdown per document (default ${DEFAULT_MAX_CHARS}, max ${MAX_MAX_CHARS}).`,
    },
  },
} as const;

/** A child record inlined on `get`, so a client sees attachments and
 *  transcripts without knowing to call `get_related` (2026-11-20: a chat day
 *  showed only `[voice note 1:08]` and ChatGPT answered "no transcript" while
 *  the transcripts sat in its child documents). */
export interface McpChildSummary {
  id: string;
  type: string;
  title: string | null;
  created_at: string | null;
  snippet: string | null;
}

export interface McpDocument {
  id: string;
  source: string;
  type: string;
  title: string | null;
  markdown: string | null;
  truncated?: true;
  /** Files and attachments only: what state the text is in. */
  text_status?: TextStatus;
  /** A sentence to repeat to the user; absent when the text is ready. */
  text_note?: string;
  /** Pictures or scanned pages have still to be described. */
  descriptions?: 'pending';
  metadata: unknown;
  source_url: string | null;
  content_hash: string | null;
  parent_id: string | null;
  created_at: string | null;
  children: McpChildSummary[];
  children_total: number;
}

function toChildSummary(c: Document): McpChildSummary {
  const text = c.markdown?.trim();
  return {
    id: c.id,
    type: c.type,
    title: c.title,
    created_at: c.createdAt,
    snippet: text ? truncateText(text, CHILD_SNIPPET_CHARS) : null,
  };
}

async function toMcpDoc(
  d: Document,
  sourceOf: Map<string, string>,
  query: Query,
  maxChars: number,
  localPathOf?: LocalPathOf,
  text?: TextStatusInfo,
): Promise<McpDocument> {
  const note = text && textNote(text.status);
  const children = await query.children(d.id);
  const markdown =
    d.markdown === null ? null : truncateText(d.markdown, maxChars);
  return {
    id: d.id,
    source: sourceOf.get(d.accountId) ?? 'unknown',
    type: d.type,
    title: d.title,
    markdown,
    ...(markdown !== d.markdown ? { truncated: true } : {}),
    ...(text ? { text_status: text.status } : {}),
    ...(note ? { text_note: note } : {}),
    ...(text?.descriptions ? { descriptions: text.descriptions } : {}),
    metadata: d.metadata,
    source_url: await sourceUrlOf(d, sourceOf.get(d.accountId), localPathOf),
    content_hash: d.contentHash,
    parent_id: d.parentId,
    created_at: d.createdAt,
    children: children.slice(0, GET_CHILDREN_LIMIT).map(toChildSummary),
    children_total: children.length,
  };
}

/** The text status of the files among `docs`; nothing from a reader that
 *  cannot tell, and never a reason for the tool to fail. */
export async function textStatusOf(
  query: Query,
  docs: Array<Document | null>,
): Promise<Record<string, TextStatusInfo>> {
  const ids = docs
    .filter(
      (d): d is Document =>
        d !== null && (d.type === 'file' || d.type === 'attachment'),
    )
    .map((d) => d.id as string);
  if (ids.length === 0 || !query.textStatus) return {};
  try {
    return await query.textStatus(ids);
  } catch {
    return {};
  }
}

export function makeGetTool(query: Query, localPathOf?: LocalPathOf) {
  return async function get(args: Record<string, unknown>): Promise<unknown> {
    const a = args as { id?: string; ids?: string[] };
    const maxChars = resolveMaxChars(
      args.max_chars,
      DEFAULT_MAX_CHARS,
      MAX_MAX_CHARS,
    );

    if (a.ids !== undefined) {
      if (!Array.isArray(a.ids)) {
        throw new Error('ids must be an array of document ID strings.');
      }
      if (a.ids.length > MAX_BATCH_IDS) {
        throw new Error(
          `get accepts up to ${MAX_BATCH_IDS} ids per call. Split the ids into smaller batches.`,
        );
      }
      if (a.ids.some((id) => typeof id !== 'string')) {
        throw new Error('ids must contain only document ID strings.');
      }
      if (a.id != null) throw new Error('pass either `id` or `ids` — not both');
      const accounts = await query.accounts();
      const sourceOf = new Map(
        accounts.map((acc) => [acc.id as string, acc.source]),
      );
      const docs = await Promise.all(
        a.ids.map((id) => query.document(id as DocumentId)),
      );
      const text = await textStatusOf(query, docs);
      const result = await Promise.all(
        docs.map((d) =>
          d
            ? toMcpDoc(d, sourceOf, query, maxChars, localPathOf, text[d.id])
            : null,
        ),
      );
      return ensureJsonResultFits(result, GET_RESULT_ADVICE);
    }

    if (a.id == null) throw new Error('missing `id` (or `ids` for batch mode)');
    const doc = await query.document(a.id as DocumentId);
    if (!doc) return null;
    const accounts = await query.accounts();
    const sourceOf = new Map(
      accounts.map((acc) => [acc.id as string, acc.source]),
    );
    return ensureJsonResultFits(
      await toMcpDoc(
        doc,
        sourceOf,
        query,
        maxChars,
        localPathOf,
        (await textStatusOf(query, [doc]))[doc.id],
      ),
      GET_RESULT_ADVICE,
    );
  };
}
