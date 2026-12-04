/**
 * `search` — ported from kiagent-ref's src/main/mcp/tools/search.ts, rebuilt
 * on top of the greenfield `Query.search`. The legacy tool queried the raw
 * `documents` table with hand-rolled bm25/trigram fusion; here ranking, the
 * boolean query syntax, date bounds, and date-ordered recency listings all
 * live INSIDE `Query.search` (store.ts), so this file's job is argument
 * translation (legacy `source` = connector id → our `Account.id`,
 * `from_date`/`to_date` → `fromDate`/`toDate`) and reshaping the result rows
 * back into the legacy `SearchHit` wire shape so existing client configs /
 * prompts keep working.
 */
import type {
  Account,
  AccountId,
  Document,
  Query,
  TextStatus,
} from '@shared/contracts';
import { textStatusOf } from './get';
import { sourceUrlOf, type LocalPathOf } from './local-path';
import { DEFAULT_CONTEXT_LINES } from '../../store/line-window';
import { parseOperators } from './search-operators';
import {
  ensureJsonResultFits,
  resolveMaxChars,
  truncateText,
} from './result-budget';

export interface SearchArgs {
  query?: string;
  source?: string;
  type?: string;
  from_date?: string;
  to_date?: string;
  limit?: number;
  context_lines?: number;
  max_chars?: number;
  queries?: SearchArgs[];
}

export interface SearchHit {
  id: string;
  title: string;
  source: string;
  type: string;
  snippet: string;
  truncated?: true;
  /** A file whose text is not all there: `waiting` (not read yet), `none`
   *  (no readable text found) or `partial`. Absent when ready. */
  text_status?: Exclude<TextStatus, 'ready'>;
  source_url: string;
  created_at: string;
  score: number;
}

const MAX_BATCH_QUERIES = 10;
const DEFAULT_MAX_CHARS = 2_000;
const MAX_MAX_CHARS = 16_000;
const SEARCH_RESULT_ADVICE =
  'Split the queries into smaller batches, lower limit or max_chars, or narrow the filters. For an oversized hit, use get_schema and query_sql to select only the needed columns.';

export const searchDescription = `Search everything ingested so far — emails, chat messages, files, notes, attachments — across all connected accounts.
START by calling \`digital_memory_info\` to see which sources/accounts/types exist.

Query syntax: bare terms are ANDed ("a b" = both must match); "quoted phrases" match exactly; \`-term\` or NOT excludes; UPPERCASE OR alternates (lowercase and/or/not are ordinary terms); \`term*\` prefix-matches; parentheses group. Terms are stemmed ("invoice" matches "invoices"). Example: \`("term sheet" OR investor*) -newsletter\`. Prefer OR-of-synonyms over long AND chains — every bare term narrows the result.

Operators (gmail-style, inside the query string): \`from:\` \`to:\` \`participant:\` match people by case-insensitive substring on name or address — \`from:sebastian\`, \`from:@zoolatech.com\`, \`from:"Roman Kaplun"\`. Case folding is ASCII-only — names with non-ASCII capitals (Ünal, MÜLLER) may not match; use the address, or a substring without those letters (from:nal). \`label:inbox\`; \`has:attachment\`; \`filename:report\`; \`ext:pdf\`; \`in:gmail\` (alias \`source:\`) and \`type:email.thread\` mirror the JSON params; \`order:newest\`/\`order:relevance\`/\`order:nearest\` picks the sort (default: relevance with text, nearest to now without). Repeat an operator to OR within it (\`from:a from:b\`); different operators AND. When a source has several connected accounts, merged results are ordered by date — order:relevance applies within each account. Example: \`from:@zoolatech.com has:attachment order:newest log*\`.
Omit \`query\` (or pass operators only) for a listing ordered by the document's own date nearest to now first: recent items, with upcoming calendar events interleaved by how soon they start. \`order:newest\` lists strictly newest first instead (that puts calendar events a year ahead first).

Filters: \`source\` (account's source id, e.g. "gmail"), \`type\`, \`from_date\`/\`to_date\` (inclusive bounds on the document's origin \`created_at\`; a bare day \`YYYY-MM-DD\` covers that whole day in the user's local time — a calendar.event's \`created_at\` IS its start, so for "what's on Monday" pass \`from_date\` and \`to_date\` both as that day), \`limit\` (default 10, max 50). \`context_lines\` controls how many lines of surrounding context are included in the snippet (default 2, max 30) when a snippet has to be built client-side.

Batch mode: pass up to ${MAX_BATCH_QUERIES} independent search arg objects in \`queries\`. Cannot be combined with top-level filters.
\`max_chars\` limits each snippet in Unicode code points (default ${DEFAULT_MAX_CHARS}, max ${MAX_MAX_CHARS}). A query in a batch can override the top-level value. A shortened snippet includes \`truncated: true\`. The serialized result has a 1 MiB limit.
A file hit whose text is not all there carries \`text_status\`: \`waiting\` (Kia has not read it yet), \`none\` (no readable text was found in it — it matched by name only) or \`partial\` (only part of it could be read). Say so instead of treating the file as empty.

Every hit carries \`source_url\` — a deep link back to the original (a \`file://\` absolute path for local files, the app's web link for cloud sources; empty when the source has none). Every document has a url — when presenting documents to the user, link each one, not just the first; if url is empty or non-http, cite by title and date.

Follow-up: fetch the document body with \`get(id)\` (or \`get(ids=[...])\`).`;

