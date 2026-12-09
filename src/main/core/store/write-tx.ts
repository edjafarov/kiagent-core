import fs from 'node:fs';

import { createHash } from 'crypto';

import type BetterSqlite3 from 'better-sqlite3';

import type {
  AccountId,
  Cadence,
  Change,
  CommitBatch,
  DocumentInput,
  ErrorScope,
  ExternalRef,
  Seq,
  SyncStatus,
} from '@shared/contracts';
import { isPlainObject } from '@shared/source-options';
import {
  DEVICE_OWNED_SOURCES,
  OWNER_OPEN_SQL,
  deviceSuffix,
  isDeviceOwned,
  ownedByThisDeviceSql,
} from '../sync/sources';
import { MAX_BATCH_BYTES, splitBatch, type OwnedAccount } from '../sync/owned';
import { copiedTables, primaryKeyColumns } from '../sync/tables';
import { NEWER, STAMP_EPOCH, STAMP_N } from '../sync/vault-stamp';
import {
  gateFrom,
  readGateSync,
  readRoleSync,
  SyncReadOnly,
} from '../sync/role';
import {
  stageEntries,
  SyncStageInvalid,
  validateStage,
  type StageEntry,
  type SyncCursor,
} from '../sync/delta';

import { hashedId } from '../ids';
import { buildStemView } from '../stemming';
import { lastErrorAssignment } from './last-error';
import {
  META_LEDGER_REKEY_CURSOR,
  META_LEDGER_REKEYED,
  seedConsumerName,
} from './maintenance-keys';
import type { AccountRow, DocRow } from './store';

/** Injected so the write path stays testable and Electron-free. Mirrors the
 *  slice of StoreDeps the transaction actually touches. */
/** SQLite errors an apply can only get from the full-text index: every copied
 *  table is written with ON CONFLICT, so a primary-key clash comes from an FTS5
 *  shadow table (a segment id the structure record lost). FTS5 buffers its
 *  writes and flushes them at the next statement savepoint, so the error can
 *  surface on any statement of the apply: it is classed by code, not by site.
 *  The caller matches on `code === 'search-index'` (it crosses the worker
 *  bridge as `{message, code}`) and may run `repairSearchIndex`. */
const SEARCH_INDEX_CODES = new Set([
  'SQLITE_CORRUPT',
  'SQLITE_CORRUPT_VTAB',
  'SQLITE_CONSTRAINT_PRIMARYKEY',
]);
export function asSearchIndexError(e: unknown): unknown {
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code !== 'string' || !SEARCH_INDEX_CODES.has(code)) return e;
  const err = new Error(
    `search index: ${(e as Error).message} (${code})`,
  ) as Error & { code: string };
  err.code = 'search-index';
  return err;
}

export interface WriteTxDeps {
  /** Cheap language detection for search stemming (ISO-639-3). */
  detectLanguages(text: string): string[];
  now(): string;
  /** An in-memory hold on every write, set by `SyncService` (`lead`, `setLease`, `demote`) while a
   *  woken master has not yet heard from registration. Never persisted. */
  fenced?(): boolean;
}

function contentHash(d: DocumentInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        title: d.title,
        markdown: d.markdown,
        url: d.url ?? null,
        metadata: d.metadata,
        createdAt: d.createdAt,
      }),
    )
    .digest('hex');
}

/** #135: a sync-progress-only `account` change (progress / last_sync_at,
 *  which moves on every commit) is published at most once per this window
 *  per account. Status and last_error changes publish at once. */
export const ACCOUNT_SYNC_TICK_MS = 60_000;

/** DECISIONS R5: is this account folder-scoped? Read off the CANONICAL marker
 *  every folder-scoped source writes — `config.folderRoots` (contracts'
 *  `FolderScopedConfig`) — rather than a hard-coded source list, so a fourth
 *  folder-scoped source is covered the day it ships. What it is FOR is the
 *  account branch of commitTx, where imap / gmail / whatsapp / browser-history
 *  land: none of them ever sets `scopeRootId`, so an ungated warn would fire on
 *  every document they commit. (Worker emissions need no gate at all — they go
 *  through the `consumer` branch, which returns long before this one and
 *  carries no R5 warn.) Unreadable config is never a reason to fail a commit. */
function isFolderScopedAccount(acc: AccountRow): boolean {
  try {
    return Array.isArray(
      (JSON.parse(acc.config) as { folderRoots?: unknown }).folderRoots,
    );
  } catch {
    return false;
  }
}

/** What one reconcile pass learned about an account, in scalars only. */
export interface ReconcileCounts {
  /** Rows the connector's listing staged this pass. */
  listedCount: number;
  /** Eligible live roots, committed at or before startSeq. */
  liveCount: number;
  /** Of those, the ones the listing did not mention. */
  deletionCount: number;
  /** Staged refs with no live document of the same account, id and type.
   *  0 unless the diff was asked to count them. */
  missingCount: number;
}

interface ArchiveRange {
  after: Seq;
  through: Seq;
}

/** Spec §5.8: a reconcile pass whose connection-scoped staging vanished
 *  mid-pass (a DB-worker restart is a fresh connection, and TEMP tables do not
 *  survive it). The staging procedures throw this instead of recreating the
 *  table, so a pass that lost its first pages can never diff as a small,
 *  non-empty listing. Crosses the worker RPC as its message only; the engine
 *  treats it like any other reconcile failure. */
export class ReconcileStagingLost extends Error {
  constructor(accountId: string) {
    super(
      `reconcile staging lost for ${accountId} — the DB connection restarted mid-pass; nothing archived`,
    );
    this.name = 'ReconcileStagingLost';
  }
}

/** Input for one folder-scope edit (DECISIONS R8 / amendment A-1). */
export interface FolderScopeInput {
  accountId: AccountId;
  /** Canonical config, already validated. `folderRoots` only — core derives
   *  the legacy mirror here, the source never sends one (A-2). */
  config: Record<string, unknown>;
  /** The source's own opaque cursor, already transformed for the new roots. */
  cursor: unknown;
  /** The `scope_root_id` values whose live documents LEAVE scope, computed BY
   *  THE SOURCE, which alone knows folder containment. An EMPTY ARRAY IS
   *  LEGAL — a pure widening save archives nothing. Core must NEVER derive
   *  this by set-difference over `folderRoots` — on the real production Drive
   *  account that archives 314 of 316 live rows, whose stamps `hashSkip` froze
   *  at whatever folder they were last emitted under.
   *
   *  **C-46/D2 — this doc block used to specify the empty array as "what
   *  Drive returns whenever the catch-all is retained", and that
   *  specification is the defect.** A retained My Drive is not an ancestor of
   *  a shared-with-me or shared-drive root, so "catch-all retained" does not
   *  imply "nothing left scope". A removed root that a retained one genuinely
   *  covers goes in `reattributeScopeRoots`; staying silent about it freezes
   *  a stale stamp that no later save can match (C-46/D3). */
  archiveScopeRootIds: string[];
  /** C-46/D5. Removed roots whose live documents stay in scope under a
   *  RETAINED root: `scope_root_id` is re-stamped `from` -> `to` inside this
   *  same transaction, BEFORE the archive step, and no `changes` row is
   *  written (scope attribution is not user-visible content and must not
   *  churn the feed).
   *
   *  REQUIRED, may be empty — the same reasoning as `archiveScopeRootIds`
   *  being required: a source that has nothing to re-attribute says `[]` out
   *  loud, and a caller cannot drop the field by accident.
   *
   *  `to` is NOT validated against the new `folderRoots`: core does not
   *  derive containment (R8/A-1), so it has no standing to second-guess the
   *  source's claim. The one check is the contradiction guard.
   *
   *  `applyFolderScope` THROWS when any `from` also appears in
   *  `archiveScopeRootIds`. That is a contradictory instruction — the source
   *  has decided the same root both leaves scope and does not — and picking
   *  an order would silently apply one of two opposite outcomes. It is a
   *  source bug and must be loud. */
  reattributeScopeRoots: Array<{ from: string; to: string }>;
  /** Per-document archival (spec §5.1), applied after the stamp archive in
   *  the same transaction. REQUIRED, may be empty — the engine coerces the
   *  wire's optional field, as with `reattributeScopeRoots`. */
  archiveRefs: ExternalRef[];
  /* DELIBERATELY NO `archiveNullScoped` (DECISIONS C-34). A source may still
   * ASK for the NULL-attribution repair — the flag is in the frozen
   * `FolderScopeUpdate` and both cloud connectors send it — but core does not
   * act on it in this train, and the refusal lives HERE, in the type, rather
   * than in a `false` somewhere in the engine: with no parameter to forward,
   * re-arming it is a TS2353 at the call site instead of a one-word edit that
   * silently re-opens multi-document loss on Google Drive and OneDrive at
   * once. What must exist before it returns is spelled out above
   * `FOLDER_SCOPE_OUT`. */
  /** `JSON.stringify(account.config)` as the flow read it. Compared INSIDE
   *  the transaction; if the stored config has moved, nothing is written. */
  expectedConfigJson: string;
}

/** Counts only. See applyFolderScope. */
export interface FolderScopeResult {
  archived: number;
  /** Live rows whose `scope_root_id` this save re-stamped (C-46/D5). */
  reattributed: number;
  remaining: number;
  stale: boolean;
}

/** DECISIONS R1 + amendment A-2: CORE owns the legacy config mirror, in
 *  exactly two places — the v3 migration and `applyFolderScope`. Connectors
 *  return canonical-only config and are simply silent about `roots`/`paths`;
 *  core adds them back, and REPLACES whatever stale mirror came through.
 *
 *  It has to exist because the installed Marketplace connectors (gdocs 2.1.6,
 *  onedrive 2.0.5) ship through the in-app Marketplace and do NOT auto-update.
 *  gdocs reading a config with no `roots` falls through `rootsConfig` to its
 *  default — all of My Drive — and its `reconcile()` then archives every
 *  document not reachable from there. The mass-archive breaker only fires
 *  above BOTH 100 docs and a 0.5 ratio, so a smaller shared-root corpus is
 *  gutted silently.
 *
 *  Shape is byte-identical to the v3 migration's (schema.ts, pass 1a). The
 *  two writers are pinned in sync by the cross-pin test in
 *  __tests__/write-tx.test.ts (DECISIONS R1 / C-15), which runs the REAL v3
 *  migration and feeds its own `folderRoots` back through this function.
 *  Change one derivation and that test fails.
 *
 *  TODO(folder-scope-train-2): drop the legacy roots/paths mirror once gdocs
 *  and onedrive read `folderRoots`.
 */
export function withLegacyMirror(
  source: string,
  config: Record<string, unknown>,
): Record<string, unknown> {
  const raw = config.folderRoots;
  if (!Array.isArray(raw)) return config; // not a folder-scoped config
  const roots = raw as Array<{ id: string; name: string }>;
  if (source === 'local-folder') {
    return { ...config, paths: roots.map((r) => r.id) };
  }
  if (source === 'google-docs' || source === 'onedrive') {
    return {
      ...config,
      roots: roots.map((r) => ({ rootFolderId: r.id, rootName: r.name })),
    };
  }
  return config; // no legacy reader on this source — nothing to mirror
}

