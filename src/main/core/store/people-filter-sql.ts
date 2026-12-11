// One spelling for the from:/to:/participant:/label: filter expressions and
// the index that serves them. SQLite uses an expression index only when the
// query's expression matches it term for term, so search (corpus-query.ts)
// and the index definition (schema.ts) both build them here.

/** Metadata paths scanned by the `participant:` filter — extend as new
 *  connector metadata shapes appear (slack/whatsapp senders etc.). Changing
 *  the list changes the index text, which ensureQueryIndexes rebuilds. */
export const PARTICIPANT_METADATA_PATHS = [
  '$.from',
  '$.to',
  '$.cc',
  '$.participants',
  '$.sender',
  '$.author',
] as const;

/** `col` is `d.metadata` in a search, `metadata` in the index. */
export const metadataLower = (path: string, col = 'd.metadata') =>
  `lower(COALESCE(json_extract(${col},'${path}'),''))`;

export const participantHaystack = (col = 'd.metadata') =>
  `(${PARTICIPANT_METADATA_PATHS.map((p) => metadataLower(p, col)).join(
    ` || char(10) || `,
  )})`;

/**
 * Backs people and label listings across all accounts: walked in date order,
 * each filter is tested on the index entry and only matching rows are read,
 * so the listing stops at its page. Without it every listing read each
 * document's metadata past its body (15-18 s on a 14 GB corpus; 0.6 s for a
 * name that matches nothing, a few ms otherwise, with it). account_id and
 * type ride along so those filters are tested on the index too.
 */
export const DOCS_RECENCY_PEOPLE_INDEX_SQL = `CREATE INDEX docs_recency_people ON documents(COALESCE(created_at, ingested_at) DESC, account_id, type, ${metadataLower(
  '$.from',
  'metadata',
)}, ${metadataLower('$.to', 'metadata')}, ${participantHaystack(
  'metadata',
)}, ${metadataLower('$.labels', 'metadata')}) WHERE archived_at IS NULL`;