const searchProperties = {
  query: {
    type: 'string',
    description:
      'optional — full-text search. Terms AND by default (stemmed); "phrases", -exclusions, UPPERCASE OR, prefix*, (grouping); gmail-style operators from:/to:/participant:/label:/has:attachment/filename:/ext:/in:/type:/order:. Omit/empty for a listing nearest to now first by document date.',
  },
  source: {
    type: 'string',
    description: "account's source id, e.g. 'gmail'",
  },
  type: { type: 'string' },
  from_date: {
    type: 'string',
    description:
      'lower bound on the document created_at: ISO timestamp, or a bare YYYY-MM-DD = from the start of that local day',
  },
  to_date: {
    type: 'string',
    description:
      'upper bound on the document created_at: ISO timestamp (inclusive), or a bare YYYY-MM-DD = through the end of that local day',
  },
  limit: { type: 'number', description: 'max results (default 10, max 50)' },
  context_lines: {
    type: 'number',
    description:
      'lines of context around a client-built snippet (default 2, max 30)',
  },
  max_chars: {
    type: 'integer',
    minimum: 1,
    maximum: MAX_MAX_CHARS,
    description: `Unicode code points per snippet (default ${DEFAULT_MAX_CHARS}, max ${MAX_MAX_CHARS}). Queries in a batch inherit the top-level value when omitted.`,
  },
} as const;

export const searchInputSchema = {
  type: 'object',
  properties: {
    ...searchProperties,
    max_chars: { ...searchProperties.max_chars, default: DEFAULT_MAX_CHARS },
    queries: {
      type: 'array',
      maxItems: MAX_BATCH_QUERIES,
      description: `batch mode: up to ${MAX_BATCH_QUERIES} independent searches.`,
      items: { type: 'object', properties: searchProperties },
    },
  },
} as const;

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;
const SNIPPET_MAX_CONTEXT_LINES = 30;

function resolveLimit(raw: unknown): number {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n) || n < 1) return DEFAULT_LIMIT;
  return Math.min(n, MAX_LIMIT);
}

function resolveContextLines(raw: unknown): number {
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n)) return DEFAULT_CONTEXT_LINES;
  return Math.min(Math.max(0, n), SNIPPET_MAX_CONTEXT_LINES);
}

