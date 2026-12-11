import type {
  Account,
  Document,
  Query,
  TextStatusInfo,
} from '@shared/contracts';

import type { AppDb, AppDbParam } from '../../db/app-db';
import { stemVariants } from '../stemming';
import { STATUS_HEAD_CHARS, TEXT_CONSUMERS, textStatus } from '../text-status';
import { ftsQuery } from './fts-query';
import {
  buildSnippet,
  extractTerms,
  foldForNegation,
  FUZZY_CANDIDATES,
  fuzzyCandidatesSql,
  pickFuzzyWinners,
  rankFuzzyCandidates,
  toTrigramMatch,
} from './fuzzy';
import { buildLineWindow, DEFAULT_CONTEXT_LINES } from './line-window';
import { META_CHANGES_FLOOR } from './maintenance-keys';
import { metadataLower, participantHaystack } from './people-filter-sql';
import { toAccount, toDocument, type AccountRow, type DocRow } from './rows';

/** Walks the docs_languages index (schema.ts), not the documents table. */
export const CORPUS_LANGUAGES_SQL = `SELECT DISTINCT languages FROM documents`;

/** The read surface, in one place: the read worker's allow-list, the proxy and
 *  the fallback wrapper all derive from this list. */
export const QUERY_METHODS = [
  'document',
  'textStatus',
  'documentPage',
  'removedPage',
  'missing',
  'seedPage',
  'children',
  'byExternalId',
  'search',
  'count',
  'countBy',
  'accounts',
] as const;
export type QueryMethod = (typeof QUERY_METHODS)[number];

const RECENCY_HEAD_CHARS = 65536;
/** Ids one textStatus() call answers (a page of search hits is far less). */
const TEXT_STATUS_MAX_IDS = 200;
/** Largest page of removal markers, and ids one missing() call answers. */
const REMOVED_PAGE_MAX = 500;
const MISSING_MAX_IDS = 500;
/** #59 §3a: largest seed page the reader serves in one call. */
const SEED_PAGE_MAX = 500;
/** Every documents column except the body — what 'snippet'/'metadata' select. */
/** Ranked hits whose rows the rank-first search path reads per round trip. */
const RANK_BATCH = 500;

const DOC_COLUMNS_NO_BODY =
  'd.id, d.account_id, d.external_id, d.type, d.title, d.url, d.metadata, d.created_at, d.parent_id, d.content_hash, d.seq, d.ingest_seq, d.archived_at, d.languages, d.ingested_at, d.updated_at, d.scope_root_id';

/** The text status of document rows (core/text-status.ts) with the ledger
 *  outcomes of their current change. `markdown` on a row may be only its
 *  head (STATUS_HEAD_CHARS). */
export async function textStatusOfRows(
  db: AppDb,
  rows: DocRow[],
  now: Date,
): Promise<Map<string, TextStatusInfo>> {
  const outcomes = new Map<string, string | null>();
  for (let i = 0; i < rows.length; i += 400) {
    const seqs = rows.slice(i, i + 400).map((r) => r.seq);
    // eslint-disable-next-line no-await-in-loop
    const ledger = (await db.all(
      `SELECT consumer, seq, outcome FROM work_ledger
        WHERE consumer IN (?, ?) AND seq IN (${seqs.map(() => '?').join(',')})`,
      [TEXT_CONSUMERS.convert, TEXT_CONSUMERS.vision, ...seqs],
    )) as unknown as Array<{
      consumer: string;
      seq: number;
      outcome: string | null;
    }>;
    for (const l of ledger) outcomes.set(`${l.consumer}:${l.seq}`, l.outcome);
  }
  const out = new Map<string, TextStatusInfo>();
  for (const r of rows) {
    const status = textStatus(
      toDocument(r),
      {
        convert: outcomes.get(`${TEXT_CONSUMERS.convert}:${r.seq}`),
        vision: outcomes.get(`${TEXT_CONSUMERS.vision}:${r.seq}`),
      },
      now,
    );
    if (status) out.set(r.id, status);
  }
  return out;
}

