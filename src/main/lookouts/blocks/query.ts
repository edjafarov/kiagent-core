/**
 * `core/query` — the source block that runs one saved read-only SQL query
 * against the person's corpus. Values reach the SQL only as bound parameters
 * (`:name`), never pasted into the text.
 */
import type {
  LookoutBlockDecl,
  SourcePollInput,
  SourcePollResult,
} from '../../../shared/lookout-blocks';
import { checkParams } from '../../../shared/params-schema';
import {
  checkBind,
  HINT_BYTES_CUT,
  HINT_ONE_ROW_TOO_BIG,
  HINT_ROWS_CUT,
  MAX_ROWS,
  type QuerySqlExecutor,
} from '../../core/mcp/tools/query-sql';
import type { LookoutItem } from '../types';

export const QUERY_BLOCK_ID = 'core/query';
const MAX_VALUE = 500;
const MAX_DATA_TEXT = 1000;
const MAX_TITLE = 200;
const MAX_DETAIL = 400;

const decl: LookoutBlockDecl = {
  id: QUERY_BLOCK_ID,
  role: 'source',
  title: 'Saved query on your memory',
  description:
    'Runs one saved read-only SQL query against your memory and turns each row into an item. Every row needs a key column. The columns key, title (the line you are told), detail (a second line), at, value and doc_id are read as such; every other column becomes data. Values go in as bound parameters (:name), never into the SQL text.',
  params: {
    type: 'object',
    properties: {
      sql: {
        type: 'string',
        maxLength: 8000,
        description:
          'A read-only SELECT or WITH statement; use :name for values given in bind.',
      },
      dependsOn: {
        type: 'array',
        items: { type: 'string' },
        maxItems: 10,
        description:
          'Account ids whose sync the answer depends on, or ["none"] when it depends on none.',
      },
      bind: {
        type: 'object',
        maxProperties: 20,
        description:
          'Values for the :name parameters of the SQL: text, numbers or null.',
      },
    },
    required: ['sql', 'dependsOn'],
  },
  summary: 'Checks your memory with a saved query',
  egress: null,
  cost: 'cheap',
  minEveryMin: 5,
  wakesOnCorpus: true,
};

const EMPTY_DEPENDS =
  'core/query needs dependsOn: the accounts the answer depends on, or ["none"]';

/** Problems with the parameters of a core/query source; empty = usable.
 *  The declared schema checks the shape; `bind`'s names and values are then
 *  checked with the executor's own rules. */
export function checkQueryParams(params: unknown): string[] {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    return ['parameters must be an object'];
  }
  const { bind, dependsOn } = params as Record<string, unknown>;
  const out = checkParams(decl.params, params);
  if (Array.isArray(dependsOn) && dependsOn.length === 0) {
    out.push(EMPTY_DEPENDS);
  } else if (
    Array.isArray(dependsOn) &&
    dependsOn.length > 1 &&
    dependsOn.includes('none')
  ) {
    out.push('dependsOn cannot mix "none" with account ids');
  }
  if (bind !== undefined && out.every((m) => !m.startsWith('bind'))) {
    out.push(...checkBind(bind));
  }
  return out;
}

const cutPoints = (s: string, n: number): string =>
  Array.from(s).slice(0, n).join('');

const cut = (s: string, n: number): string =>
  s.length > n ? s.slice(0, n) : s;

function mapRow(row: Record<string, unknown>): LookoutItem {
  const { key } = row;
  if (
    (typeof key !== 'string' && typeof key !== 'number') ||
    String(key) === ''
  ) {
    throw new Error('core/query: every row needs a key column');
  }
  const item: LookoutItem = { key: String(key), data: {} };
  const { at, value } = row;
  if (typeof at === 'number' && Number.isFinite(at)) item.at = at;
  else if (typeof at === 'string') {
    const t = Date.parse(at);
    if (!Number.isNaN(t)) item.at = t;
  }
  if (typeof row.title === 'string') {
    item.title = cutPoints(row.title, MAX_TITLE);
  }
  if (typeof row.detail === 'string') {
    item.detail = cutPoints(row.detail, MAX_DETAIL);
  }
  if (typeof value === 'string') item.value = cut(value, MAX_VALUE);
  if (typeof row.doc_id === 'string' && row.doc_id !== '') {
    item.docIds = [row.doc_id];
  }
  for (const [col, v] of Object.entries(row)) {
    if (
      col === 'key' ||
      col === 'at' ||
      col === 'value' ||
      col === 'doc_id' ||
      col === 'title' ||
      col === 'detail'
    ) {
      continue;
    }
    if (typeof v === 'string') item.data[col] = cut(v, MAX_DATA_TEXT);
    else if (v === null || (typeof v === 'number' && Number.isFinite(v))) {
      item.data[col] = v;
    }
  }
  return item;
}

export function createQueryBlock(d: {
  exec: QuerySqlExecutor;
  freshness: (accountIds: string[], now: number) => Promise<string | null>;
  /** The oldest sync pass start among these accounts (epoch ms): how far the
   *  answer can be trusted to be complete. */
  passAt?: (accountIds: string[]) => Promise<number | undefined>;
}): {
  decl: LookoutBlockDecl;
  poll(
    i: SourcePollInput,
    run?: { signal: AbortSignal; started: () => void },
  ): Promise<SourcePollResult>;
} {
  return {
    decl,
    async poll(i, run) {
      const problems = checkQueryParams(i.params);
      if (problems.length > 0) {
        const [first] = problems;
        throw new Error(
          first.startsWith('core/query') ? first : `core/query: ${first}`,
        );
      }
      const p = i.params as {
        sql: string;
        bind?: Record<string, string | number | null>;
        dependsOn: string[];
      };
      const none = p.dependsOn.length === 1 && p.dependsOn[0] === 'none';
      let asOf: number | undefined;
      if (!none) {
        const reason = await d.freshness(p.dependsOn, i.now);
        if (reason !== null) return { status: 'unavailable', reason };
        // Read before the rows: a pass that ends meanwhile only makes this
        // older, never newer than the data.
        asOf = await d.passAt?.(p.dependsOn);
      }
      // The time limit counts from when the runner sends the statement; the
      // reads above and the runner's queue are waiting, not running.
      const res = await d.exec(
        p.sql,
        p.bind,
        run ? { onStart: run.started, signal: run.signal } : undefined,
      );
      // A long text value that was cut is not a missing row: only a cut that
      // lost rows is an error, and it says which limit was hit.
      const hint = res.hint ?? '';
      if (res.truncated && hint.includes(HINT_ROWS_CUT)) {
        throw new Error(`core/query: more than ${MAX_ROWS} rows`);
      }
      if (
        res.truncated &&
        (hint.includes(HINT_BYTES_CUT) || hint.includes(HINT_ONE_ROW_TOO_BIG))
      ) {
        throw new Error('core/query: the result is larger than 1 MiB');
      }
      return {
        status: 'ok',
        items: res.rows.map(mapRow),
        ...(asOf !== undefined ? { asOf } : {}),
      };
    },
  };
}