export function makeSearchTool(query: Query, localPathOf?: LocalPathOf) {
  async function runOne(
    args: SearchArgs,
    maxChars: number,
  ): Promise<SearchHit[]> {
    const limit = resolveLimit(args.limit);
    const contextLines = resolveContextLines(args.context_lines);
    const parsed = parseOperators(args.query ?? '');
    const effSource = parsed.source ?? args.source;
    const effType = parsed.type ?? args.type;

    const accounts: Account[] = await query.accounts();
    const sourceOf = new Map<string, string>(
      accounts.map((a) => [a.id as string, a.source]),
    );
    let accountIds: AccountId[] | undefined;
    if (effSource) {
      accountIds = accounts
        .filter((a) => a.source === effSource)
        .map((a) => a.id);
      if (accountIds.length === 0) return []; // no account for that source — no results
    }

    const rawText = parsed.text.trim() ? parsed.text : undefined;
    const people =
      parsed.from.length || parsed.to.length || parsed.participant.length
        ? {
            from: parsed.from.length ? parsed.from : undefined,
            to: parsed.to.length ? parsed.to : undefined,
            participant: parsed.participant.length
              ? parsed.participant
              : undefined,
          }
        : undefined;
    const base = {
      text: rawText,
      type: effType,
      fromDate: args.from_date,
      toDate: args.to_date,
      limit,
      people,
      label: parsed.label.length ? parsed.label : undefined,
      hasAttachment: parsed.hasAttachment || undefined,
      filename: parsed.filename.length ? parsed.filename : undefined,
      ext: parsed.ext.length ? parsed.ext : undefined,
      // A listing without text defaults to nearest-to-now: newest-first
      // would put recurring calendar events a year ahead before today's.
      // Text matches have no nearest order; order:nearest there means newest.
      orderBy: rawText
        ? parsed.order === 'nearest'
          ? ('newest' as const)
          : parsed.order
        : (parsed.order ?? ('nearest' as const)),
      // The store builds the snippet where the rows are read; the tool never
      // needs a body (get(id) fetches it).
      project: 'snippet' as const,
      contextLines,
    };

    let docs: Array<Document & { snippet?: string }>;
    if (!accountIds || accountIds.length <= 1) {
      docs = await query.search({ ...base, account: accountIds?.[0] });
    } else {
      const lists = await Promise.all(
        accountIds.map((account) => query.search({ ...base, account })),
      );
      docs = lists.flat();
      // Multiple per-account result lists are each independently ranked;
      // merge by the document's own date as the best cross-account ordering
      // — by distance from now when the lists are nearest-first.
      const dateOf = (d: Document) => d.createdAt ?? d.ingestedAt;
      if (base.orderBy === 'nearest') {
        const now = Date.now();
        const gap = (d: Document) => Math.abs(Date.parse(dateOf(d)) - now);
        docs.sort((a, b) => gap(a) - gap(b));
      } else {
        docs.sort((a, b) =>
          dateOf(a) < dateOf(b) ? 1 : dateOf(a) > dateOf(b) ? -1 : 0,
        );
      }
      docs = docs.slice(0, limit);
    }

    const text = await textStatusOf(query, docs);
    return Promise.all(
      docs.map(async (d, i) => {
        const status = text[d.id]?.status;
        // 'snippet' projection: the store always sets it.
        const fullSnippet = d.snippet ?? '';
        const snippet = truncateText(fullSnippet, maxChars);
        return {
          id: d.id,
          title: d.title ?? '',
          source: sourceOf.get(d.accountId) ?? 'unknown',
          type: d.type,
          snippet,
          ...(snippet !== fullSnippet ? { truncated: true as const } : {}),
          ...(status && status !== 'ready' ? { text_status: status } : {}),
          source_url:
            (await sourceUrlOf(d, sourceOf.get(d.accountId), localPathOf)) ??
            '',
          created_at: d.createdAt ?? d.ingestedAt,
          // Query.search doesn't expose its internal bm25 score; approximate a
          // monotonic "higher is better" rank so the field stays populated.
          score:
            docs.length > 1
              ? Math.round(((docs.length - i) / docs.length) * 100) / 100
              : 1,
        };
      }),
    );
  }

  return async function search(
    args: Record<string, unknown>,
  ): Promise<unknown> {
    const a = args as SearchArgs;
    const maxChars = resolveMaxChars(
      a.max_chars,
      DEFAULT_MAX_CHARS,
      MAX_MAX_CHARS,
    );
    if (a.queries !== undefined) {
      if (!Array.isArray(a.queries)) {
        throw new Error('queries must be an array of search argument objects.');
      }
      if (a.queries.length > MAX_BATCH_QUERIES) {
        throw new Error(
          `search accepts up to ${MAX_BATCH_QUERIES} queries per call. Split the queries into smaller batches.`,
        );
      }
      const hasTopLevel =
        a.query != null ||
        a.source != null ||
        a.type != null ||
        a.from_date != null ||
        a.to_date != null ||
        a.limit != null;
      if (hasTopLevel) {
        throw new Error(
          'pass either a single query (with filters) or `queries` (batch) — not both',
        );
      }
      const budgets = a.queries.map((q, i) => {
        if (
          q === null ||
          typeof q !== 'object' ||
          Array.isArray(q) ||
          q.queries !== undefined
        ) {
          throw new Error(
            `queries[${i}] must be a single search argument object.`,
          );
        }
        return resolveMaxChars(q.max_chars, maxChars, MAX_MAX_CHARS);
      });
      const result = await Promise.all(
        a.queries.map((q, i) => runOne(q, budgets[i])),
      );
      return ensureJsonResultFits(result, SEARCH_RESULT_ADVICE);
    }
    return ensureJsonResultFits(
      await runOne(a, maxChars),
      SEARCH_RESULT_ADVICE,
    );
  };
}