/** #135: the store's account writers, run as ONE synchronous transaction on
 *  the writer connection so the last-published mark lands in the same JS
 *  turn as the COMMIT. */
export type AccountWriteOp =
  | {
      op: 'create';
      source: string;
      identifier: string;
      config?: Record<string, unknown>;
      status?: SyncStatus;
      cadence?: Cadence;
    }
  | { op: 'getOrCreate'; source: string; identifier: string }
  | { op: 'cadence'; id: AccountId; cadence: Cadence | null }
  | { op: 'config'; id: AccountId; config: Record<string, unknown> }
  | { op: 'option'; id: AccountId; key: string; value: boolean }
  | {
      op: 'status';
      id: AccountId;
      status?: SyncStatus;
      error?: string | null;
      errorScope?: ErrorScope;
    };

/** `logged`: the transaction appended an `account` change. */
export interface AccountWriteResult {
  id: AccountId;
  logged: boolean;
}

/** What one commit did. `logged`: the transaction appended at least one
 *  `changes` row (documents, archives, account, purge, accountRemoved). The
 *  store wakes feeds only then (#135). */
export interface CommitResult {
  seq: Seq;
  logged: boolean;
}

/** Spec §0: keyset pages of this many deferred rows, one writer call each. */
export const LEDGER_REKEY_PAGE = 5_000;

/** One page of the re-key repair. `done` ⇒ `meta.ledgerRekeyed` is set. */
export interface RekeyPageResult {
  done: boolean;
  scanned: number;
}

/** One account of an offer, encrypted and classified on main (spec 7.7). */
export interface ImportSourceEntry {
  source: string;
  identifier: string;
  config: string;
  cadence: string | null;
  /** Already encrypted with the strict encrypt; null for a row with no login. */
  blob: Uint8Array | null;
  ownerDeviceId: string | null;
  /** The source's identifier names the provider's account (audited list). */
  stable: boolean;
  /** Its connector is registered on this device. */
  installed: boolean;
}

/** One login from the leader: `blob` is already encrypted with this device's
 *  keystore, or empty for a removed login. */
export interface ImportSecretEntry {
  accountId: string;
  epoch: number;
  n: number;
  blob: Buffer;
}

export interface ImportSourcesInput {
  offerId: string;
  /** The offering device; its first 8 characters suffix an unstable match. */
  from: string;
  entries: ImportSourceEntry[];
}

export interface ImportSourcesResult {
  created: string[];
  existing: string[];
  needsConnector: string[];
  /** Names for `needsConnector`, so the joining device can say what to install.
   *  Absent when there are none. */
  needsConnectorSources?: { source: string; identifier: string }[];
}

export interface WriteTx {
  commit(batch: CommitBatch): CommitResult;
  /** Multi-device sync, step 1: take an offer of accounts and logins in ONE
   *  transaction with the `sync_offers` row (alpha-cent spec 7.7). */
  importSources(input: ImportSourcesInput): ImportSourcesResult;
  /** Multi-device sync, step 2: versioned logins from the leader, in ONE
   *  transaction. Follower only; the one write a follower makes to the vault
   *  besides its own. */
  importSecrets(entries: ImportSecretEntry[]): { applied: number };
  /** Multi-device sync: apply one validated stage from the master, rows and
   *  cursor in ONE transaction (alpha-cent spec 7.4). Throws SyncStageInvalid
   *  before touching anything if the stage is bad. */
  applyDelta(stagePath: string): {
    applied: number;
    target: SyncCursor;
    tables: string[];
    /** The `user_prefs` keys the delta upserted or deleted. */
    prefKeys: string[];
  };
  accountWrite(op: AccountWriteOp): AccountWriteResult;
  /** Start a pass: drop whatever the previous one staged for this account. */
  reconcileBegin(accountId: string): void;
  /** Stage one bounded slice of the connector's listing. */
  reconcileStage(accountId: string, refs: ExternalRef[]): void;
  /** Count the anti-join. Returns scalars — never the refs themselves. */
  reconcileDiff(
    accountId: string,
    startSeq: Seq,
    countMissing?: boolean,
  ): ReconcileCounts;
  /** ONE archive transaction for up to `limit` roots and their descendants
   *  (#147 §4). Fewer selected roots ends the pass. A DB-worker respawn
   *  mid-pass surfaces as ReconcileStagingLost, never a partial archive. */
  reconcileArchiveChunk(
    accountId: string,
    startSeq: Seq,
    limit?: number,
  ): { archived: number; done: boolean };
  /** End a pass without archiving (refused, aborted, or nothing to do). */
  reconcileEnd(accountId: string): void;
  /** ONE transaction: config + cursor + archival of the roots the SOURCE
   *  reported as leaving scope + one `changes` row per archived document.
   *  Returns COUNTS ONLY — never row sets. */
  applyFolderScope(input: FolderScopeInput): FolderScopeResult;
  /** #59 §0 — ONE page of the re-key repair, in ONE transaction: every
   *  `deferred` row of the current consumer past `meta.ledgerRekeyCursor`
   *  whose seq no document carries is re-keyed to the document's current
   *  seq (or dropped), then the cursor is persisted. The last page sets
   *  `meta.ledgerRekeyed`. */
  rekeyLedgerPage(limit: number): RekeyPageResult;
}

/**
 * The corpus write primitive, hosted on the RAW better-sqlite3 connection.
 * In-process (tests, stdio) this runs directly on the main store's handle;
 * worker-backed this is registered as the `commit` procedure and runs inside
 * the DB worker thread (see db/worker-entry.ts) — either way its statements are
 * synchronous and wrapped in ONE `conn.transaction()`.
 *
 * It CANNOT be a static `AppDb.batch()`: `reconcileParents` re-reads documents
 * written earlier in the SAME transaction (read-your-own-writes), so the whole
 * procedure is relocated verbatim rather than flattened.
 */