/** The columns the status needs: everything but the body, and its head. */
export const STATUS_COLUMNS = `${DOC_COLUMNS_NO_BODY}, substr(d.markdown, 1, ${STATUS_HEAD_CHARS}) AS markdown`;

export interface CorpusQueryOptions {
  /** `'explicit'` (default, the writer): the distinct-languages cache is
   *  dropped by `invalidateLanguages()` — the writer's own commits do not
   *  change its `PRAGMA data_version`. `'data-version'` (readers, the stdio
   *  sibling): the cache is keyed by `PRAGMA data_version`, sampled on the same
   *  connection BEFORE the lookup that fills it. */
  languageCache?: 'explicit' | 'data-version';
  /** Clock for `orderBy: 'nearest'`; tests pin it. */
  now?: () => Date;
}

const BARE_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** First instant of a `YYYY-MM-DD` local day (plus `days`), as stored dates
 *  are written: ISO UTC with milliseconds. */
function localDayStart(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d + days).toISOString();
}

/** Bounds on the ORIGIN date `col`. A bare `YYYY-MM-DD` means that whole
 *  local day — compared as text, `<= '2026-10-26'` ended before the day's
 *  first event, so a one-day window matched nothing. A full timestamp is an
 *  inclusive bound, as before. */
export function originDateBounds(
  col: string,
  fromDate: string | undefined,
  toDate: string | undefined,
): { filters: string[]; params: string[] } {
  const filters: string[] = [];
  const params: string[] = [];
  if (fromDate) {
    filters.push(`${col} >= ?`);
    params.push(
      BARE_DAY.test(fromDate) ? localDayStart(fromDate, 0) : fromDate,
    );
  }
  if (toDate) {
    if (BARE_DAY.test(toDate)) {
      filters.push(`${col} < ?`);
      params.push(localDayStart(toDate, 1));
    } else {
      filters.push(`${col} <= ?`);
      params.push(toDate);
    }
  }
  return { filters, params };
}

export interface CorpusQuery {
  query: Query;
  /** Drops the languages cache (explicit mode; harmless in data-version mode). */
  invalidateLanguages(): void;
  /** Cumulative executions of the trigram fallback statement on this instance. */
  fuzzyRuns(): number;
}

export async function accountsFrom(reader: AppDb): Promise<Account[]> {
  const rows = (await reader.all(
    `SELECT * FROM accounts ORDER BY created_at`,
  )) as unknown as AccountRow[];
  return rows.map(toAccount);
}