export function createWriteTx(
  conn: BetterSqlite3.Database,
  deps: WriteTxDeps,
): WriteTx {
  // ── low-level helpers (all run inside the caller's transaction) ──────────

  // #135: when each account's last `account` change COMMITTED (ms on the
  // deps.now() clock). In memory on purpose: `changes` has no (kind, ref_id)
  // index, so asking it would scan the whole log. A missing entry (cold
  // start, DB-worker respawn) reads as "long ago".
  const accountPublishedAt = new Map<string, number>();
  const markPublished = (accountId: string, at: string): void => {
    accountPublishedAt.set(accountId, Date.parse(at));
  };
  // `account` appends of the transaction in flight; marked only after it
  // returned (see `publishing`).
  const accountAppends: Array<[string, string]> = [];
  // Rows appended by the commit in flight; reset by `commit` below (#135).
  let appended = 0;
  const appendChange = (kind: Change['kind'], refId: string): Seq => {
    const at = deps.now();
    const r = conn
      .prepare(`INSERT INTO changes(kind, ref_id, at) VALUES(?, ?, ?)`)
      .run(kind, refId, at);
    appended += 1;
    if (kind === 'account') accountAppends.push([refId, at]);
    return Number(r.lastInsertRowid);
  };
  /** Wrap a SYNCHRONOUS transaction function: mark what it appended right
   *  after it returned, in the same JS turn as its COMMIT. A rollback throws
   *  first, so nothing is marked; with no await in between, no other call
   *  can interleave. */
  const publishing =
    <A extends unknown[], R>(fn: (...args: A) => R) =>
    (...args: A): R => {
      accountAppends.length = 0;
      try {
        const r = fn(...args);
        for (const [id, at] of accountAppends) markPublished(id, at);
        return r;
      } finally {
        accountAppends.length = 0;
      }
    };

  const getAccountRow = (id: string): AccountRow | undefined =>
    conn.prepare(`SELECT * FROM accounts WHERE id = ?`).get(id) as
      | AccountRow
      | undefined;

  const findDocRow = (
    accountId: string,
    externalId: string,
    type: string,
  ): DocRow | undefined =>
    conn
      .prepare(
        `SELECT * FROM documents WHERE account_id = ? AND external_id = ? AND type = ?`,
      )
      .get(accountId, externalId, type) as DocRow | undefined;

  // Search-index rows (documents_fts AND documents_tri) are rowid-pinned to
  // their document's rowid (schema v2/v3): deletes and replacements are
  // rowid-equality lookups instead of full virtual-table scans on the
  // UNINDEXED doc_id. Both callers write the documents row before touching
  // the index, so the subselect always resolves.
  const ftsDelete = (docId: string): void => {
    for (const table of ['documents_fts', 'documents_tri']) {
      conn
        .prepare(
          `DELETE FROM ${table}
          WHERE rowid = (SELECT rowid FROM documents WHERE id = ?)`,
        )
        .run(docId);
    }
  };

  /** Insert-only index write for a brand-new document — its id was minted in
   *  this transaction, so there is nothing to delete first. Stem columns are
   *  built with the document's just-detected languages; the trigram body is
   *  the raw title + markdown. */
  const ftsInsert = (
    docId: string,
    title: string | null,
    markdown: string | null,
    languages: string[],
  ): void => {
    const t = title ?? '';
    const m = markdown ?? '';
    conn
      .prepare(
        `INSERT INTO documents_fts(rowid, doc_id, title, markdown, title_stem, markdown_stem)
        VALUES((SELECT rowid FROM documents WHERE id = ?), ?, ?, ?, ?, ?)`,
      )
      .run(
        docId,
        docId,
        t,
        m,
        buildStemView(t, languages),
        buildStemView(m, languages),
      );
    conn
      .prepare(
        `INSERT INTO documents_tri(rowid, doc_id, body)
        VALUES((SELECT rowid FROM documents WHERE id = ?), ?, ?)`,
      )
      .run(docId, docId, `${t}\n${m}`.trim());
  };

  const ftsUpsert = (
    docId: string,
    title: string | null,
    markdown: string | null,
    languages: string[],
  ): void => {
    ftsDelete(docId);
    ftsInsert(docId, title, markdown, languages);
  };

  /** Upsert one document; returns its seq, or null when nothing changed. */
  const upsertDocument = (
    accountId: string,
    input: DocumentInput,
  ): Seq | null => {
    const hash = contentHash(input);
    const existing = findDocRow(accountId, input.externalId, input.type);
    if (
      existing &&
      existing.content_hash === hash &&
      existing.archived_at === null
    ) {
      return null; // unchanged — no feed churn
    }
    let parentId: string | null = null;
    if (input.parent) {
      const parent = findDocRow(
        accountId,
        input.parent.externalId,
        input.parent.type,
      );
      parentId = parent?.id ?? null;
    }
    const text = `${input.title ?? ''}\n${input.markdown ?? ''}`.trim();
    const languages = text ? deps.detectLanguages(text) : [];
    const ts = deps.now();
    if (existing) {
      const seq = appendChange('document', existing.id);
      conn
        .prepare(
          `UPDATE documents SET title=?, markdown=?, url=?, metadata=?, created_at=?,
           parent_id=?, content_hash=?, seq=?, archived_at=NULL, languages=?, updated_at=?,
           scope_root_id=COALESCE(?, scope_root_id)
         WHERE id=?`,
        )
        .run(
          input.title,
          input.markdown,
          input.url ?? null,
          JSON.stringify(input.metadata),
          input.createdAt,
          parentId,
          hash,
          seq,
          JSON.stringify(languages),
          ts,
          input.scopeRootId ?? null,
          existing.id,
        );
      ftsUpsert(existing.id, input.title, input.markdown, languages);
      return seq;
    }
    const id = hashedId<'document'>('document', [
      accountId,
      input.externalId,
      input.type,
    ]);
    const seq = appendChange('document', id);
    conn
      .prepare(
        `INSERT INTO documents(id, account_id, external_id, type, title, markdown, url,
         metadata, created_at, parent_id, content_hash, seq, ingest_seq, archived_at,
         languages, ingested_at, updated_at, scope_root_id)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
      )
      .run(
        id,
        accountId,
        input.externalId,
        input.type,
        input.title,
        input.markdown,
        input.url ?? null,
        JSON.stringify(input.metadata),
        input.createdAt,
        parentId,
        hash,
        seq,
        seq,
        JSON.stringify(languages),
        ts,
        ts,
        input.scopeRootId ?? null,
      );
    ftsInsert(id, input.title, input.markdown, languages);
    return seq;
  };

  /** Re-resolve each child's parent_id from refs, appending a change only
   *  when it moves (content_hash excludes parent). Shared by the batch's own
   *  DocumentInput.parent refs and by an account commit's `relink` pairs. */
  const relinkPairs = (
    accountId: string,
    pairs: Array<{ child: ExternalRef; parent: ExternalRef }>,
  ): Seq | null => {
    let last: Seq | null = null;
    for (const { child: c, parent: p } of pairs) {
      const child = findDocRow(accountId, c.externalId, c.type);
      if (!child) continue; // upserted above; absence means a prior step rejected it
      const parent = findDocRow(accountId, p.externalId, p.type);
      const parentId = parent?.id ?? null;
      if (child.parent_id !== parentId) {
        const seq = appendChange('document', child.id);
        conn
          .prepare(
            `UPDATE documents SET parent_id=?, seq=?, updated_at=? WHERE id=?`,
          )
          .run(parentId, seq, deps.now(), child.id);
        last = seq;
      }
    }
    return last;
  };

  /** Second pass over a batch, run AFTER every document in it has been
   *  upserted: `upsertDocument`'s parent resolution only sees rows already
   *  written earlier IN THIS TRANSACTION, so a child that arrives before its
   *  parent within the same batch resolves to parentId=null. And a doc whose
   *  content didn't change is skipped by upsertDocument entirely — its
   *  content_hash deliberately excludes parent (see contentHash), so a
   *  reparent with no other edits would otherwise never be seen. Re-resolving
   *  here against the batch's own DocumentInput.parent refs fixes both,
   *  without touching content_hash. */
  const reconcileParents = (
    accountId: string,
    documents: DocumentInput[],
  ): Seq | null =>
    relinkPairs(
      accountId,
      documents.flatMap((d) =>
        d.parent
          ? [
              {
                child: { externalId: d.externalId, type: d.type },
                parent: d.parent,
              },
            ]
          : [],
      ),
    );

  const changeHead = conn
    .prepare(`SELECT COALESCE(MAX(seq), 0) FROM changes`)
    .pluck();
  const appendTreeArchiveChanges = conn.prepare(
    `WITH RECURSIVE tree(id) AS (
       SELECT value FROM json_each(@roots)
       UNION
       SELECT child.id FROM tree
         JOIN documents child INDEXED BY idx_documents_parent ON child.parent_id = tree.id
        WHERE child.account_id = @accountId
     )
     INSERT INTO changes(kind, ref_id, at)
     SELECT 'document', d.id, @at
       FROM tree CROSS JOIN documents d ON d.id = tree.id
      WHERE d.account_id = @accountId AND d.archived_at IS NULL`,
  );
  const applyTreeArchiveChanges = conn.prepare(
    `UPDATE documents AS d SET archived_at = c.at, seq = c.seq, updated_at = c.at
      FROM changes c WHERE c.seq > ? AND c.kind = 'document' AND d.id = c.ref_id`,
  );
  const archiveRefId = conn
    .prepare(
      `SELECT id FROM documents WHERE account_id = ? AND external_id = ? AND type = ?`,
    )
    .pluck();

  // Traverse already archived rows to reach live descendants left by older
  // versions. UNION visits each id once, including cycles and overlapping
  // roots. SQLite keeps the traversal and change log off the JS heap.
  const archiveTrees = (accountId: string, roots: string[]) => {
    if (roots.length === 0) return null;
    const before = changeHead.get() as Seq;
    const result = appendTreeArchiveChanges.run({
      roots: JSON.stringify(roots),
      accountId,
      at: deps.now(),
    });
    if (result.changes === 0) return null;
    // Both statements run inside the caller's transaction. The new feed
    // range contains exactly the rows this cascade just appended.
    applyTreeArchiveChanges.run(before);
    appended += result.changes;
    return {
      after: before,
      through: Number(result.lastInsertRowid),
      count: result.changes,
    };
  };

  const archiveByRefs = (accountId: string, refs: ExternalRef[]) =>
    archiveTrees(
      accountId,
      refs.flatMap((ref) => {
        const id = archiveRefId.get(accountId, ref.externalId, ref.type) as
          | string
          | undefined;
        return id === undefined ? [] : [id];
      }),
    );

  // ── the write primitive ───────────────────────────────────────────────────

  // #135: the store's account writers (formerly db.batch in store.ts). Same
  // SQL as before; `appendChange` records the account append for `publishing`.
  // Spec §3.3: `config.options` belongs to the `option` op alone. Every
  // wholesale config write keeps the row's current options (read in THIS
  // transaction) and drops whatever `options` the caller sent, so neither a
  // connector's connect/manageFolders result nor an engine caller can set or
  // reset them. A non-object stored value counts as none.
  const keepOptions = (
    rowConfigJson: string | undefined,
    next: Record<string, unknown>,
  ): Record<string, unknown> => {
    const { options: _dropped, ...rest } = next;
    let row: unknown;
    try {
      row = rowConfigJson
        ? (JSON.parse(rowConfigJson) as Record<string, unknown>).options
        : undefined;
    } catch {
      row = undefined;
    }
    return isPlainObject(row) ? { ...rest, options: row } : rest;
  };
  const configById = (id: AccountId): string | undefined =>
    (
      conn.prepare(`SELECT config FROM accounts WHERE id = ?`).get(id) as
        | { config: string }
        | undefined
    )?.config;

  const importSourcesTx = conn.transaction(
    (i: ImportSourcesInput): ImportSourcesResult => {
      const suffix = i.from.slice(0, 8);
      const repeat = !!conn
        .prepare(`SELECT 1 FROM sync_offers WHERE offer_id = ?`)
        .get(i.offerId);
      if (!repeat) {
        conn
          .prepare(`INSERT INTO sync_offers(offer_id, at) VALUES(?, ?)`)
          .run(i.offerId, deps.now());
      }
      const find = conn.prepare(
        `SELECT id, status FROM accounts WHERE source = ? AND identifier = ?`,
      );
      const insert = conn.prepare(
        `INSERT INTO accounts(id, source, identifier, config, status, last_error,
                              cadence, created_at, owner_device_id)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(source, identifier) DO NOTHING
         RETURNING id`,
      );
      const vault = conn.prepare(
        `INSERT INTO vault(account_id, blob, epoch, n) VALUES(?, ?, ${STAMP_EPOCH}, ${STAMP_N})
         ON CONFLICT(account_id) DO NOTHING`,
      );
      const out: ImportSourcesResult = {
        created: [],
        existing: [],
        needsConnector: [],
      };
      let current: { source: string; identifier: string } | null = null;
      const lacking = (id: string): void => {
        out.needsConnector.push(id);
        if (current) (out.needsConnectorSources ??= []).push(current);
      };
      const seen = (row: { id: string; status: string }) => {
        out.existing.push(row.id);
        if (row.status === 'needs-connector') lacking(row.id);
      };
      for (const e of i.entries) {
        current = { source: e.source, identifier: e.identifier };
        const owned = e.ownerDeviceId !== null;
        // A display name can collide between two workspaces, so an unstable
        // match is a separate account under a suffixed identifier, which is
        // the same on every retry. A stable one is the same account.
        const plain = find.get(e.source, e.identifier) as
          | { id: string; status: string }
          | undefined;
        let { identifier } = e;
        if (!owned && !e.stable) {
          // Always suffixed, not only on a collision: a display name can
          // match another workspace by chance, and the suffixed name is the
          // same on every retry.
          identifier = `${e.identifier}#${suffix}`;
          const suffixed = find.get(e.source, identifier) as
            | { id: string; status: string }
            | undefined;
          if (suffixed) {
            seen(suffixed);
            continue;
          }
        } else if (plain) {
          seen(plain);
          continue;
        }
        if (repeat) continue;
        const status = owned
          ? 'paused'
          : e.installed
            ? 'connecting'
            : 'needs-connector';
        const row = insert.get(
          hashedId<'account'>('account', [e.source, identifier]),
          e.source,
          identifier,
          e.config,
          status,
          owned ? `Owned by ${(e.ownerDeviceId as string).slice(0, 8)}` : null,
          e.cadence,
          deps.now(),
          e.ownerDeviceId,
        ) as { id: string } | undefined;
        if (!row) {
          const raced = find.get(e.source, identifier) as {
            id: string;
            status: string;
          };
          seen(raced);
          continue;
        }
        appendChange('account', row.id);
        if (e.blob) vault.run(row.id, Buffer.from(e.blob));
        out.created.push(row.id);
        if (status === 'needs-connector') lacking(row.id);
      }
      return out;
    },
  );

  // Step 3: once this device has an id, a device-owned account made here is
  // named `<identifier>#<device8>` and owned by it, so UNIQUE(source,
  // identifier) holds across devices and no bare identifier reaches a copied
  // table. An identifier that already carries the suffix is left alone.
  const ownDevice = conn.prepare(`SELECT device_id FROM sync_state`);
  const ownedName = (
    source: string,
    identifier: string,
  ): { identifier: string; owner: string | null } => {
    if (!isDeviceOwned(source)) return { identifier, owner: null };
    const me = (ownDevice.get() as { device_id: string | null } | undefined)
      ?.device_id;
    if (!me) return { identifier, owner: null };
    const tail = `#${deviceSuffix(me)}`;
    return {
      identifier: identifier.endsWith(tail) ? identifier : identifier + tail,
      owner: me,
    };
  };

  const accountWriteTx = conn.transaction(
    (w: AccountWriteOp): AccountWriteResult => {
      switch (w.op) {
        case 'create': {
          const named = ownedName(w.source, w.identifier);
          const nw = { ...w, identifier: named.identifier };
          const prior = conn
            .prepare(
              `SELECT config FROM accounts WHERE source = ? AND identifier = ?`,
            )
            .get(nw.source, nw.identifier) as { config: string } | undefined;
          const row = conn
            .prepare(
              `INSERT INTO accounts(id, source, identifier, config, status, cadence, created_at, owner_device_id)
               VALUES(?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(source, identifier) DO UPDATE SET
                 config = excluded.config,
                 status = excluded.status
               RETURNING id`,
            )
            .get(
              hashedId<'account'>('account', [nw.source, nw.identifier]),
              nw.source,
              nw.identifier,
              JSON.stringify(keepOptions(prior?.config, nw.config ?? {})),
              nw.status ?? 'connecting',
              nw.cadence ? JSON.stringify(nw.cadence) : null,
              deps.now(),
              named.owner,
            ) as { id: AccountId };
          appendChange('account', row.id);
          return { id: row.id, logged: true };
        }
        case 'getOrCreate': {
          const named = ownedName(w.source, w.identifier);
          const nw = { ...w, identifier: named.identifier };
          const found = conn
            .prepare(
              `SELECT id FROM accounts WHERE source = ? AND identifier = ?`,
            )
            .get(nw.source, nw.identifier) as { id: AccountId } | undefined;
          if (found) return { id: found.id, logged: false };
          const id = hashedId<'account'>('account', [nw.source, nw.identifier]);
          conn
            .prepare(
              `INSERT INTO accounts(id, source, identifier, config, status, created_at, owner_device_id)
               VALUES(?, ?, ?, '{}', 'live', ?, ?)`,
            )
            .run(id, nw.source, nw.identifier, deps.now(), named.owner);
          appendChange('account', id);
          return { id, logged: true };
        }
        case 'cadence': {
          // #135: log only when the stored value changes; the UPDATE has no
          // unconditional column, so `changes` is exact.
          const value = w.cadence ? JSON.stringify(w.cadence) : null;
          const r = conn
            .prepare(
              `UPDATE accounts SET cadence = ? WHERE id = ? AND cadence IS NOT ?`,
            )
            .run(value, w.id, value);
          if (r.changes === 0) return { id: w.id, logged: false };
          appendChange('account', w.id);
          return { id: w.id, logged: true };
        }
        case 'config': {
          // #135: same idiom as cadence.
          const value = JSON.stringify(keepOptions(configById(w.id), w.config));
          const r = conn
            .prepare(
              `UPDATE accounts SET config = ?, full_pass_at = NULL WHERE id = ? AND config IS NOT ?`,
            )
            .run(value, w.id, value);
          if (r.changes === 0) return { id: w.id, logged: false };
          appendChange('account', w.id);
          return { id: w.id, logged: true };
        }
        case 'option': {
          // Read-modify-write inside the account transaction: atomic against
          // every other account write (one DB worker, one tx at a time).
          const raw = configById(w.id);
          if (raw === undefined) return { id: w.id, logged: false };
          const cfg = JSON.parse(raw) as Record<string, unknown>;
          const options = isPlainObject(cfg.options) ? cfg.options : {};
          const value = JSON.stringify({
            ...cfg,
            options: { ...options, [w.key]: w.value },
          });
          const r = conn
            .prepare(
              `UPDATE accounts SET config = ?, full_pass_at = NULL WHERE id = ? AND config IS NOT ?`,
            )
            .run(value, w.id, value);
          if (r.changes === 0) return { id: w.id, logged: false };
          appendChange('account', w.id);
          return { id: w.id, logged: true };
        }
        case 'status': {
          // Write and log only when status or last_error actually differs
          // (unchanged semantics of the former setAccountStatus batch).
          const lastError = lastErrorAssignment(w.error, w.errorScope);
          const status = w.status ?? null;
          const r = conn
            .prepare(
              `UPDATE accounts SET status = COALESCE(?, status),
                 ${lastError.sql}
               WHERE id = ?
                 AND (COALESCE(?, status) IS NOT status
                   OR (${lastError.expr}) IS NOT last_error)`,
            )
            .run(
              status,
              ...lastError.params,
              w.id,
              status,
              ...lastError.params,
            );
          if (r.changes === 0) return { id: w.id, logged: false };
          appendChange('account', w.id);
          return { id: w.id, logged: true };
        }
        default:
          throw new Error(
            `unknown account write: ${String((w as { op: unknown }).op)}`,
          );
      }
    },
  );

  const writeCommit = (
    batch: CommitBatch,
    recordArchive?: (range: ArchiveRange) => void,
  ): Seq => {
    let last = changeHead.get() as Seq;

    if ('consumer' in batch) {
      // Consumer-cursor contract (#147 §4): no cursor ⇒ no statement against
      // `consumers`. A bounded mid-batch flush or a re-drive must never
      // rewrite (and so possibly rewind) a cursor the live tail advanced.
      if (batch.cursor !== undefined)
        conn
          .prepare(
            `INSERT INTO consumers(name, cursor) VALUES(?, ?)
         ON CONFLICT(name) DO UPDATE SET cursor = excluded.cursor`,
          )
          .run(batch.consumer, batch.cursor);
      // #59 §3a: seeding progress, atomically with the page's outputs. Its own
      // statement on its own row — never the consumer cursor upsert above.
      // UPDATE only: a finished (deleted) seed row is never revived.
      if (batch.seedCursor !== undefined)
        conn
          .prepare(`UPDATE consumers SET cursor = ? WHERE name = ?`)
          .run(batch.seedCursor, seedConsumerName(batch.consumer));
      // #59 §3a: the page's ledger outcomes, in the same transaction as its
      // outputs and seed progress (same upsert as store.ledgerRecordMany).
      if (batch.ledger?.length) {
        const ts = deps.now();
        const upsert = conn.prepare(
          `INSERT INTO work_ledger(consumer, seq, attempts, outcome, updated_at)
           VALUES(?, ?, ?, ?, ?)
           ON CONFLICT(consumer, seq) DO UPDATE
             SET attempts = excluded.attempts, outcome = excluded.outcome,
                 updated_at = excluded.updated_at`,
        );
        for (const e of batch.ledger)
          upsert.run(batch.consumer, e.seq, e.attempts, e.outcome, ts);
      }
      if (batch.clearAttempts?.length) {
        const del = conn.prepare(
          `DELETE FROM work_attempts WHERE consumer = ? AND doc_id = ?`,
        );
        for (const id of batch.clearAttempts) del.run(batch.consumer, id);
      }
      if (batch.documents?.length) {
        // Worker emissions land under the worker's synthetic account,
        // atomically with its cursor.
        const synthetic = getOrCreateAccountTx('worker', batch.consumer);
        for (const doc of batch.documents) {
          const seq = upsertDocument(synthetic.id, doc);
          if (seq !== null) last = seq;
        }
        const reconciled = reconcileParents(synthetic.id, batch.documents);
        if (reconciled !== null) last = reconciled;
      }
      if (batch.enrich?.length) {
        for (const e of batch.enrich) {
          const row = conn
            .prepare(`SELECT * FROM documents WHERE id = ?`)
            .get(e.documentId) as DocRow | undefined;
          if (!row) continue; // purged since the worker read it — enrich is best-effort
          const seq = appendChange('document', row.id);
          const metadata = e.metadata
            ? JSON.stringify({
                ...(JSON.parse(row.metadata) as Record<string, unknown>),
                ...e.metadata,
              })
            : row.metadata;
          if (e.markdown === undefined) {
            // Metadata-only write-back: body, FTS and languages stay as-is.
            conn
              .prepare(
                `UPDATE documents SET metadata=?, seq=?, updated_at=? WHERE id=?`,
              )
              .run(metadata, seq, deps.now(), row.id);
            last = seq;
            continue;
          }
          const text = `${row.title ?? ''}\n${e.markdown}`.trim();
          const languages = text ? deps.detectLanguages(text) : [];
          conn
            .prepare(
              `UPDATE documents SET markdown=?, metadata=?, seq=?, languages=?, updated_at=? WHERE id=?`,
            )
            .run(
              e.markdown,
              metadata,
              seq,
              JSON.stringify(languages),
              deps.now(),
              row.id,
            );
          ftsUpsert(row.id, row.title, e.markdown, languages);
          last = seq;
        }
      }
      return last;
    }

    if ('removeAccount' in batch) {
      const acc = getAccountRow(batch.removeAccount);
      if (!acc) return last;
      // One statement, one pass, by pinned rowid (schema v2) — doc_id is
      // UNINDEXED, so even a single set-based DELETE on it would still scan
      // the whole FTS table (the whole cascade runs synchronously in the DB
      // worker, stalling every queued read until it finishes).
      conn
        .prepare(
          `DELETE FROM documents_fts
          WHERE rowid IN (SELECT rowid FROM documents WHERE account_id = ?)`,
        )
        .run(acc.id);
      conn
        .prepare(
          `DELETE FROM documents_tri
          WHERE rowid IN (SELECT rowid FROM documents WHERE account_id = ?)`,
        )
        .run(acc.id);
      conn.prepare(`DELETE FROM documents WHERE account_id = ?`).run(acc.id);
      conn.prepare(`DELETE FROM vault WHERE account_id = ?`).run(acc.id);
      conn.prepare(`DELETE FROM accounts WHERE id = ?`).run(acc.id);
      last = appendChange('accountRemoved', acc.id);
      return last;
    }

    if ('renameAccount' in batch) {
      const { id, identifier } = batch.renameAccount;
      // A pause that only meant "another device runs this": an offer's import
      // (`Owned by …`) or an owner's forwarded batch (owned.ts: paused, no
      // error, owned by someone else). The SET reads pre-update values.
      const OWNER_PAUSE = `status = 'paused' AND (last_error LIKE 'Owned by %'
          OR (last_error IS NULL AND owner_device_id IS NOT NULL
              AND owner_device_id IS NOT (SELECT device_id FROM sync_state)))`;
      const r = conn
        .prepare(
          `UPDATE accounts SET identifier = ?, owner_device_id = NULL, cursor = NULL, full_pass_at = NULL,
              status = CASE WHEN ${OWNER_PAUSE} THEN 'connecting' ELSE status END,
              last_error = CASE WHEN ${OWNER_PAUSE} THEN NULL ELSE last_error END
            WHERE id = ?
              AND NOT EXISTS (SELECT 1 FROM accounts o
                               WHERE o.source = accounts.source AND o.identifier = ? AND o.id <> accounts.id)`,
        )
        .run(identifier, id, identifier);
      if (r.changes > 0) last = appendChange('account', id);
      return last;
    }

    if ('purgeArchived' in batch) {
      const rows = conn
        .prepare(
          `SELECT id FROM documents WHERE archived_at IS NOT NULL AND archived_at < ?`,
        )
        .all(batch.purgeArchived.before) as Array<{ id: string }>;
      // One set-based FTS delete (same shape as removeAccount) BEFORE the
      // document rows go away — the rowid subselect resolves nothing after.
      conn
        .prepare(
          `DELETE FROM documents_fts
          WHERE rowid IN (SELECT rowid FROM documents
                          WHERE archived_at IS NOT NULL AND archived_at < ?)`,
        )
        .run(batch.purgeArchived.before);
      conn
        .prepare(
          `DELETE FROM documents_tri
          WHERE rowid IN (SELECT rowid FROM documents
                          WHERE archived_at IS NOT NULL AND archived_at < ?)`,
        )
        .run(batch.purgeArchived.before);
      for (const { id } of rows) {
        conn.prepare(`DELETE FROM documents WHERE id = ?`).run(id);
        last = appendChange('purge', id);
      }
      return last;
    }

    const acc = getAccountRow(batch.account);
    if (!acc) throw new Error(`commit: unknown account ${batch.account}`);
    // R5's warn-never-throw. Gated TWICE on purpose:
    //  · on the ACCOUNT being folder-scoped, so non-folder-scoped sources —
    //    which never set scopeRootId — do not warn on every document;
    //  · on a row having actually been WRITTEN (`seq !== null`), because
    //    upsertDocument short-circuits an unchanged live row. Without this
    //    second gate a local-folder re-walk, or a train-1 gdocs/onedrive
    //    account re-emitting its whole corpus with no scopeRootId, would warn
    //    once per file per walk. There is deliberately no `throw` on this
    //    path at all: see DECISIONS R5.
    // The message says "not stamped by this commit", NOT "storing NULL":
    // under C-13's COALESCE the UPDATE branch PRESERVES an existing stamp, so
    // "storing NULL" would be false on every train-1 re-pull of a migrated
    // row. It is true on both branches as worded.
    // console.warn is the in-store idiom for a non-fatal, no-logSink case
    // (schema.ts:80, :366), and it reaches the main process's stderr from
    // inside the DB worker — worker-client.ts:62-65 spawns the Worker without
    // `stderr: true`, so node's default piping to the parent is in force.
    const scoped = isFolderScopedAccount(acc);
    for (const doc of batch.documents) {
      const seq = upsertDocument(acc.id, doc);
      if (seq === null) continue; // unchanged live row — nothing was written
      last = seq;
      if (scoped && doc.scopeRootId === undefined) {
        console.warn(
          'commit: no resolvable folder root — scope_root_id not stamped by this commit',
          {
            accountId: acc.id,
            source: acc.source,
            externalId: doc.externalId,
          },
        );
      }
    }
    const reconciled = reconcileParents(acc.id, batch.documents);
    if (reconciled !== null) last = reconciled;
    if (batch.relink?.length) {
      const relinked = relinkPairs(acc.id, batch.relink);
      if (relinked !== null) last = relinked;
    }
    const archived = archiveByRefs(acc.id, batch.deletions ?? []);
    if (archived) {
      last = archived.through;
      recordArchive?.(archived);
    }
    const lastError = lastErrorAssignment(batch.error, batch.errorScope);
    // #135: append an `account` change only when a feed reader can see
    // something new — status or last_error at once; sync progress (progress
    // and last_sync_at, which moves on every commit) at most once per
    // ACCOUNT_SYNC_TICK_MS. The account row itself is written below on every
    // commit. (This variant carries no config: config publishes through
    // setAccountConfig / applyFolderScope.)
    const nextError = (
      conn
        .prepare(`SELECT ${lastError.expr} AS e FROM accounts WHERE id = ?`)
        .get(...lastError.params, acc.id) as { e: string | null }
    ).e;
    const visible =
      (batch.status !== undefined && batch.status !== acc.status) ||
      nextError !== acc.last_error ||
      batch.fullPassStartedAt !== undefined;
    const ts = deps.now();
    const publishedAt = accountPublishedAt.get(acc.id);
    const tickDue =
      publishedAt === undefined ||
      Date.parse(ts) - publishedAt >= ACCOUNT_SYNC_TICK_MS;
    if (visible || tickDue) last = appendChange('account', acc.id);
    conn
      .prepare(
        `UPDATE accounts SET cursor = ?, status = COALESCE(?, status),
         progress = COALESCE(?, progress),
         ${lastError.sql},
         last_sync_at = ?,
         full_pass_at = CASE WHEN ? = 1 THEN NULL
                             ELSE COALESCE(?, full_pass_at) END
       WHERE id = ?`,
      )
      .run(
        JSON.stringify(batch.cursor ?? null),
        batch.status ?? null,
        batch.progress ? JSON.stringify(batch.progress) : null,
        ...lastError.params,
        ts,
        // A commit that throws the cursor away (and is not itself a full
        // pass) makes the old stamp untrue.
        batch.cursor == null &&
          acc.cursor !== null &&
          acc.cursor !== 'null' &&
          batch.fullPassStartedAt === undefined
          ? 1
          : 0,
        batch.fullPassStartedAt ?? null,
        acc.id,
      );
    return last;
  };
  const commitTx = conn.transaction(writeCommit);

  const getOrCreateAccountTx = (
    source: string,
    identifier: string,
  ): AccountRow => {
    const found = conn
      .prepare(`SELECT * FROM accounts WHERE source = ? AND identifier = ?`)
      .get(source, identifier) as AccountRow | undefined;
    if (found) return found;
    const id = hashedId<'account'>('account', [source, identifier]);
    conn
      .prepare(
        `INSERT INTO accounts(id, source, identifier, config, status, created_at)
       VALUES(?, ?, ?, '{}', 'live', ?)`,
      )
      .run(id, source, identifier, deps.now());
    appendChange('account', id);
    return getAccountRow(id)!;
  };

  // ── reconcile: the diff never leaves this thread ─────────────────────────
  //
  // The connector's listing and the resulting deletion set are both
  // proportional to the ACCOUNT, and both used to live on the main heap: a
  // 3.7M-document local-folder root (a symlink cycle walked by the watcher)
  // put ~3.2 GiB of `listed[]`/`deletions[]` against V8's 4 GiB cap and
  // killed the main process with an OOM SIGTRAP. Paging the live-ref read
  // only moved the death from the DB worker to the main heap.
  //
  // So the listing is staged here a bounded batch at a time, the diff is an
  // anti-join, and the caller only ever sees counts. `reconcile_listing` is a
  // TEMP table: it lives on this connection alone (which is where every one
  // of these procedures runs), never touches the WAL, and cannot outlive the
  // process. It is keyed by account because per-account sync loops reconcile
  // CONCURRENTLY — an unkeyed staging table would let one account's listing
  // archive another's corpus.
  const RECONCILE_ARCHIVE_BATCH = 5_000;

  // §5.8 staging continuity. `reconcile_pass` marks a pass as begun on THIS
  // connection. beginPass is the ONLY place either TEMP table is created;
  // every later step requires the marker (which implies the listing table,
  // created alongside it) and never recreates anything, so a worker restart
  // mid-pass surfaces as ReconcileStagingLost instead of a truncated listing.
  const beginPass = (accountId: string): void => {
    conn.exec(
      `CREATE TEMP TABLE IF NOT EXISTS reconcile_listing (
         account_id TEXT NOT NULL,
         external_id TEXT NOT NULL,
         type TEXT NOT NULL,
         PRIMARY KEY (account_id, external_id, type)
       ) WITHOUT ROWID;
       CREATE TEMP TABLE IF NOT EXISTS reconcile_pass (
         account_id TEXT PRIMARY KEY
       ) WITHOUT ROWID`,
    );
    conn
      .prepare(`DELETE FROM reconcile_listing WHERE account_id = ?`)
      .run(accountId);
    conn
      .prepare(`INSERT OR REPLACE INTO reconcile_pass(account_id) VALUES(?)`)
      .run(accountId);
  };

  const hasTempTable = (name: string): boolean =>
    !!conn
      .prepare(
        `SELECT 1 FROM sqlite_temp_master WHERE type = 'table' AND name = ?`,
      )
      .get(name);

  const requirePass = (accountId: string): void => {
    if (
      !hasTempTable('reconcile_pass') ||
      !conn
        .prepare(`SELECT 1 FROM reconcile_pass WHERE account_id = ?`)
        .get(accountId)
    )
      throw new ReconcileStagingLost(accountId);
  };

  const endPass = (accountId: string): void => {
    if (hasTempTable('reconcile_listing'))
      conn
        .prepare(`DELETE FROM reconcile_listing WHERE account_id = ?`)
        .run(accountId);
    if (hasTempTable('reconcile_pass'))
      conn
        .prepare(`DELETE FROM reconcile_pass WHERE account_id = ?`)
        .run(accountId);
  };

  const stageTx = conn.transaction(
    (accountId: string, refs: ExternalRef[]): void => {
      const ins = conn.prepare(
        `INSERT OR IGNORE INTO reconcile_listing(account_id, external_id, type)
         VALUES(?, ?, ?)`,
      );
      for (const r of refs) ins.run(accountId, r.externalId, r.type);
    },
  );

  const UNLISTED = `NOT EXISTS (
    SELECT 1 FROM reconcile_listing l
     WHERE l.account_id = d.account_id AND l.external_id = d.external_id AND l.type = d.type)`;

  // Judge a live tree by its root. Only follow the ancestor chain when the
  // immediate parent is archived, since older cascades can leave gaps in
  // a live tree. UNION terminates even if those archived links form a cycle.
  const NO_LIVE_ANCESTOR = `(d.parent_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM documents p
     WHERE p.id = d.parent_id AND p.account_id = d.account_id
       AND (p.archived_at IS NULL OR EXISTS (
         WITH RECURSIVE ancestors(id, parent_id, archived_at) AS (
           SELECT p.id, p.parent_id, p.archived_at
           UNION
           SELECT a.id, a.parent_id, a.archived_at FROM ancestors prev
             JOIN documents a ON a.id = prev.parent_id
            WHERE a.account_id = d.account_id AND prev.archived_at IS NOT NULL
         )
         SELECT 1 FROM ancestors WHERE archived_at IS NULL
       ))
  ))`;

  // Both the guard and each archive chunk judge the same live roots at the
  // snapshot. A subtree without a live ancestor counts as one root, including
  // when its former parent is archived or missing.
  const ELIGIBLE_ROOT = `d.account_id = @accountId AND d.archived_at IS NULL
    AND d.seq <= @startSeq AND ${NO_LIVE_ANCESTOR}`;

  const reconcileSnapshot = (startSeq: Seq): Seq => {
    const seq = Number(startSeq);
    if (!Number.isSafeInteger(seq)) throw new Error(`bad startSeq ${startSeq}`);
    return seq;
  };

  const archiveBatchTx = conn.transaction(
    (accountId: string, startSeq: Seq, limit: number) => {
      const rows = conn
        .prepare(
          `SELECT d.id FROM documents d
            WHERE ${ELIGIBLE_ROOT} AND ${UNLISTED}
            LIMIT @limit`,
        )
        .all({
          accountId,
          startSeq: reconcileSnapshot(startSeq),
          limit,
        }) as Array<{ id: string }>;
      // The snapshot applies to roots; a descendant touched by a worker
      // mid-pass still goes with its archived root.
      const archive = archiveTrees(
        accountId,
        rows.map(({ id }) => id),
      );
      return { roots: rows.length, archived: archive?.count ?? 0 };
    },
  );

  // ── folder scope: config + cursor + archival, or none of it ──────────────
  //
  // ONE transaction on purpose, unlike reconcileArchive above. Reconcile is a
  // background repair that may safely be interrupted and resumed; this is a
  // user-visible scope edit. A crash between "config says root R is gone" and
  // "R's documents are archived" leaves the account claiming a scope its
  // corpus does not have, and nothing re-derives it: contentHash excludes
  // scope, so a re-pull never re-stamps an existing row.
  //
  // The SELECT is still PAGED — archived rows drop out of the predicate, so
  // the same "read a page, archive it, repeat" loop reconcileArchive uses
  // works here, which bounds the worker heap to one page of ids even on a
  // multi-million-row account. What it does NOT bound is lock duration: the
  // whole edit is one write transaction by design. Deliberate trade.
  const FOLDER_SCOPE_ARCHIVE_PAGE = 5_000;

  // DECISIONS R8: an explicit IN-list of the stamps the SOURCE says are
  // leaving scope. NEVER a NOT-IN over the surviving roots — core does not
  // know folder containment, and a NOT-IN archives every historical stamp
  // hashSkip froze. An empty list therefore archives nothing, which is the
  // safe default and the common case.
  //
  // json_each over ONE bound JSON array rather than an expanded IN (?,?,…):
  // the list is small today, but a bound-parameter list is capped by
  // SQLITE_MAX_VARIABLE_NUMBER and would start failing at some future size.
  //
  // THERE IS NO NULL-ATTRIBUTION BRANCH IN THIS TRAIN, and its absence is
  // structural, not a switched-off flag (DECISIONS C-34): `FolderScopeInput`
  // carries no `archiveNullScoped`, this predicate has no `IS NULL` disjunct
  // and no flag bind, so restoring the behaviour cannot be a one-word edit:
  // it stops compiling at the engine call site (TS2353 on that call's object
  // literal — which is why the engine passes a literal there, not a widened
  // variable). TWO things must exist first, and both of them:
  //  1. an ARCHIVE-AFTER-PROOF predicate, shaped like reconcile's above —
  //       const ELIGIBLE = `account_id = ? AND archived_at IS NULL AND seq <= ?`;
  //       const UNLISTED = `NOT EXISTS (
  //           SELECT 1 FROM reconcile_listing l
  //            WHERE l.account_id = documents.account_id
  //              AND l.external_id = documents.external_id
  //              AND l.type = documents.type)`;
  //     i.e. archive only rows a COMPLETED, durable listing proved absent, and
  //     only up to the caller's seq snapshot so a concurrent pull is never
  //     read as a deletion;
  //  2. a listing pass for OneDrive, which has no reconcile() at all
  //     (onedrive-kia-connector/src/source.ts:62) and so cannot stage one.
  // Archiving FIRST and repairing with a compensating re-walk is not a
  // substitute: a LIVE row whose content and extraction status are unchanged
  // is never re-stamped by any walk (both cloud connectors' hashSkip is
  // `if (!existing || existing.archivedAt) return false;`, and this file's own
  // upsertDocument early-returns on
  // `content_hash === hash && existing.archived_at === null`), and whether
  // that single re-walk ran, completed and reached the row is not observable
  // from inside the transaction that archived it.
  //
  // Measured on this worktree's better-sqlite3 (SQLite 3.53.2) on 2026-09-05,
  // against a stand-in `documents` table carrying the v1 DDL plus Task 2's
  // column and partial index:
  //   SEARCH documents USING INDEX idx_documents_account_scope_root
  //     (account_id=? AND scope_root_id=?)
  //   LIST SUBQUERY 1 / SCAN json_each VIRTUAL TABLE INDEX 1:
  // Both index columns are usable now; the earlier two-disjunct form could
  // only seek on account_id and added a bloom filter. SQLite's empty-set rule
  // still holds either way: `x IN (empty)` is FALSE even for a NULL x, so an
  // empty archiveScopeRootIds archives nothing.
  const FOLDER_SCOPE_OUT = `account_id = ? AND archived_at IS NULL
       AND scope_root_id IN (SELECT value FROM json_each(?))`;

  // C-46/D5. Re-attribution, the third verb — "this removed root's documents
  // are STILL in scope, under a retained root". Same predicate shape as the
  // archive above and it seeks on the same
  // `idx_documents_account_scope_root` (account_id, scope_root_id).
  //
  // `archived_at IS NULL` for the same reason the archive has it: an archived
  // row is out of the working set, and silently re-stamping one would destroy
  // the record of which root it was archived under — the only thing that could
  // ever explain the archive. It also makes the operation idempotent by
  // construction, since a row that has already moved no longer matches `from`.
  //
  // No `appendChange`, and `seq`/`updated_at` are deliberately NOT touched:
  // `scope_root_id` is core's own attribution bookkeeping, not user-visible
  // content, and churning the feed would resurface every re-attributed
  // document in the user's recent list for a change they cannot see.
  const FOLDER_SCOPE_REATTRIBUTE = `UPDATE documents SET scope_root_id = ?
      WHERE account_id = ? AND scope_root_id = ? AND archived_at IS NULL`;

  const applyFolderScopeTx = conn.transaction(
    (input: FolderScopeInput): FolderScopeResult => {
      const acc = getAccountRow(input.accountId);
      if (!acc)
        throw new Error(`applyFolderScope: unknown account ${input.accountId}`);

      // C-46/D5's guard, ABOVE the stale-config return: a source that names
      // one root in BOTH arrays has said it both leaves scope and does not.
      // There is no order that is "the" right answer, so core refuses rather
      // than silently applying one of two opposite outcomes — and it refuses
      // even when the save turns out to be stale, because the contradiction is
      // a bug in the connector's containment logic that would otherwise
      // surface only on the retry that wins.
      const contradiction = input.reattributeScopeRoots.find(({ from }) =>
        input.archiveScopeRootIds.includes(from),
      );
      if (contradiction)
        throw new Error(
          `applyFolderScope: scope root '${contradiction.from}' is both archived and re-attributed — a source must say exactly one of the two`,
        );

      // Stale-write guard, INSIDE the transaction: two Save clicks on one
      // account must not interleave. Both sides are JSON.stringify output of
      // a parsed object that descends from this same stored text, so key
      // order already matches; re-stringifying normalizes formatting the
      // caller cannot control (and lets a caller pass the raw config column
      // straight through).
      const storedJson = JSON.stringify(
        JSON.parse(acc.config) as Record<string, unknown>,
      );
      const expectedJson = JSON.stringify(
        JSON.parse(input.expectedConfigJson) as Record<string, unknown>,
      );
      if (storedJson !== expectedJson)
        return { archived: 0, reattributed: 0, remaining: 0, stale: true };

      conn
        .prepare(
          `UPDATE accounts SET config = ?, cursor = ?, full_pass_at = NULL WHERE id = ?`,
        )
        .run(
          JSON.stringify(
            withLegacyMirror(acc.source, keepOptions(acc.config, input.config)),
          ),
          JSON.stringify(input.cursor ?? null),
          acc.id,
        );
      appendChange('account', acc.id);

      // Same idiom as archiveBatchTx above — appendChange, then UPDATE
      // documents SET archived_at, seq, updated_at. Archiving is feed-visible,
      // never a raw delete.
      const page = conn.prepare(
        `SELECT id FROM documents WHERE ${FOLDER_SCOPE_OUT} LIMIT ?`,
      );
      const upd = conn.prepare(
        `UPDATE documents SET archived_at = ?, seq = ?, updated_at = ? WHERE id = ?`,
      );
      // BEFORE the archive, so a root re-attributed onto a `to` that this
      // same save then archives really does end up archived — one save, one
      // coherent outcome, and the ordering is pinned by a test.
      const restamp = conn.prepare(FOLDER_SCOPE_REATTRIBUTE);
      let reattributed = 0;
      for (const { from, to } of input.reattributeScopeRoots) {
        reattributed += Number(restamp.run(to, acc.id, from).changes);
      }

      const archiveJson = JSON.stringify(input.archiveScopeRootIds);
      let archived = 0;
      for (;;) {
        const rows = page.all(
          acc.id,
          archiveJson,
          FOLDER_SCOPE_ARCHIVE_PAGE,
        ) as Array<{ id: string }>;
        for (const { id } of rows) {
          const seq = appendChange('document', id);
          upd.run(deps.now(), seq, deps.now(), id);
        }
        // Archived, not deleted — and that is what makes unselecting a folder
        // safe to get wrong. The rows keep their content and their search
        // index entries, so re-selecting the root revives them in place
        // through the upsert's `archived_at = NULL` with no re-download. The
        // archive sweep (boot.ts) destroys them for good once they have sat
        // here for `ARCHIVE_RETENTION_DAYS`.
        archived += rows.length;
        if (rows.length < FOLDER_SCOPE_ARCHIVE_PAGE) break;
      }
      // Count the explicit refs that still have something to archive.
      for (const ref of input.archiveRefs) {
        if (archiveByRefs(acc.id, [ref]) !== null) archived += 1;
      }

      const remaining = Number(
        (
          conn
            .prepare(
              `SELECT COUNT(*) AS n FROM documents
                WHERE account_id = ? AND archived_at IS NULL`,
            )
            .get(acc.id) as { n: number }
        ).n,
      );
      return { archived, reattributed, remaining, stale: false };
    },
  );

  // ── #59 §0: the paged re-key repair ──────────────────────────────────────
  //
  // Before 0.10x the feed materializer paired a historical document change
  // seq with the CURRENT document, so a deferral could be keyed on a seq no
  // document carries. Each such row is resolved through its `changes` row:
  //  · document gone (or no document change)  → drop it;
  //  · consumer row at the current seq: none  → move the deferral there
  //    (attempts kept — it is the same deferral);
  //  · done                                    → drop the stale row;
  //  · anything else (skip/deferred/failed/NULL) → that row becomes
  //    'deferred' with attempts 0, the stale row goes. A 'skip' there is no
  //    evidence the document was handled: the old re-drive coalescer wrote
  //    duplicates as skip even when the first occurrence deferred again.
  // The page walks ONE consumer's deferred rows by seq through
  // work_ledger_active (the `IS NOT 'skip'` term lets the planner use it);
  // the next consumer is a primary-key seek.
  const rekeyLedgerPageTx = conn.transaction(
    (limit: number): RekeyPageResult => {
      const getMeta = conn.prepare(`SELECT value FROM meta WHERE key = ?`);
      const setMeta = conn.prepare(
        `INSERT INTO meta(key, value) VALUES(?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      );
      const nextConsumer = conn.prepare(
        `SELECT MIN(consumer) AS c FROM work_ledger WHERE consumer > ?`,
      );
      const finish = (scanned: number): RekeyPageResult => {
        setMeta.run(META_LEDGER_REKEYED, '1');
        conn
          .prepare(`DELETE FROM meta WHERE key = ?`)
          .run(META_LEDGER_REKEY_CURSOR);
        return { done: true, scanned };
      };

      const raw = (
        getMeta.get(META_LEDGER_REKEY_CURSOR) as { value: string } | undefined
      )?.value;
      let pos = raw
        ? (JSON.parse(raw) as { consumer: string; seq: number })
        : null;
      if (!pos) {
        const first = nextConsumer.get('') as { c: string | null };
        if (first.c === null) return finish(0);
        pos = { consumer: first.c, seq: 0 };
      }

      const rows = conn
        .prepare(
          `SELECT seq, attempts FROM work_ledger
            WHERE consumer = ? AND outcome = 'deferred' AND outcome IS NOT 'skip'
              AND seq > ?
            ORDER BY seq LIMIT ?`,
        )
        .all(pos.consumer, pos.seq, limit) as Array<{
        seq: number;
        attempts: number;
      }>;

      const isCurrent = conn.prepare(`SELECT 1 FROM documents WHERE seq = ?`);
      const changeAt = conn.prepare(
        `SELECT kind, ref_id FROM changes WHERE seq = ?`,
      );
      const docSeq = conn.prepare(`SELECT seq FROM documents WHERE id = ?`);
      const rowAt = conn.prepare(
        `SELECT outcome FROM work_ledger WHERE consumer = ? AND seq = ?`,
      );
      const del = conn.prepare(
        `DELETE FROM work_ledger WHERE consumer = ? AND seq = ?`,
      );
      const insert = conn.prepare(
        `INSERT INTO work_ledger(consumer, seq, attempts, outcome, updated_at)
         VALUES(?, ?, ?, 'deferred', ?)`,
      );
      const retry = conn.prepare(
        `UPDATE work_ledger SET outcome = 'deferred', attempts = 0, updated_at = ?
          WHERE consumer = ? AND seq = ?`,
      );

      const { consumer } = pos;
      for (const r of rows) {
        if (isCurrent.get(r.seq)) continue; // already keyed on a current seq
        const change = changeAt.get(r.seq) as
          | { kind: string; ref_id: string }
          | undefined;
        const current =
          change && change.kind === 'document'
            ? (docSeq.get(change.ref_id) as { seq: number } | undefined)
            : undefined;
        if (current) {
          const there = rowAt.get(consumer, current.seq) as
            | { outcome: string | null }
            | undefined;
          if (!there) insert.run(consumer, current.seq, r.attempts, deps.now());
          else if (there.outcome !== 'done')
            retry.run(deps.now(), consumer, current.seq);
        }
        del.run(consumer, r.seq);
      }

      if (rows.length === limit) {
        setMeta.run(
          META_LEDGER_REKEY_CURSOR,
          JSON.stringify({ consumer, seq: rows[rows.length - 1].seq }),
        );
        return { done: false, scanned: rows.length };
      }
      // This consumer is exhausted: move to the next one, or finish.
      const next = nextConsumer.get(consumer) as { c: string | null };
      if (next.c === null) return finish(rows.length);
      setMeta.run(
        META_LEDGER_REKEY_CURSOR,
        JSON.stringify({ consumer: next.c, seq: 0 }),
      );
      return { done: false, scanned: rows.length };
    },
  );

  /** The tables the last applied delta touched, so a bus event can name them. */
  let touchedTables = new Set<string>();
  /** The `user_prefs` keys the last applied delta upserted or deleted. */
  let touchedPrefKeys = new Set<string>();
  const applyDeltaTx = conn.transaction(
    (
      entries: Iterable<StageEntry>,
      target: SyncCursor,
      epoch: number,
    ): void => {
      conn.pragma('defer_foreign_keys = ON');
      // The triggers stay quiet only because a follower doesn't track; applying
      // on a master would corrupt the history its own followers read.
      if (readRoleSync(conn) !== 'follower') {
        throw new Error('only a follower applies a delta');
      }
      const upserts = new Map<string, BetterSqlite3.Statement>();
      const columns = new Map<string, Set<string>>();
      const keyColumns = new Map<string, string[]>();
      const keyOf = (tbl: string): string[] => {
        let k = keyColumns.get(tbl);
        if (!k) {
          k = primaryKeyColumns(conn, tbl);
          keyColumns.set(tbl, k);
        }
        return k;
      };
      const copied = new Set(copiedTables(conn));
      const upsertRow = (tbl: string, row: Record<string, unknown>): void => {
        const cols = Object.keys(row);
        const known =
          columns.get(tbl) ??
          new Set(
            (
              conn
                .prepare(`SELECT name FROM pragma_table_info(?)`)
                .all(tbl) as {
                name: string;
              }[]
            ).map((c) => c.name),
          );
        columns.set(tbl, known);
        for (const c of cols) {
          if (!known.has(c)) throw new SyncStageInvalid(`column ${tbl}.${c}`);
        }
        const key = `${tbl}|${cols.join(',')}`;
        let stmt = upserts.get(key);
        if (!stmt) {
          const pk = keyOf(tbl);
          const rest = cols.filter((c) => !pk.includes(c));
          // Never INSERT OR REPLACE: it deletes the old row, which fires the
          // foreign key cascade and changes the rowid search is pinned to.
          stmt = conn.prepare(
            `INSERT INTO "${tbl}"(${cols.map((c) => `"${c}"`).join(',')}) VALUES(${cols.map(() => '?').join(',')})
             ON CONFLICT(${pk.map((c) => `"${c}"`).join(',')}) ${
               rest.length === 0
                 ? 'DO NOTHING'
                 : `DO UPDATE SET ${rest.map((c) => `"${c}" = excluded."${c}"`).join(', ')}`
             }`,
          );
          upserts.set(key, stmt);
        }
        stmt.run(...cols.map((c) => row[c]));
      };
      const deleters = new Map<string, BetterSqlite3.Statement>();
      const deleteByKey = (tbl: string, pk: unknown[]): void => {
        let stmt = deleters.get(tbl);
        if (!stmt) {
          stmt = conn.prepare(
            `DELETE FROM "${tbl}" WHERE ${keyOf(tbl)
              .map((c) => `"${c}" = ?`)
              .join(' AND ')}`,
          );
          deleters.set(tbl, stmt);
        }
        stmt.run(...pk);
      };
      const searchedText = conn.prepare(
        `SELECT title, markdown, languages, seq FROM documents WHERE id = ?`,
      );
      // Everything applied here must reach a device that skips this one's
      // interim leader: kept until this device leads, then published.
      const noteKey = (tbl: string, pk: unknown[]): void => {
        conn
          .prepare(
            `INSERT OR IGNORE INTO sync_imported(tbl, pk) VALUES(?, json_array(${pk.map(() => '?').join(', ')}))`,
          )
          .run(tbl, ...(pk as never[]));
      };
      const addChange = conn.prepare(
        `INSERT OR IGNORE INTO changes(seq, kind, ref_id, at) VALUES(?, 'document', ?, ?)`,
      );
      const accountDocs = conn.prepare(
        `SELECT id FROM documents WHERE account_id = ?`,
      );
      const deleteDoc = conn.prepare(`DELETE FROM documents WHERE id = ?`);
      const deleteAccount = conn.prepare(`DELETE FROM accounts WHERE id = ?`);

      touchedTables = new Set<string>();
      touchedPrefKeys = new Set<string>();
      for (const e of entries) {
        if (!copied.has(e.tbl)) {
          throw new SyncStageInvalid(`table ${e.tbl}`);
        }
        touchedTables.add(e.tbl);
        if (e.tbl === 'user_prefs') {
          touchedPrefKeys.add(String(e.op === 'delete' ? e.pk[0] : e.row.key));
        }
        if (e.op === 'delete') {
          noteKey(e.tbl, e.pk);
          const id = e.pk[0] as string;
          if (e.tbl === 'documents') {
            ftsDelete(id);
            deleteDoc.run(id);
          } else if (e.tbl === 'accounts') {
            for (const d of accountDocs.all(id) as { id: string }[])
              ftsDelete(d.id);
            deleteAccount.run(id);
          } else {
            deleteByKey(e.tbl, e.pk);
          }
        } else if (e.tbl === 'documents') {
          const id = e.row.id as string;
          const before = searchedText.get(id) as
            | {
                title: string | null;
                markdown: string | null;
                languages: string;
                seq: number;
              }
            | undefined;
          // A document that moves to a higher seq is found by seq. One that
          // keeps it (or arrives without one) is found only by its key.
          if (
            (e.row.seq as number) <= 0 ||
            (before && (e.row.seq as number) <= before.seq)
          ) {
            noteKey('documents', [id]);
          }
          upsertRow('documents', e.row);
          if (
            !before ||
            before.title !== e.row.title ||
            before.markdown !== e.row.markdown ||
            before.languages !== e.row.languages
          ) {
            ftsUpsert(
              id,
              e.row.title as string | null,
              e.row.markdown as string | null,
              JSON.parse(e.row.languages as string) as string[],
            );
          }
          if ((e.row.seq as number) > 0)
            addChange.run(e.row.seq, id, deps.now());
        } else {
          noteKey(
            e.tbl,
            keyOf(e.tbl).map((c) => e.row[c]),
          );
          upsertRow(e.tbl, e.row);
        }
      }
      conn
        .prepare(
          `UPDATE sync_state SET after_seq = ?, after_cursor = ?, epoch = ?`,
        )
        .run(target.seq, target.cursor, epoch);
    },
  );

  const importSecretsTx = conn.transaction(
    (entries: ImportSecretEntry[]): { applied: number } => {
      if (readRoleSync(conn) !== 'follower') {
        throw new Error('only a follower takes logins from the leader');
      }
      const put = conn.prepare(
        `INSERT INTO vault(account_id, blob, epoch, n) VALUES(?, ?, ?, ?)
       ON CONFLICT(account_id) DO UPDATE SET blob = excluded.blob, epoch = excluded.epoch, n = excluded.n
        WHERE ${NEWER('excluded', 'vault')}`,
      );
      let applied = 0;
      for (const e of entries)
        applied += put.run(e.accountId, e.blob, e.epoch, e.n).changes;
      return { applied };
    },
  );

  const commitPublishing = publishing(
    (
      batch: CommitBatch,
      recordArchive?: (range: ArchiveRange) => void,
    ): CommitResult => {
      appended = 0;
      const seq = commitTx(batch, recordArchive);
      return { seq, logged: appended > 0 };
    },
  );
  const tx: WriteTx = {
    applyDelta: (stagePath) => {
      const { target, epoch, rows } = validateStage(stagePath);
      try {
        applyDeltaTx(stageEntries(stagePath, rows), target, epoch);
      } catch (e) {
        throw asSearchIndexError(e);
      }
      // One big apply leaves a big WAL (2.7 GB at the 250 MB cap, measured).
      const wal = `${conn.name}-wal`;
      if (fs.existsSync(wal) && fs.statSync(wal).size > 256 * 1024 * 1024) {
        conn.pragma('wal_checkpoint(TRUNCATE)');
      }
      return {
        applied: rows,
        target,
        tables: [...touchedTables].sort(),
        prefKeys: [...touchedPrefKeys].sort(),
      };
    },

    commit: commitPublishing,

    accountWrite: publishing((w: AccountWriteOp) => accountWriteTx(w)),

    importSources: publishing((i: ImportSourcesInput) => importSourcesTx(i)),

    importSecrets: (entries) => importSecretsTx(entries),

    reconcileBegin: (accountId) => beginPass(accountId),

    reconcileStage: (accountId, refs) => {
      requirePass(accountId);
      if (refs.length === 0) return;
      stageTx(accountId, refs);
    },

    reconcileDiff: (accountId, startSeq, countMissing = false) => {
      requirePass(accountId);
      const listedCount = Number(
        (
          conn
            .prepare(
              `SELECT COUNT(*) AS n FROM reconcile_listing WHERE account_id = ?`,
            )
            .get(accountId) as { n: number }
        ).n,
      );
      const counts = conn
        .prepare(
          `SELECT COUNT(*) AS live,
                  SUM(CASE WHEN ${UNLISTED} THEN 1 ELSE 0 END) AS gone
             FROM documents d WHERE ${ELIGIBLE_ROOT}`,
        )
        .get({ accountId, startSeq: reconcileSnapshot(startSeq) }) as {
        live: number;
        gone: number | null;
      };
      // One index probe per listed ref: only when the caller uses it.
      const missingCount = !countMissing
        ? 0
        : Number(
            (
              conn
                .prepare(
                  `SELECT COUNT(*) AS n FROM reconcile_listing l
                WHERE l.account_id = ?
                  AND NOT EXISTS (
                    SELECT 1 FROM documents d
                     WHERE d.account_id = l.account_id
                       AND d.external_id = l.external_id
                       AND d.type = l.type AND d.archived_at IS NULL)`,
                )
                .get(accountId) as { n: number }
            ).n,
          );
      return {
        listedCount,
        liveCount: Number(counts.live),
        deletionCount: Number(counts.gone ?? 0),
        missingCount,
      };
    },

    reconcileArchiveChunk: (
      accountId,
      startSeq,
      limit = RECONCILE_ARCHIVE_BATCH,
    ) => {
      requirePass(accountId);
      const { roots, archived } = archiveBatchTx(accountId, startSeq, limit);
      const done = roots < limit;
      if (done) endPass(accountId);
      return { archived, done };
    },

    reconcileEnd: (accountId) => endPass(accountId),

    applyFolderScope: publishing((input: FolderScopeInput) =>
      applyFolderScopeTx(input),
    ),
    rekeyLedgerPage: (limit) => rekeyLedgerPageTx(limit),
  };

  // A follower writes only what the master sends (alpha-cent spec 7.6). Read
  // on every call (step 2): a promotion or demotion changes the role while
  // the app runs, and a call that was queued sees the role it runs under.
  const guard = tx as unknown as Record<string, (...a: unknown[]) => unknown>;
  // The one exception (r16 ruling 4): a joined follower writes the rows of a
  // device-owned account it owns, through the verbs the engine's reconcile and
  // status paths use. Everything else, and every other account, is refused.
  const ownerOf = new Map<string, (a: unknown[]) => string | null>([
    [
      'commit',
      (a) => {
        const b = a[0] as { account?: string; removeAccount?: string };
        return b.account ?? b.removeAccount ?? null;
      },
    ],
    [
      'accountWrite',
      (a) => {
        const w = a[0] as { op: string; id?: string };
        return w.op === 'create' || w.op === 'getOrCreate'
          ? null
          : (w.id ?? null);
      },
    ],
    ['reconcileBegin', (a) => String(a[0])],
    ['reconcileStage', (a) => String(a[0])],
    ['reconcileDiff', (a) => String(a[0])],
    ['reconcileArchiveChunk', (a) => String(a[0])],
    ['reconcileEnd', (a) => String(a[0])],
    ['applyFolderScope', (a) => (a[0] as { accountId: string }).accountId],
  ]);
  const ownedByMe = conn.prepare(ownedByThisDeviceSql(true));
  const ownerMayWrite = (name: string, args: unknown[]): boolean => {
    const pick = ownerOf.get(name);
    if (!pick) return false;
    // A create for a device-owned source on this device is its own account.
    if (name === 'accountWrite') {
      const w = args[0] as { op: string; source?: string };
      if (w.op === 'create' || w.op === 'getOrCreate')
        return (
          isDeviceOwned(w.source ?? '') && !!conn.prepare(OWNER_OPEN_SQL).get()
        );
    }
    const id = pick(args);
    return id !== null && !!ownedByMe.get(...DEVICE_OWNED_SOURCES, id);
  };
  const accountRow = conn.prepare(
    `SELECT id, source, identifier, config, cadence, owner_device_id FROM accounts WHERE id = ?`,
  );
  const ownedAccountOf = (batch: CommitBatch): OwnedAccount | null => {
    const b = batch as { account?: string; removeAccount?: string };
    const id = b.account ?? b.removeAccount;
    if (!id) return null;
    const r = accountRow.get(id) as
      | {
          id: string;
          source: string;
          identifier: string;
          config: string | null;
          cadence: string | null;
          owner_device_id: string | null;
        }
      | undefined;
    if (!r) return null;
    return {
      id: r.id,
      source: r.source,
      identifier: r.identifier,
      config: JSON.parse(r.config || '{}') as Record<string, unknown>,
      cadence: r.cadence ? JSON.parse(r.cadence) : null,
      ownerDeviceId: r.owner_device_id,
    };
  };
  const insertQueued = conn.prepare(
    `INSERT INTO sync_outbound(kind, extension_id, payload, created_at) VALUES(?, NULL, ?, ?)`,
  );
  const ownedCommitPayload = (account: OwnedAccount, batch: CommitBatch) =>
    Buffer.from(
      JSON.stringify({
        kind: 'commit',
        name: 'core.commitBatch',
        payload: { account, batch },
      }),
      'utf8',
    );
  const queueOwned = (account: OwnedAccount, batch: CommitBatch): void => {
    for (const piece of splitBatch(batch))
      insertQueued.run(
        'core.commitBatch',
        ownedCommitPayload(account, piece),
        deps.now(),
      );
  };
  const archiveRefPage = conn.prepare(
    `SELECT c.seq, d.external_id AS externalId, d.type FROM changes c
      CROSS JOIN documents d ON d.id = c.ref_id
     WHERE c.seq > ? AND c.seq <= ? AND c.kind = 'document'
       AND d.account_id = ? AND d.archived_at IS NOT NULL AND d.seq = c.seq
     ORDER BY c.seq LIMIT 1000`,
  );
  // Older leaders cascade only one level. Queue each archived ref through
  // the existing commit protocol, paging the feed inside the same transaction.
  const queueOwnedArchiveRefs = (
    account: OwnedAccount,
    { after, through }: ArchiveRange,
    cursor?: unknown,
    alreadySent: ExternalRef[] = [],
  ): void => {
    if (through <= after) return;
    const refKey = ({ externalId, type }: ExternalRef) =>
      JSON.stringify([externalId, type]);
    const seen = new Set(alreadySent.map(refKey));
    const batch = { account: account.id as AccountId, documents: [], cursor };
    const overhead = ownedCommitPayload(account, {
      ...batch,
      deletions: [],
    }).length;
    let deletions: ExternalRef[] = [];
    let bytes = overhead;
    const flush = (): void => {
      if (deletions.length > 0) queueOwned(account, { ...batch, deletions });
      deletions = [];
      bytes = overhead;
    };
    let since = after;
    while (since < through) {
      const rows = archiveRefPage.all(since, through, account.id) as Array<
        ExternalRef & { seq: Seq }
      >;
      if (rows.length === 0) break;
      for (const { seq, externalId, type } of rows) {
        since = seq;
        const ref = { externalId, type };
        if (seen.has(refKey(ref))) continue;
        const size = Buffer.byteLength(JSON.stringify(ref)) + 1;
        if (bytes + size > MAX_BATCH_BYTES) flush();
        deletions.push(ref);
        bytes += size;
      }
      flush();
    }
  };
  for (const name of Object.keys(guard)) {
    if (name === 'applyDelta' || name === 'importSecrets') continue;
    const real = guard[name];
    guard[name] = (...args: unknown[]) => {
      // A joining device is read-only too (spec 7.7), the same single rule.
      if (deps.fenced?.() || gateFrom(readGateSync(conn))) {
        if (deps.fenced?.() || !ownerMayWrite(name, args))
          throw new SyncReadOnly(name);
        // An owner's account batch and its delivery row are one transaction:
        // a crash between them would lose the batch for the leader.
        if (name === 'reconcileArchiveChunk' || name === 'applyFolderScope') {
          // Deletions on the owner reach the leader the same way its commits
          // do: the archive and its delivery row are one transaction.
          return conn.transaction(() => {
            const account = ownedAccountOf({
              account: ownerOf.get(name)!(args),
            } as unknown as CommitBatch);
            const before = changeHead.get() as Seq;
            const result = real(...args);
            if (account && name === 'reconcileArchiveChunk') {
              queueOwnedArchiveRefs(account, {
                after: before,
                through: changeHead.get() as Seq,
              });
            }
            if (
              account &&
              name === 'applyFolderScope' &&
              !(result as { stale?: boolean }).stale
            ) {
              insertQueued.run(
                'core.folderScope',
                Buffer.from(
                  JSON.stringify({
                    kind: 'commit',
                    name: 'core.folderScope',
                    payload: { account, scope: args[0] },
                  }),
                  'utf8',
                ),
                deps.now(),
              );
            }
            return result;
          })();
        }
        if (name === 'commit') {
          const batch = args[0] as CommitBatch;
          return conn.transaction(() => {
            const account = ownedAccountOf(batch);
            const archive: { range?: ArchiveRange } = {};
            const result = commitPublishing(batch, (range) => {
              archive.range = range;
            });
            if (account) {
              queueOwned(account, batch);
              if (archive.range && 'account' in batch) {
                queueOwnedArchiveRefs(
                  account,
                  archive.range,
                  batch.cursor,
                  batch.deletions,
                );
              }
            }
            return result;
          })();
        }
      }
      return real(...args);
    };
  }
  return tx;
}