export function createCorpusQuery(
  db: AppDb,
  opts: CorpusQueryOptions = {},
): CorpusQuery {
  const mode = opts.languageCache ?? 'explicit';
  let cache: { langs: string[]; version: number | null } | null = null;
  let fuzzyRunCount = 0;

  const loadLanguages = async (): Promise<string[]> => {
    const rows = (await db.all(CORPUS_LANGUAGES_SQL)) as unknown as Array<{
      languages: string;
    }>;
    const set = new Set<string>(['eng']);
    for (const r of rows)
      for (const l of JSON.parse(r.languages) as string[]) set.add(l);
    return [...set];
  };

  const corpusLanguages = async (): Promise<string[]> => {
    if (mode === 'explicit') {
      if (!cache) cache = { langs: await loadLanguages(), version: null };
      return cache.langs;
    }
    // data-version: sample BEFORE the lookup and store it with the result, so
    // a commit landing mid-fill makes the NEXT call see a different version.
    const rows = (await db.all(`PRAGMA data_version`)) as unknown as Array<{
      data_version: number;
    }>;
    const version = rows[0].data_version;
    if (cache && cache.version === version) return cache.langs;
    const langs = await loadLanguages();
    cache = { langs, version };
    return langs;
  };

  const findDocRow = async (
    accountId: string,
    externalId: string,
    type: string,
  ): Promise<DocRow | undefined> => {
    const rows = await db.all(
      `SELECT * FROM documents WHERE account_id = ? AND external_id = ? AND type = ?`,
      [accountId, externalId, type],
    );
    return rows[0] as unknown as DocRow | undefined;
  };

  const query: Query = {
    async document(id) {
      const r = (
        await db.all(`SELECT * FROM documents WHERE id = ?`, [id])
      )[0] as unknown as DocRow | undefined;
      return r ? toDocument(r) : null;
    },
    async textStatus(ids) {
      const list = [...new Set(ids)].slice(0, TEXT_STATUS_MAX_IDS);
      if (list.length === 0) return {};
      const rows = (await db.all(
        `SELECT ${STATUS_COLUMNS} FROM documents d
          WHERE d.id IN (${list.map(() => '?').join(',')})
            AND d.type IN ('attachment','file') AND d.archived_at IS NULL`,
        list,
      )) as unknown as DocRow[];
      return Object.fromEntries(await textStatusOfRows(db, rows, new Date()));
    },
    async removedPage(input) {
      const limit = Math.max(
        0,
        Math.min(REMOVED_PAGE_MAX, Math.floor(input.limit)),
      );
      const after = Math.max(0, Math.floor(input.afterSeq));
      // The order of the three reads is the guarantee. Head before the
      // items: a removal committed after it is at a higher seq and is read
      // next time. The floor after the items: pruning publishes its floor
      // before it deletes, so rows that were already gone when the items
      // were read show as a floor above the cursor.
      const head =
        (
          (await db.all(`SELECT MAX(seq) AS m FROM changes`))[0] as {
            m: number | null;
          }
        ).m ?? 0;
      const rows = (await db.all(
        `SELECT seq, kind, ref_id FROM changes
          WHERE seq > ? AND kind IN ('purge','accountRemoved')
          ORDER BY seq LIMIT ?`,
        [after, limit],
      )) as Array<{ seq: number; kind: string; ref_id: string }>;
      const floorRow = (
        await db.all(`SELECT value FROM meta WHERE key = ?`, [
          META_CHANGES_FLOOR,
        ])
      )[0] as { value: string } | undefined;
      const floor = floorRow ? Number(floorRow.value) : 0;
      const items = rows.map((r) => ({
        seq: r.seq,
        kind: r.kind === 'purge' ? ('document' as const) : ('account' as const),
        id: r.ref_id,
      }));
      const last = items.length ? items[items.length - 1].seq : after;
      return {
        complete: after >= floor,
        items,
        next: items.length < limit ? Math.max(head, last) : last,
      };
    },
    async missing(ids) {
      const list = [...new Set(ids)].slice(0, MISSING_MAX_IDS);
      if (list.length === 0) return [];
      const have = new Set(
        (
          (await db.all(
            `SELECT id FROM documents WHERE id IN (${list.map(() => '?').join(',')})`,
            list,
          )) as Array<{ id: string }>
        ).map((r) => r.id),
      );
      return list.filter((id) => !have.has(id));
    },
    async documentPage(input) {
      const limit = Math.max(0, Math.min(100, Math.floor(input.limit)));
      if (limit === 0 || input.types.length === 0) return [];
      const placeholders = input.types.map(() => '?').join(',');
      const top = input.topLevel ? ' AND parent_id IS NULL' : '';
      if (typeof input.afterSeq === 'number') {
        const rows = (await db.all(
          `SELECT * FROM documents WHERE type IN (${placeholders})${top} AND seq > ? ORDER BY seq LIMIT ?`,
          [...input.types, input.afterSeq, limit],
        )) as unknown as DocRow[];
        return rows.map(toDocument);
      }
      const params: AppDbParam[] = [...input.types];
      let after = '';
      if (input.afterId) {
        after = ' AND id > ?';
        params.push(input.afterId);
      }
      params.push(limit);
      const rows = (await db.all(
        `SELECT * FROM documents WHERE archived_at IS NULL AND type IN (${placeholders})${top}${after} ORDER BY id LIMIT ?`,
        params,
      )) as unknown as DocRow[];
      return rows.map(toDocument);
    },
    async seedPage(input) {
      const limit = Math.max(
        0,
        Math.min(SEED_PAGE_MAX, Math.floor(input.limit)),
      );
      if (limit === 0) return [];
      // docs_seq range; archived rows are filtered, not indexed.
      const rows = (await db.all(
        `SELECT * FROM documents
          WHERE seq > ? AND seq <= ? AND archived_at IS NULL
          ORDER BY seq LIMIT ?`,
        [input.afterSeq, input.throughSeq, limit],
      )) as unknown as DocRow[];
      return rows.map(toDocument);
    },
    async children(id) {
      const rows = (await db.all(
        `SELECT * FROM documents WHERE parent_id = ? AND archived_at IS NULL
           ORDER BY created_at`,
        [id],
      )) as unknown as DocRow[];
      return rows.map(toDocument);
    },
    async byExternalId(account, externalId, type) {
      const r = await findDocRow(account, externalId, type);
      return r ? toDocument(r) : null;
    },
    async search(q) {
      const limit = Math.min(q.limit ?? 50, 500);
      const offset = q.offset ?? 0;
      const filters: string[] = [];
      const params: AppDbParam[] = [];
      if (!q.includeArchived) filters.push(`d.archived_at IS NULL`);
      // A people or label filter walks docs_recency_people, which carries
      // account_id and type. Without ANALYZE stats the planner would take
      // docs_account_recency (or idx_documents_account_type) for an equality
      // on either and read every row of the account; the unary + keeps those
      // terms off any index so the date-ordered walk wins.
      const viaPeople = Boolean(
        q.people?.from?.length ||
          q.people?.to?.length ||
          q.people?.participant?.length ||
          q.label?.length,
      );
      const col = (name: string) => (viaPeople ? `+d.${name}` : `d.${name}`);
      if (q.type) {
        filters.push(`${col('type')} = ?`);
        params.push(q.type);
      }
      if (q.account) {
        filters.push(`${col('account_id')} = ?`);
        params.push(q.account);
      }
      // Bounds apply to the document's ORIGIN date (when the email/message
      // was written), falling back to ingest time for undated documents —
      // never to write order, which a newest-first backfill inverts.
      {
        const b = originDateBounds(
          'COALESCE(d.created_at, d.ingested_at)',
          q.fromDate,
          q.toDate,
        );
        filters.push(...b.filters);
        params.push(...b.params);
      }
      // Structured metadata filters (spec 2026-08-08): all json_extract over
      // documents.metadata, appended to the SAME filters/params arrays so
      // they apply to the FTS pass, the trigram fallback, and the recency
      // path alike. Substring matches are lower()-folded — ASCII-only, a
      // documented v1 limitation.
      const likeEsc = (v: string) =>
        `%${v.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const jsonLower = (p: string) => metadataLower(p);
      const orLike = (expr: string, values: string[]) => {
        filters.push(
          `(${values.map(() => `${expr} LIKE ? ESCAPE '\\'`).join(' OR ')})`,
        );
        for (const v of values) params.push(likeEsc(v));
      };
      if (q.people?.from?.length) orLike(jsonLower('$.from'), q.people.from);
      if (q.people?.to?.length) orLike(jsonLower('$.to'), q.people.to);
      if (q.people?.participant?.length) {
        orLike(participantHaystack(), q.people.participant);
      }
      if (q.label?.length) {
        // Quoted-token match inside the JSON array text: label:in must not
        // match "INBOX".
        filters.push(
          `(${q.label
            .map(() => `${jsonLower('$.labels')} LIKE ? ESCAPE '\\'`)
            .join(' OR ')})`,
        );
        for (const v of q.label)
          params.push(
            `%"${v.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}"%`,
          );
      }
      if (q.hasAttachment) {
        filters.push(
          `EXISTS (SELECT 1 FROM documents c WHERE c.parent_id = d.id
             AND c.type = 'attachment' AND c.archived_at IS NULL)`,
        );
      }
      if (q.filename?.length) orLike(jsonLower('$.filename'), q.filename);
      if (q.ext?.length) {
        // Only local-folder docs write metadata.ext; gmail attachments only
        // have filename/mime (spec follow-up, 2026-08-08 review round 2).
        // Each value matches EITHER the exact ext field OR a filename
        // suffix, so `ext:pdf in:gmail` can find attachments too.
        filters.push(
          `(${q.ext
            .map(
              () =>
                `(${jsonLower('$.ext')} = ? OR ${jsonLower(
                  '$.filename',
                )} LIKE ? ESCAPE '\\')`,
            )
            .join(' OR ')})`,
        );
        for (const raw of q.ext) {
          const v = raw.toLowerCase().replace(/^\./, '');
          params.push(v);
          params.push(`%.${v.replace(/[\\%_]/g, (c) => `\\${c}`)}`);
        }
      }
      const where = filters.length ? `AND ${filters.join(' AND ')}` : '';
      const project = q.project ?? 'full';
      const contextLines = q.contextLines ?? DEFAULT_CONTEXT_LINES;
      const cols = project === 'full' ? 'd.*' : DOC_COLUMNS_NO_BODY;
      // A non-full projection never returns a body, whatever the statement read.
      const toHit = (
        r: DocRow,
        snippet?: string,
      ): Document & { snippet?: string } => {
        const d = toDocument(project === 'full' ? r : { ...r, markdown: '' });
        return snippet === undefined ? d : { ...d, snippet };
      };
      const dateOf = (d: Document) => d.createdAt ?? d.ingestedAt;

      if (q.text?.trim()) {
        const langs = await corpusLanguages();
        const orderSql =
          q.orderBy === 'newest'
            ? `ORDER BY COALESCE(d.created_at, d.ingested_at) DESC, d.id DESC`
            : `ORDER BY bm25(documents_fts, 0, 4.0, 1.0, 2.0, 0.5)`;
        const snippetSql =
          project === 'metadata'
            ? 'NULL'
            : `snippet(documents_fts, 2, '<b>', '</b>', '…', 24)`;
        const match = ftsQuery(q.text, (term) => stemVariants(term, langs));
        // A relevance page without snippets is ranked inside the index and
        // only the rows it reaches are read, filters applied per window.
        // Joining first reads every hit's row — past its body, which comes
        // before most columns — so a common word cost seconds.
        const rankFirst = q.orderBy !== 'newest' && project === 'metadata';
        let rows: Array<DocRow & { _snippet: string | null }>;
        if (rankFirst) {
          // Pages count live rows, like the joined statement: rank once
          // (index rowids only — even doc_id is a stored-row read), then read
          // rows a batch at a time, dropping filtered ones, until the page
          // is full.
          const ranked = (
            (await db.all(
              `SELECT rowid AS r FROM documents_fts WHERE documents_fts MATCH ?
                 ORDER BY bm25(documents_fts, 0, 4.0, 1.0, 2.0, 0.5), rowid`,
              [match],
            )) as unknown as Array<{ r: number }>
          ).map((h) => h.r);
          const live: Array<DocRow & { _snippet: string | null }> = [];
          for (
            let at = 0;
            at < ranked.length && live.length < offset + limit;
            at += RANK_BATCH
          ) {
            const batch = ranked.slice(at, at + RANK_BATCH);
            // eslint-disable-next-line no-await-in-loop
            const found = (await db.all(
              `SELECT ${cols}, NULL AS _snippet, f.rowid AS _rank
                 FROM documents_fts f JOIN documents d ON d.id = f.doc_id
                 WHERE f.rowid IN (${batch.map(() => '?').join(',')}) ${where}`,
              [...batch, ...params],
            )) as unknown as Array<
              DocRow & { _snippet: string | null; _rank: number }
            >;
            const byRank = new Map(found.map((r) => [r._rank, r]));
            for (const r of batch) {
              const row = byRank.get(r);
              if (row) live.push(row);
            }
          }
          rows = live.slice(offset, offset + limit);
        } else {
          rows = (await db.all(
            `SELECT ${cols}, ${snippetSql} AS _snippet
               FROM documents_fts f JOIN documents d ON d.id = f.doc_id
               WHERE documents_fts MATCH ? ${where}
               ${orderSql}
               LIMIT ? OFFSET ?`,
            [match, ...params, limit, offset],
          )) as unknown as Array<DocRow & { _snippet: string | null }>;
        }
        const exact = rows.map((r) =>
          toHit(r, project === 'metadata' ? undefined : (r._snippet ?? '')),
        );

        // Fuzzy fallback (trigram substring recall): only when the exact pass
        // left the FIRST page short — good queries never pay for a second scan.
        if (offset > 0 || rows.length >= limit) return exact;
        const { positive, negated } = extractTerms(q.text);
        // Cannot-represent-it ⇒ don't-fuzz: (a) every positive term must
        // survive into the trigram AND group; (b) grouped negation has no
        // flat-term form; (c) metadata mode selects no body, so it cannot
        // re-apply negated terms to fuzzy hits.
        const triMatch =
          positive.every((t) => t.length >= 3) &&
          !/\bNOT\s*\(/.test(q.text) &&
          !(project === 'metadata' && negated.length > 0)
            ? toTrigramMatch(positive)
            : null;
        if (!triMatch) return exact;

        fuzzyRunCount += 1; // the trigram fallback statement is about to run
        const candidates = (await db.all(
          fuzzyCandidatesSql(where, negated.length > 0),
          [triMatch, ...params, FUZZY_CANDIDATES],
        )) as unknown as Array<{
          id: string;
          title: string | null;
          created_at: string | null;
          ingested_at: string;
          markdown?: string | null;
        }>;
        // A NOT-excluded document must never resurface via fuzzy: drop hits
        // containing any negated term (folded substring, deliberately broader
        // than FTS token semantics). Runs only when the query has negations.
        const negatedFolded = negated.map((n) => foldForNegation(n));
        const safe = negatedFolded.length
          ? candidates.filter((c) => {
              const haystack = foldForNegation(
                `${c.title ?? ''}\n${c.markdown ?? ''}`,
              );
              return !negatedFolded.some((n) => haystack.includes(n));
            })
          : candidates;
        const ranked = rankFuzzyCandidates(
          safe,
          positive.map((t) => foldForNegation(t)),
        );
        const winnerIds = pickFuzzyWinners(
          new Set(rows.map((r) => r.id)),
          ranked,
          limit - rows.length,
        );
        if (winnerIds.length === 0) return exact;

        // Full rows only for the (at most free-slot) appended winners; a
        // snippet needs the body to build the fuzzy window, metadata does not.
        const winnerRows = (await db.all(
          `SELECT ${project === 'metadata' ? DOC_COLUMNS_NO_BODY : 'd.*'}
             FROM documents d WHERE d.id IN (${winnerIds.map(() => '?').join(',')})`,
          winnerIds,
        )) as unknown as DocRow[];
        const byId = new Map(winnerRows.map((r) => [r.id, r]));
        const fuzzyHits = winnerIds
          .map((id) => byId.get(id))
          .filter((r): r is DocRow => r !== undefined)
          .map((r) =>
            toHit(
              r,
              project === 'metadata'
                ? undefined
                : buildSnippet(r.markdown ?? '', positive),
            ),
          );
        // The exact (bm25) order is kept as is; fuzzy hits are appended.
        const hits = [...exact, ...fuzzyHits];
        if (q.orderBy === 'newest') {
          hits.sort((a, b) =>
            dateOf(a) < dateOf(b) ? 1 : dateOf(a) > dateOf(b) ? -1 : 0,
          );
        }
        return hits;
      }

      // Recency / filter-only listing. 'snippet' needs only the head of the
      // body for its line window (and says so with a trailing ellipsis).
      const recencyCols =
        project === 'full'
          ? 'd.*'
          : project === 'snippet'
            ? `${DOC_COLUMNS_NO_BODY}, substr(d.markdown, 1, ${RECENCY_HEAD_CHARS}) AS markdown`
            : DOC_COLUMNS_NO_BODY;
      let recency: DocRow[];
      if (q.orderBy === 'nearest') {
        // Distance from now, read as two index-ordered halves — the past
        // newest first, the future soonest first — merged by distance. Each
        // half reads offset+limit rows, which is exactly enough to page.
        const now = (opts.now ?? (() => new Date()))();
        const nowIso = now.toISOString();
        const take = offset + limit;
        const half = async (op: '<=' | '>', dir: 'DESC' | 'ASC') =>
          (await db.all(
            `SELECT ${recencyCols} FROM documents d WHERE 1=1 ${where}
               AND COALESCE(d.created_at, d.ingested_at) ${op} ?
               ORDER BY COALESCE(d.created_at, d.ingested_at) ${dir}, d.id ${dir}
               LIMIT ?`,
            [...params, nowIso, take],
          )) as unknown as DocRow[];
        const past = await half('<=', 'DESC');
        const future = await half('>', 'ASC');
        const at = (r: DocRow) => Date.parse(r.created_at ?? r.ingested_at);
        const merged: DocRow[] = [];
        let i = 0;
        let j = 0;
        while (merged.length < take && (i < past.length || j < future.length)) {
          const pastGap =
            i < past.length ? now.getTime() - at(past[i]) : Infinity;
          const futureGap =
            j < future.length ? at(future[j]) - now.getTime() : Infinity;
          merged.push(pastGap <= futureGap ? past[i++] : future[j++]);
        }
        recency = merged.slice(offset);
      } else {
        const dir = q.orderBy === 'oldest' ? 'ASC' : 'DESC';
        recency = (await db.all(
          `SELECT ${recencyCols} FROM documents d WHERE 1=1 ${where}
             ORDER BY COALESCE(d.created_at, d.ingested_at) ${dir}, d.id ${dir}
             LIMIT ? OFFSET ?`,
          [...params, limit, offset],
        )) as unknown as DocRow[];
      }
      return recency.map((r) =>
        project === 'snippet'
          ? toHit(
              r,
              buildLineWindow(
                r.markdown ?? '',
                [],
                contextLines,
                (r.markdown?.length ?? 0) >= RECENCY_HEAD_CHARS,
              ),
            )
          : toHit(r),
      );
    },
    async count(q) {
      const filters: string[] = [];
      const params: AppDbParam[] = [];
      if (!q.includeArchived) filters.push(`archived_at IS NULL`);
      if (q.type) {
        filters.push(`type = ?`);
        params.push(q.type);
      }
      if (q.account) {
        filters.push(`account_id = ?`);
        params.push(q.account);
      }
      {
        const b = originDateBounds(
          'COALESCE(created_at, ingested_at)',
          q.fromDate,
          q.toDate,
        );
        filters.push(...b.filters);
        params.push(...b.params);
      }
      const where = filters.length ? `WHERE ${filters.join(' AND ')}` : '';
      const r = (
        await db.all(`SELECT COUNT(*) AS c FROM documents ${where}`, params)
      )[0] as { c: number };
      return r.c;
    },
    async countBy(q) {
      const filters = [`1=1`];
      const params: AppDbParam[] = [];
      if (!q.includeArchived) filters.push(`d.archived_at IS NULL`);
      if (q.type) {
        filters.push(`d.type = ?`);
        params.push(q.type);
      }
      if (q.account) {
        filters.push(`d.account_id = ?`);
        params.push(q.account);
      }
      {
        const b = originDateBounds(
          'COALESCE(d.created_at, d.ingested_at)',
          q.fromDate,
          q.toDate,
        );
        filters.push(...b.filters);
        params.push(...b.params);
      }
      const where = filters.join(' AND ');
      const sql =
        q.field === 'from'
          ? `SELECT COALESCE(json_extract(d.metadata,'$.from'),'(none)') AS key,
                    COUNT(*) AS count
               FROM documents d WHERE ${where}
               GROUP BY key ORDER BY count DESC, key LIMIT 100`
          : `SELECT je.value AS key, COUNT(*) AS count
               FROM documents d,
                    json_each(COALESCE(json_extract(d.metadata,'$.labels'),'[]')) je
               WHERE ${where}
               GROUP BY je.value ORDER BY count DESC, key LIMIT 100`;
      return (await db.all(sql, params)) as Array<{
        key: string;
        count: number;
      }>;
    },
    async accounts() {
      return accountsFrom(db);
    },
  };

  return {
    query,
    invalidateLanguages: () => {
      cache = null;
    },
    fuzzyRuns: () => fuzzyRunCount,
  };
}
