/**
 * KIAgent domain contracts — the one place every entity and surface is defined.
 *
 * The design (see concept/greenfield.ts for the full rationale): the app is a
 * log. Sources, Workers, and Projections are all resumable consumers with a
 * durable cursor — over the outside world, over the document feed, over the
 * document feed — advanced by one Engine through one transactional write
 * primitive (`Store.commit`). Extensions are ONE plugin type whose activate()
 * returns any mix of contributions (sources / tools / senders).
 *
 * This file is imported by main, renderer, and extension host alike. It must
 * stay runtime-free: types and interfaces only.
 */

import type { PluginDb } from './plugin-db';
import type { ScopedFiles } from './plugin-files';
import type { PluginNet } from './plugin-net';
import type { AttentionItemWire } from './attention';
import type {
  LookoutBlockDecl,
  LookoutRecipeDecl,
  SourcePollInput,
  SourcePollResult,
} from './lookout-blocks';
import type {
  Lookout,
  LookoutCatalog,
  LookoutDetail,
  LookoutListEntry,
  PreviewInput,
  PreviewResult,
} from './lookouts';

export type {
  PluginDb,
  PluginDbParams,
  PluginDbSession,
  PluginDbStep,
} from './plugin-db';
export type {
  FileChange,
  FileEntry,
  FileInfo,
  FileRef,
  FileRoot,
  ScopedFileHandle,
  ScopedFiles,
} from './plugin-files';
export type { PluginNet, PluginNetInit, PluginNetResult } from './plugin-net';

// ─────────────────────────────────────────────────────────────────────────────
// 1. IDS — one string type, no wire codec
// ─────────────────────────────────────────────────────────────────────────────

declare const brand: unique symbol;
/** A UUIDv7 string. Branded per entity for compile-time safety; the runtime
 *  value is the SAME everywhere — DB, IPC, RPC, renderer, logs. */
export type Id<T extends string> = string & { readonly [brand]?: T };

export type AccountId = Id<'account'>;
export type DocumentId = Id<'document'>;
export type ExtensionId = Id<'extension'>;

/** Monotonic position in the change feed — the app's internal clock. */
export type Seq = number;

export type LogLevel = 'info' | 'warn' | 'error';

// ─────────────────────────────────────────────────────────────────────────────
// 2. THE STORE — documents and the feed
// ─────────────────────────────────────────────────────────────────────────────

/** A document's natural key in its origin system — how sources refer to
 *  documents (parentage, deletions) without ever holding a DB id. */
export interface ExternalRef {
  externalId: string;
  type: string;
}

/** What a source provides — nothing more. Binary content with `markdown: null`
 *  means the ENGINE converts (built-in parsers, vision for scans). */
export interface DocumentInput {
  externalId: string;
  type: string; // 'email.thread' | 'file' | 'chat.message' | …
  title: string | null;
  markdown: string | null;
  binary?: { bytes: Uint8Array; mime: string; filename?: string };
  url?: string; // deep link back into the origin
  metadata: Record<string, unknown>;
  createdAt: string | null; // ISO-8601, origin time
  parent?: ExternalRef; // engine resolves in-transaction
  /** The `FolderRootSelection.id` whose subtree contains this document.
   *  Omit when it cannot be resolved — the store leaves it NULL on a new row,
   *  untouched on an existing one (C-13's `COALESCE`), and warns; it
   *  MUST NOT throw (see DECISIONS R5). */
  scopeRootId?: string;
}

/** What the store holds: the input plus system fields. One shape — no
 *  Pending/stored twin, no SDK copy, no renderer mirror.
 *
 *  NOTE the extended Omit — `Document` narrows `scopeRootId` to
 *  `string | null`, which is illegal as a plain redeclaration (TS2430).
 *  Do not "simplify" the omit list back to two members. */
export interface Document
  extends Omit<DocumentInput, 'parent' | 'binary' | 'scopeRootId'> {
  id: DocumentId;
  accountId: AccountId;
  parentId: DocumentId | null;
  contentHash: string;
  seq: Seq;
  /** The change that created this row: a 'document' change whose seq equals
   *  it is the insert. 0 for rows ingested before core recorded it. */
  ingestSeq: Seq;
  /** Soft-delete tombstone: live → archived → gone. Hidden from default
   *  queries; hard-purged later by engine maintenance. */
  archivedAt: string | null;
  /** Engine-detected at ingest (ISO-639-3) — feeds search stemming. */
  languages: string[];
  ingestedAt: string;
  updatedAt: string;
  /** NULL when the emitting source could not attribute the document to a
   *  selected root, or when the source is not folder-scoped at all. */
  scopeRootId: string | null;
}

/** The calendar document type: one document per event OCCURRENCE. Any source
 *  whose descriptor lists it in `documentTypes` is a calendar source (the
 *  product discovers calendars that way, never by source id). Metadata and
 *  the markdown layout (`# title`, blank line, `**When:**`… header lines,
 *  blank line, plain-text description) are APPEND-ONLY. */
export const CALENDAR_EVENT_DOCUMENT_TYPE = 'calendar.event';

export interface CalendarEventAttendee {
  email: string;
  name: string | null;
  response: string | null;
}

export interface CalendarEventMetadata {
  calendarId: string;
  calendarName: string;
  calendarColor: string | null;
  eventId: string;
  iCalUID: string | null;
  /** Stable identity of one occurrence; transcripts link by it. */
  occurrenceKey: string;
  /** UTC ISO instants. */
  start: string;
  end: string;
  allDay: boolean;
  /** All-day only: local dates, end EXCLUSIVE. */
  startDate?: string;
  endDate?: string;
  timeZone: string;
  status: string;
  organizer: string | null;
  selfResponse: string | null;
  attendees: CalendarEventAttendee[];
  participants: string[];
  conferenceUrl: string | null;
  location: string | null;
  eventType: string;
  transparency: string;
  /** Platform 2.16.0: Kia's work/personal/kids stamp, read back from the
   *  provider. Absent / null on events Kia did not categorise. */
  category?: EventCategory | null;
}

/** When recurring work runs. Declared as DATA on contributions — never a
 *  plugin-side timer: the platform's scheduler wakes the process. */
export type Cadence =
  | { every: string } // '15m', '1h'
  | { cron: string } // '0 9 * * 1'
  | 'manual';

export type SyncStatus =
  | 'connecting'
  | 'backfilling'
  | 'live'
  | 'paused'
  | 'needsReauth'
  | 'error'
  /** Sync step 1: offered from another device, whose connector isn't
   *  installed here. The login is kept; installing the connector starts it. */
  | 'needs-connector';

export interface AccountProgress {
  done: number;
  totalEstimate?: number;
  /** This counter accumulates source items. Older unmarked counters can
   *  use the stored document count when resuming. UI ignores this flag. */
  itemBased?: true;
  /** Set only by an intermediate sub-commit (#147 §4): `done` at the last
   *  cursor advance. A resume replays the half-committed batch from that
   *  cursor and counts up from `base`, never from `done`. Absent = `done`
   *  is aligned with the stored cursor. UI ignores it. */
  base?: number;
  /** The backfill this counted has reached live; the next backfill starts
   *  over. UI ignores it. */
  complete?: true;
}

export interface Account {
  id: AccountId;
  source: string; // SourceDescriptor.id, e.g. 'gmail'
  identifier: string; // email address / phone / folder path
  config: Record<string, unknown>; // parsed — storage owns serialization
  status: SyncStatus;
  cursor: unknown; // persisted with every commit
  /** Engine-written with every commit — progress/error survive restart. */
  progress?: AccountProgress;
  lastSyncAt?: string;
  /** START time of the latest pull that ran to its clean end (not moved by
   *  batch commits or failures). ISO-8601, like `lastSyncAt`. */
  fullPassAt?: string;
  lastError?: string;
  cadence?: Cadence; // user's per-account override of the descriptor default
  createdAt: string;
  /** Sync step 1: set for a device-owned account (local folder, WhatsApp, ...)
   *  that belongs to one device and runs on no other. */
  ownerDeviceId?: string;
}

export interface Credentials {
  accessToken?: string;
  refreshToken?: string;
  password?: string;
  /** OAuth app credentials ride the vault too — never plaintext config. */
  clientId?: string;
  clientSecret?: string;
  expiresAt?: string;
  /** Space-separated scopes Google reported as granted at exchange/refresh
   *  time. Absent on blobs written before this field existed — treat
   *  undefined as "unknown", never as "missing". */
  scope?: string;
  /** An opaque secret payload owned by an extension — for example a
   *  third-party tool's credential file, stored verbatim. */
  secret?: string;
}

export interface Identity {
  name: string;
  emails: string[];
  phones: string[];
  avatarUrl?: string;
}

/** One entry in the change log. An archive is an ordinary 'document' change
 *  (archivedAt set); 'purge' and 'accountRemoved' are tombstones. */
export type Change =
  | { seq: Seq; kind: 'document'; document: Document }
  | { seq: Seq; kind: 'purge'; documentId: DocumentId }
  | { seq: Seq; kind: 'account'; account: Account }
  | { seq: Seq; kind: 'accountRemoved'; accountId: AccountId };

/** Write vision/OCR output back onto an EXISTING document — the second half
 *  of the two-pass pipeline. Merges metadata, replaces markdown, reindexes
 *  FTS, emits a 'document' change. `contentHash` is untouched: the source's
 *  own content still dedupes on its next real change. */
export interface EnrichInput {
  documentId: DocumentId;
  /** Omitted = leave the row's markdown untouched (a metadata-only
   *  write-back, e.g. recording an extraction outcome). */
  markdown?: string;
  metadata?: Record<string, unknown>;
}

/** Whose error a clear (`error: null`) removes from an account that a
 *  reconcile pass and pull() share: the pass's own, or everything else. */
export type ErrorScope = 'reconcile' | 'pull';

/** THE write primitive — the only one. Batch and cursor commit in one
 *  transaction, so "cursor saved but rows not committed" cannot be written. */
export type CommitBatch =
  | {
      account: AccountId;
      documents: DocumentInput[];
      /** Upstream-deleted items — engine sets archivedAt in the SAME tx. */
      deletions?: ExternalRef[];
      cursor: unknown;
      status?: SyncStatus;
      progress?: AccountProgress;
      error?: string | null;
      /** With `error: null`: clear only an error of this origin. */
      errorScope?: ErrorScope;
      /** Set only by a pull's clean-end commit: when that pull started. */
      fullPassStartedAt?: string;
      /** Parent links to (re)resolve in this transaction (#147 §4): every
       *  `{child, parent}` of the SOURCE batch, carried by its last
       *  sub-commit, so a child an earlier sub-commit landed before its
       *  parent still gets linked. Any order inside a batch stays fine. */
      relink?: Array<{ child: ExternalRef; parent: ExternalRef }>;
    }
  | {
      consumer: string;
      /** Omitted = leave `consumers.cursor` exactly as stored: the commit
       *  runs no statement against `consumers` at all. Only a worker's live
       *  tail (`engine.attach`) advances its own cursor; bounded mid-batch
       *  flushes, the deferred re-drive (#147 §4) and seed pages (#59 §3a —
       *  the real row stays at h0) omit it. */
      cursor?: Seq;
      documents?: DocumentInput[];
      enrich?: EnrichInput[];
      /** Doc ids whose work_attempts rows (this consumer) are deleted in this
       *  same transaction — the commit that persists their `done` outcome. */
      clearAttempts?: string[];
      /** #59 §3a seeding only: `seed:<consumer>` is set to this seq in the
       *  same transaction (UPDATE only — a finished seed row stays gone). */
      seedCursor?: Seq;
      /** #59 §3a seeding only: this page's ledger outcomes, upserted in the
       *  SAME transaction as its outputs and `seedCursor`. A crash can then
       *  never leave a deferral behind the seed cursor without its retry
       *  row (feed(h0) would never see it again). */
      ledger?: Array<{
        seq: Seq;
        attempts: number;
        outcome: 'done' | 'skip' | 'failed' | 'deferred' | null;
      }>;
    }
  /** ONE cascade: purge documents (tombstones into the feed), delete cursor,
   *  config, credentials. */
  | { removeAccount: AccountId }
  /** A formerly device-owned account becomes the one account-level row:
   *  `identifier` is set, the owner and the cursor are cleared, and a pause
   *  an import made for another device's owner (`Owned by …`) is lifted.
   *  Refused (no-op) while another row holds `(source, identifier)`. */
  | { renameAccount: { id: AccountId; identifier: string } }
  /** Engine maintenance: archived-long-enough tombstones become gone —
   *  document rows AND their `documents_fts` / `documents_tri` entries, one
   *  `'purge'` change each. Driven by `registerArchiveSweep` (boot.ts) on a
   *  recurring schedule; `before` is now minus `ARCHIVE_RETENTION_DAYS`. */
  | { purgeArchived: { before: string } };

/** An account as `Query.accounts()` returns it. The extension host fills
 *  `documentTypes` from the source registry; other callers may omit it. */
export type QueryAccount = Account & { documentTypes?: string[] };

/** Read-only query surface — shared verbatim by the renderer, MCP, and the
 *  `query` capability. */
/** What is known about a file's text (PDFs, images, other files the
 *  converter reads): not read yet, nothing readable, only part, or all. */
export type TextStatus = 'waiting' | 'none' | 'partial' | 'ready';
export interface TextStatusInfo {
  status: TextStatus;
  /** A vision model's description is still to come. */
  descriptions?: 'pending';
}

/** One page of removal markers (platform 2.22.0). */
export interface RemovedPage {
  /** False when the change log no longer reaches back to `afterSeq` (it
   *  keeps about two days): removals before it may be missing from `items`,
   *  so check what you hold another way (`missing`), then carry on from
   *  `next`. */
  complete: boolean;
  /** Oldest first. `document`: purged for good; an archived document is not
   *  listed here, `documentPage({ afterSeq })` reports it. `account`: the
   *  account and every document under it. */
  items: { seq: number; kind: 'document' | 'account'; id: string }[];
  /** The cursor to keep once `items` are applied. Fewer items than `limit`
   *  means everything up to here has been read. */
  next: number;
}

export interface Query {
  document(id: DocumentId): Promise<Document | null>;
  /** What was removed for good after `afterSeq` (platform 2.22.0): the other
   *  half of following by `documentPage({ afterSeq })`, on the same seq
   *  numbering. `limit` is clamped to 500. */
  removedPage?(input: {
    afterSeq: number;
    limit: number;
  }): Promise<RemovedPage>;
  /** Which of these ids have no document (platform 2.22.0). An archived
   *  document still has one. Answers the first 500 distinct ids; the rest
   *  are not reported. */
  missing?(ids: DocumentId[]): Promise<DocumentId[]>;
  /** The text status of the given documents, by id. Documents of a kind
   *  with no status (and unknown ids) are left out. */
  textStatus?(ids: DocumentId[]): Promise<Record<string, TextStatusInfo>>;
  documentPage?(input: {
    afterId?: DocumentId;
    /** Change cursor: rows whose seq is greater, oldest change first.
     *  Archived rows are INCLUDED (check `archivedAt`) so a follower can
     *  drop what it derived from them. `afterId` is ignored when set. */
    afterSeq?: number;
    limit: number;
    types: string[];
    /** Only documents without a parent (attachments, chat files and
     *  sub-agent sessions are skipped before paging). */
    topLevel?: boolean;
  }): Promise<Document[]>;
  /** Engine-internal (#59 §3a seeding); never exposed to extensions (not in
   *  host-surfaces / extension-host-entry). Live documents with
   *  `afterSeq < seq <= throughSeq`, oldest first, at most `limit` (≤ 500). */
  seedPage?(input: {
    afterSeq: number;
    throughSeq: number;
    limit: number;
  }): Promise<Document[]>;
  children(id: DocumentId): Promise<Document[]>;
  byExternalId(
    account: AccountId,
    externalId: string,
    type: string,
  ): Promise<Document | null>;
  /** Full-text with trigram fallback, weighted ranking, stemming fed by
   *  Document.languages. Index built INSIDE the commit transaction.
   *
   *  `text` supports boolean syntax: terms are ANDed by default, quoted
   *  phrases match exactly, `-term`/NOT excludes, uppercase OR alternates,
   *  `term*` prefix-matches, parentheses group. Malformed queries throw a
   *  descriptive Error rather than an FTS5 syntax error.
   *
   *  Without `text` the result is a recency listing ordered by the
   *  document's origin date (createdAt, falling back to ingestedAt) —
   *  NOT by write order, which inverts after a newest-first backfill.
   *  `fromDate`/`toDate` bound that same origin date (inclusive). A bare
   *  `YYYY-MM-DD` means that whole local calendar day on either side.
   *
   *  Structured metadata filters (people/label/hasAttachment/filename/ext)
   *  are case-insensitive matches over documents.metadata JSON — arrays OR
   *  within a field, fields AND. `orderBy: 'newest'` forces origin-date
   *  ordering even with `text`. `orderBy: 'nearest'` (listings without
   *  `text` only) orders by distance from now, so upcoming calendar events
   *  sit next to recent ones instead of after everything a year ahead.
   *  `orderBy: 'oldest'` (listings without `text` only) reverses the
   *  listing: earliest origin date first. */
  search(q: {
    text?: string;
    type?: string;
    account?: AccountId;
    includeArchived?: boolean; // default false
    fromDate?: string;
    toDate?: string;
    limit?: number;
    offset?: number;
    people?: { from?: string[]; to?: string[]; participant?: string[] };
    label?: string[];
    hasAttachment?: boolean;
    filename?: string[];
    ext?: string[];
    orderBy?: 'newest' | 'relevance' | 'nearest' | 'oldest';
    /** What each row carries. `'full'` (default) = today's rows incl. the whole
     *  markdown. `'snippet'` = `markdown` is '' and `snippet` is always set.
     *  `'metadata'` = `markdown` is '' and there is no snippet work at all. */
    project?: 'full' | 'snippet' | 'metadata';
    /** Context lines for recency / filter-only line-window snippets
     *  (`'snippet'` projection; default 2). */
    contextLines?: number;
  }): Promise<Array<Document & { snippet?: string }>>;
  count(q: {
    type?: string;
    account?: AccountId;
    includeArchived?: boolean;
    fromDate?: string;
    toDate?: string;
  }): Promise<number>;
  /** Per-sender / per-label aggregation over documents.metadata JSON.
   *  Bounds (`fromDate`/`toDate`) apply to the same
   *  `COALESCE(created_at, ingested_at)` origin date as `search`/`count`.
   *  A document missing the field groups under the literal key `'(none)'`.
   *  Result is capped at 100 groups, biggest first (count DESC, key ASC). */
  countBy(q: {
    field: 'from' | 'label';
    type?: string;
    account?: AccountId;
    fromDate?: string;
    toDate?: string;
    includeArchived?: boolean;
  }): Promise<Array<{ key: string; count: number }>>;
  accounts(): Promise<QueryAccount[]>;
}

export interface ConsentRecord {
  extensionId: ExtensionId;
  caps: readonly Cap[];
  manifestVersion: string;
  grantedAt: string;
  /** The declared folders the user consented to ({id, path}, id-sorted);
   *  [] = none. A manifest is covered when its roots are a subset. */
  fileRoots: ConsentedFileRoot[];
  /** The consent covered the manifest's contributed pages, which run with
   *  full access to the app. */
  pages: boolean;
}

/** One row of Settings → Local processing's "Recently processed" list. */
export interface RecentExtraction {
  id: DocumentId;
  title: string | null;
  filename: string | null;
  type: string;
  engine: string; // 'local-ocr' | 'local-ocr+vlm' | 'local-asr' — from metadata.extraction.engine
  updatedAt: string;
}

/** Vision-pipeline queue counters for Settings → Local processing. */
export interface ExtractionStats {
  processed: number;
  recent: RecentExtraction[]; // newest first, max 10
}

export interface Store {
  read: Query;
  /** OCR/VLM queue + processed counts — drives Settings → Local processing. */
  extractionStats(): Promise<ExtractionStats>;
  /** Scans/images not yet read: visually eligible, size-gated, and either
   *  their current change has no terminal outcome or any of their changes is
   *  still deferred for `consumer` (the vision worker's ledger consumer). */
  visualWaitingCount(consumer: string): Promise<number>;
  /** Pictures and scanned pages a vision model has still to describe. */
  describeWaitingCount(): Promise<number>;
  /** PDFs in which no readable text was found and nothing more is coming:
   *  how many, and the most recently changed `limit` (default 50). */
  pdfsWithoutText(
    limit?: number,
    now?: Date,
  ): Promise<{
    count: number;
    recent: Array<{ id: DocumentId; title: string | null }>;
  }>;
  /** Tail the change log from a position. Live: keeps yielding. */
  feed(
    after: Seq,
    opts?: {
      kinds?: Change['kind'][];
      /** #59 §0: by default a document is fed only under its CURRENT seq,
       *  so a ledger-writing consumer always keys on documents.seq. A
       *  read-only projection that counts insert rows (seq === ingestSeq)
       *  sets this to receive every document change, each paired with the
       *  current document. Never for a consumer that writes the ledger. */
      everySeq?: boolean;
      /** Documents arrive without their body: `markdown` '', `metadata` {}
       *  and `languages` []. Each window's documents are then read in one
       *  round trip. For read-only projections that use only ids, titles,
       *  timestamps and archive state. */
      noBody?: boolean;
    },
  ): AsyncIterable<Change[]>;
  /** Engine-only in practice — no extension ever holds this. */
  commit(batch: CommitBatch): Promise<Seq>;
  /** ONE credential scheme, ONE identity row. */
  vault: {
    save(account: AccountId, c: Credentials): Promise<void>;
    load(account: AccountId): Promise<Credentials | null>;
    delete(account: AccountId): Promise<void>;
  };
  /** Account-wide secrets: vault rows keyed `secret:<extension>:<name>`, so they
   *  travel to followers like a login. The value is an opaque string. */
  secrets: {
    save(key: string, value: string): Promise<void>;
    load(key: string): Promise<string | null>;
  };
  identity: {
    get(): Promise<Identity | null>;
    set(i: Identity): Promise<void>;
  };
  /** Append-only — the history IS the audit trail. */
  consents: {
    latest(extension: ExtensionId): Promise<ConsentRecord | null>;
    record(c: ConsentRecord): Promise<void>;
  };
  maintenance: {
    compact(): Promise<void>;
    export(destDir: string): Promise<void>;
    resetAll(): Promise<void>;
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. SOURCE — cursor over the outside world
// ─────────────────────────────────────────────────────────────────────────────

/** A per-account boolean setting a connector declares on its RUNTIME
 *  descriptor. Core renders it as a toggle on the account page and stores the
 *  value at `accounts.config.options.<key>`; the connector reads it in `pull`
 *  via `optionValue`. Validated at extension registration
 *  (`validateSourceOptions`). */
export interface SourceOption {
  key: string;
  label: string;
  description?: string;
  type: 'boolean';
  default: boolean;
}

export interface SourceDescriptor {
  id: string; // 'gmail'
  name: string;
  documentTypes: string[];
  /** Drives the connect-flow UI declaratively. */
  auth: 'oauth' | 'password' | 'pairing' | 'none';
  multiAccount?: boolean;
  /** Default re-pull cadence once backfill completes. */
  cadence?: Cadence;
  /** This source scopes its corpus to a user-selected set of folder roots.
   *  Enables the Tracked folders card and `accounts:start-manage-folders`.
   *  A descriptor with this flag MUST implement `manageFolders`. */
  folderScope?: boolean;
  /** `reconcile()` lists exactly the items `pull()` indexes: every listed ref
   *  becomes a document of that external id and type. Lets core notice items
   *  that exist at the source and are not indexed. Leave it off when the
   *  listing can include items the source skips. */
  listsEveryItem?: boolean;
  /** Accounts of this source can ORIGINATE email (`draft_message`): the
   *  source's Sender sends as the account's own mailbox, so core asks for
   *  no From address. Without it an extension source is reply-only. */
  compose?: 'email';
  /** Per-account toggles (≤ 8). Values live in `account.config.options`. */
  options?: SourceOption[];
  /** Populated by CORE at registry-list time, never authored by a connector —
   *  a value set in a manifest or a connector's own descriptor is ignored.
   *  Lets the renderer route Reconnect without guessing. */
  hasReauthenticate?: boolean;
}

/** 'backfill' = catching up (drives the progress bar); 'live' = current.
 *  On weak hosts the `'until-synced'` lane stays closed until each source's
 *  backfill is followed by a committed `'live'` batch, so a source must commit
 *  (or signal) `live` right after its last backfill batch rather than blocking
 *  until the next upstream change. */
export type PullPhase = 'backfill' | 'live';

export interface Batch<Cursor, Item> {
  phase: PullPhase;
  items: Item[];
  /** Items observed to be GONE upstream — archived in the same transaction. */
  deletions?: ExternalRef[];
  cursor: Cursor; // committed WITH the items
  estimateTotal?: number;
  /** On a backfill batch: this backfill emits the account's items again from
   *  the start (a re-import), so its progress counts from zero when it begins
   *  after an earlier backfill finished. Without it a later backfill adds to
   *  the stored count: right for a source that imports only what is new (a
   *  folder just added) against a whole-account estimate. */
  recount?: true;
}

/** Residual per-account capabilities while pulling — all reads. */
export interface Session {
  readonly account: Account;
  readonly signal: AbortSignal;
  /** ONE credential verb. The platform refreshes OAuth before returning. */
  credentials(): Promise<Credentials | null>;
  /** Write this account's login to the vault, replacing it. For a connector
   *  that moves a login it kept elsewhere (a session file) into the vault;
   *  nothing else is written. Throws once the pull has ended. */
  saveCredentials(credentials: Credentials): Promise<void>;
  log(level: LogLevel, msg: string): void;
}

/** One selected folder whose complete subtree is in scope. `id` is the
 *  source's own durable identity for that folder — an absolute normalized
 *  path for local-folder, an opaque provider item id for Drive/OneDrive.
 *  `name` is display-only and is NEVER used to identify a root. */
export interface FolderRootSelection {
  id: string;
  name: string;
}

/** Canonical folder scope, written by every folder-scoped source. A `type`
 *  alias, NOT an interface: `Account.config` is `Record<string, unknown>`,
 *  and only a type alias gets the implicit index signature that makes the
 *  assignment legal (an interface fails with TS2322). */
export type FolderScopedConfig = {
  folderRoots: FolderRootSelection[];
};

/** A folder node shown in the folder picker. `id` is opaque and
 *  source-defined (a Drive folder id, an absolute filesystem path, …); ids
 *  are fully opaque — the renderer adapter percent-encodes separators before
 *  synthesizing tree paths. */
export interface FolderNode {
  id: string;
  name: string;
  hasChildren: boolean;
}

/** Result of a recursive file count under one folder. `capped` means the
 *  count budget ran out and `count` is a lower bound. */
export interface FolderCount {
  count: number;
  capped: boolean;
}

/** Tree callbacks + display options a source hands to
 *  {@link AuthChannel.pickFolders}. Callbacks are invoked lazily while the
 *  picker is open; they may reject — the picker shows the node as empty /
 *  uncounted rather than failing the flow. */
export interface FolderPickerSpec {
  /** Tabs shown in the picker, in order; at least one. */
  modes: Array<{ key: string; label: string }>;
  /** Allow selecting multiple folders (covering-root semantics). */
  multiSelect?: boolean;
  /** The complete current covering set, pre-checked and REMOVABLE when the
   *  picker opens. Distinct from the renderer's `existingPaths`, which makes
   *  rows inert. Empty/omitted for a new connection. */
  selected?: FolderNode[];
  /** Ids of folders the picker should open ALREADY EXPANDED, so the rows in
   *  `selected` are visible without the user drilling down. Computed by the
   *  SOURCE, which alone knows its own ancestry: ids are opaque to the
   *  renderer (see `connect-picker-adapter.ts`), so the picker can never
   *  derive this itself — it only ever tests ids for EQUALITY against this
   *  list. A source whose ids carry no parent chain (Drive, OneDrive) omits
   *  it and its picker opens collapsed, exactly as before.
   *
   *  Contains the ANCESTORS of the selected roots, never a selected root
   *  itself: expanding the selected row would push its own children between
   *  it and its chip for no gain. An id not present in any listing is simply
   *  never matched. Empty and omitted mean the same thing. */
  expand?: string[];
  /** Drives copy and empty-selection rules only; never behaviour. */
  purpose?: 'connect' | 'manage';
  /** One muted line the picker shows above its Save button — the source's
   *  own word on what Save does (e.g. "Mail outside the selected folders
   *  will be removed from the index"). Display only. */
  note?: string;
  /** Top-level nodes for a mode tab. */
  roots(modeKey: string): Promise<FolderNode[]>;
  /** Child FOLDERS of a node (files are not listed in the picker). */
  children(id: string): Promise<FolderNode[]>;
  /** Recursive file count under a node; omit the method (or resolve null)
   *  when counting is unavailable. */
  count?(id: string): Promise<FolderCount | null>;
}

/** Interactive account establishment — the one moment a source talks to the
 *  UI. Credentials from `oauth()` are persisted by the platform. */
export interface AuthChannel {
  oauth(scopes: string[]): Promise<Credentials>;
  showQr(qr: string): void;
  prompt(schema: unknown): Promise<Record<string, unknown>>;
  status(msg: string): void;
  /** Show the shared folder-picker UI backed by the given tree callbacks.
   *  Resolves with the selected folders (covering roots — never both a node
   *  and its own descendant). Rejects if the user cancels. */
  pickFolders(spec: FolderPickerSpec): Promise<FolderNode[]>;
}

/** The narrow channel a folder-scope edit gets. Deliberately NOT `AuthChannel`:
 *  managing folders must never be able to start an OAuth flow. */
export interface FolderSelectionChannel {
  status(msg: string): void;
  pickFolders(spec: FolderPickerSpec): Promise<FolderNode[]>;
}

/** What `manageFolders` returns. Core owns the durable write; the source only
 *  computes. `cursor` is the source's own opaque cursor, transformed for the
 *  new root set. */
export interface FolderScopeUpdate<Cursor = unknown> {
  config: Record<string, unknown> & FolderScopedConfig;
  cursor: Cursor | null;
  /** See DECISIONS R8 / A-1. The `scope_root_id` values whose live documents
   *  leave scope with this save, computed BY THE SOURCE, which alone knows
   *  containment. An EMPTY array means "archive nothing" and is legal — a
   *  pure widening (the user added a folder and removed none) is exactly that.
   *  Core NEVER derives this by set-difference, and the store's predicate is
   *  an `IN`-list, never a `NOT IN`.
   *
   *  **C-46/D2 — an empty array is NOT "the answer whenever a catch-all is
   *  retained".** This doc block used to say so, and Google Drive's
   *  `scopeRoots.includes('root') ? [] : removed` was written against it.
   *  That is a defect: "My Drive is an ancestor of every removed root" is
   *  false for shared-with-me and shared-drive roots, which the picker offers
   *  as MODES of one multi-select, so a user can hold both in one selection.
   *  Removing such a root then archived nothing and left its documents
   *  searchable forever.
   *
   *  A removed root that a retained root really does cover belongs in
   *  `reattributeScopeRoots`, not in silence: silence freezes the stale stamp
   *  (both cloud connectors `hashSkip` an unchanged live row, so nothing ever
   *  re-stamps it) and a later save that removes the COVERING root will not
   *  match those rows either — C-46/D3's leak. Every removed root must land
   *  in exactly one of the two arrays, or be genuinely still-selected. */
  archiveScopeRootIds: string[];
  /** C-46/D5. The removed roots whose live documents STAY in scope because a
   *  RETAINED root covers them: re-stamp `scope_root_id` from `from` to `to`
   *  instead of archiving. Computed by the source, which alone knows folder
   *  containment.
   *
   *  This is the third verb. Without it a source could only say "archive it"
   *  (which forces a re-download of the whole subtree and opens a window in
   *  which the user's documents are not searchable) or say nothing (which
   *  leaks the stale stamp permanently, because `hashSkip` never refreshes a
   *  live row). Re-attribution costs one UPDATE, no network, and no
   *  searchability gap.
   *
   *  `to` is EXPECTED to be a root the new `config.folderRoots` still
   *  contains — but core does not validate that, and cannot: it is the
   *  source's containment claim, and core deriving containment for itself is
   *  the one thing R8/A-1 forbids. The ONLY check is the one below: `from`
   *  must not also appear in `archiveScopeRootIds`, and core THROWS on that
   *  contradiction rather than picking an order, because a source that says
   *  both about one root has a bug. (Stated this precisely on purpose — D1
   *  and D2 both trace to a doc block asserting something the code did not
   *  enforce.) Optional; absent means "none", and
   *  the store applies it inside the same transaction as the archive, before
   *  it. It writes NO `changes` row: `scope_root_id` is not user-visible
   *  content and must not churn the feed. */
  reattributeScopeRoots?: Array<{ from: string; to: string }>;
  /** Exact per-document archival, for a source whose documents span folders
   *  (an MS365 conversation lives in Inbox AND Sent) so no single
   *  `scope_root_id` can say "this leaves scope". The source lists what
   *  leaves — typically `leaving \ staying` over the removed folders — and
   *  core archives each ref inside the same transaction, after
   *  `reattributeScopeRoots`, alongside `archiveScopeRootIds`. Unknown or
   *  already-archived refs are ignored; the result's `archived` counts
   *  distinct rows actually archived, so a duplicate or an overlap with a
   *  stamp-archived row counts once.
   *
   *  With this field the rule above reads: every removed root must be
   *  covered by `archiveScopeRootIds`, by `reattributeScopeRoots`, OR by the
   *  refs the source lists here. Optional; absent means none. */
  archiveRefs?: ExternalRef[];
  /** See DECISIONS A-3 / C-1. Request the NULL-attribution repair: archive
   *  this account's live rows whose `scope_root_id IS NULL` so a re-walk can
   *  re-emit them attributed. Optional; absent means `false`.
   *
   *  MUST only be `true` when `cursor` ALSO forces a full re-establish —
   *  Drive: `backfill_done:false` with `page_token` preserved; OneDrive:
   *  `delta_tokens` emptied and the `backfill` key deleted. `contentHash`
   *  excludes scope and both cloud connectors `hashSkip`, so without that
   *  pairing nothing would ever re-emit an archived NULL row and the repair
   *  is silent data loss. */
  archiveNullScoped?: boolean;
}

/** What `Source.prepareExport` gets: the account and its vault, nothing else. */
export interface ExportContext {
  readonly account: Account;
  credentials(): Promise<Credentials | null>;
  save(credentials: Credentials): Promise<void>;
  log(level: LogLevel, msg: string): void;
}

/** The entire connector-authoring surface. */
export interface Source<Cursor = unknown, Item = unknown> {
  readonly descriptor: SourceDescriptor;
  connect(auth: AuthChannel): Promise<{
    identifier: string;
    config?: Record<string, unknown>;
    /** Saved to the vault with the account, merged over what the auth flow
     *  captured (a 2FA password). */
    credentials?: Credentials;
  }>;
  /** Optional. Runs before this account's login is copied to another device
   *  (multi-device sync), so a login still waiting to move into the vault, such
   *  as a session file, is there to be copied. Awaited. */
  prepareExport?(ctx: ExportContext): Promise<void>;
  /** `null` cursor = from the beginning. Live sources keep yielding. Retry,
   *  backoff, throttling, progress, persistence: all engine-owned. */
  pull(
    session: Session,
    cursor: Cursor | null,
  ): AsyncIterable<Batch<Cursor, Item>>;
  /** PURE — unit-testable with fixtures. One upstream item may map to
   *  several documents (e.g. an email thread plus its attachments). */
  toDocument(item: Item): DocumentInput | DocumentInput[] | null;
  /** Optional random-access bytes for deep extraction. */
  fetchBytes?(session: Session, doc: Document): Promise<Uint8Array | null>;
  /** Optional bounded, read-only evidence lookup for an already indexed
   * document. The source owns authentication and source-specific addressing;
   * callers provide only exact author identities and a result limit. */
  readMessageEvidence?(
    session: Session,
    doc: Document,
    options: { authors: string[]; limit: number },
  ): Promise<import('./message-evidence').MessageEvidenceV1[]>;
  /** Optional full listing of the document roots that exist upstream.
   *  A listed root covers every descendant linked via DocumentInput.parent.
   *  When a root disappears, the engine archives its entire subtree.
   *
   *  Yield one ref per root using exactly the `{externalId, type}` from its
   *  DocumentInput. Derive both sides' keys from one shared builder so a
   *  key change cannot make live roots appear deleted. The engine guards
   *  against empty listings and suspicious shrinkage (see reconcilePass
   *  in engine.ts). */
  reconcile?(session: Session): AsyncIterable<ExternalRef[]>;
  /** Edit this account's folder scope using its EXISTING credentials.
   *  Must not authenticate. Returns the complete canonical config, a cursor
   *  transformed for the new root set, and the archive set (R8); persists
   *  nothing. */
  manageFolders?(
    session: Session,
    channel: FolderSelectionChannel,
  ): Promise<FolderScopeUpdate<Cursor>>;
  /** Re-authenticate THIS account. Must verify the returned provider identity
   *  belongs to `account` and throw otherwise. Returns no config: reconnect
   *  never changes scope. */
  reauthenticate?(account: Account, auth: AuthChannel): Promise<void>;
  /** Every message addressed To `q.toAddress` in the window, mailbox-wide
   *  (spam/trash/other folders included, drafts excluded), each marked
   *  `sent`. The adapter pages internally: the result is the whole window. */
  listAddressedTo?(
    session: Session,
    q: AddressedQuery,
  ): Promise<AddressedMail[]>;
  /** The bytes of one attachment (`AddressedAttachment.id`) of a message
   *  `listAddressedTo` returned. Must re-check that the message is in this
   *  account's own Sent mail and throw an Error whose message contains
   *  "not a sent message" otherwise; must throw one containing "too large"
   *  instead of downloading more than `opts.maxBytes`, and one containing
   *  "no such attachment" when the message has no such part. */
  fetchAddressedAttachment?(
    session: Session,
    providerId: string,
    attachmentId: string,
    opts: { maxBytes: number },
  ): Promise<Uint8Array>;
}

// ─────────────────────────────────────────────────────────────────────────────
// 3b. OUTBOUND — frozen drafts, user-gated sending
// ─────────────────────────────────────────────────────────────────────────────

export type OutboxStatus =
  | 'draft'
  | 'sending'
  | 'sent'
  | 'failed'
  | 'discarded'
  | 'expired'
  /** Found in 'sending' at app boot: the process died between the transport
   *  accepting the message and the 'sent' write. The message MAY have gone
   *  out — never auto-retried, never re-linked. */
  | 'delivery_unknown';

/** How a draft gets user confirmation. 'review' = full app-served review page
 *  (spec mode A, the default); 'link' = in-chat review + short-TTL signed
 *  link landing on a minimal Send-button page (spec mode B); 'chat' =
 *  in-chat review + explicit user agreement observed by the model, sent via
 *  the send_draft tool (spec mode C — GLOBAL opt-in in Settings, decision
 *  2026-07-27; per-account config stays review/link and acts as the
 *  per-account opt-out). */
export type ConfirmMode = 'review' | 'link' | 'chat';

/** One outbox row, frozen at creation. Confirm surfaces render from this row;
 *  nothing the model does after creation can alter what would be sent. */
export interface OutboxRow {
  id: string;
  accountId: AccountId;
  kind: 'reply' | 'new';
  replyToDocumentId: DocumentId | null;
  /** Opaque per-source reply target, round-tripped verbatim to the same
   *  source's Sender. Null unless the source's toDocument wrote
   *  metadata.outbound. */
  outboundRef: unknown;
  recipientDisplay: string;
  to: string[];
  cc: string[];
  subject: string | null;
  bodyMarkdown: string;
  threading: Record<string, unknown> | null;
  /** Frozen at creation — settings changes affect future drafts only. */
  confirmMode: ConfirmMode;
  status: OutboxStatus;
  error: string | null;
  externalMessageId: string | null;
  createdVia: 'mcp-local' | 'mcp-remote' | 'mcp-agent' | 'panel';
  /** The drafting MCP client's self-reported name (`clientInfo.name`);
   *  null for panel re-drafts, rows older than schema v8, or an app that
   *  never named itself. */
  createdBy: string | null;
  createdAt: string;
  sentAt: string | null;
  expiresAt: string;
  /** Bumped by every content change; every send names the revision its
   *  caller showed (schema v10). */
  revision: number;
  bcc: string[];
  attachments: OutboxAttachment[];
  /** The provider draft this row mirrors (Gmail/Outlook), or null. */
  mirror: MirrorState | null;
  /** Scheduled send time (ISO), or null. */
  sendAt: string | null;
  /** A time an AI app suggested; the user confirms it (spec 2026-10-21 §5.2). */
  suggestedSendAt?: string | null;
}

/** A file on an Outbox draft. Its identity is the filename, unique within
 *  a draft. `from` says where Kia got it; absent = added in Gmail/Outlook. */
export interface OutboxAttachment {
  filename: string;
  mime: string;
  size: number;
  from?:
    | { kind: 'document'; documentId: string; sha?: string }
    /** `picked`: the user chose it in the app (the path rule never applied). */
    | { kind: 'file'; path: string; picked?: boolean; sha?: string };
}

/** A provider draft (Gmail/Outlook). Carries the account so every
 *  ref-based mirror op can pick credentials. */
export interface DraftRef {
  accountId: AccountId;
  id: string;
  threadId?: string;
}

export interface MirrorState {
  /** null = not mirrored (yet). */
  ref: DraftRef | null;
  /** Why the last mirror operation failed. */
  error?: string;
  sentElsewhere?: boolean;
  /** Display name of the provider: "Gmail", "Outlook". */
  provider?: string;
  /** Each file's size as the provider last reported it (its own count). */
  sizes?: Record<string, number>;
  /** `bodyHash` of the provider's body at the last read (spec 2026-10-21 §3.4). */
  seenKey?: string;
  /** `bodyHash` of the provider's copy of Kia's own body write: the send
   *  carries Kia's rendering only while the provider's body still hashes so. */
  ownKey?: string;
}

/** The reviewable content of a draft: what a revision covers. */
export interface DraftSnapshot {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string | null;
  bodyMarkdown: string;
  attachments: OutboxAttachment[];
}

/** What a Sender is asked to send — plain data in, plain data out, no
 *  callbacks: third-party senders run out-of-process over Connector RPC. */
export interface SendIntent {
  accountId: AccountId;
  kind: 'reply' | 'new';
  outboundRef?: unknown;
  to?: string[];
  cc?: string[];
  /** Blind copies — set when the user added them in the provider's draft. */
  bcc?: string[];
  subject?: string;
  bodyMarkdown: string;
  /** Platform 2.15.0: the Markdown rendered as email HTML by core. An email
   *  sender sends it with `bodyMarkdown` as the text part; without it (an
   *  older core) it sends text only. Other senders ignore it. */
  bodyHtml?: string;
  threading?: Record<string, unknown>;
  /** Owner channel only (set by core's ownerMail, never by the Outbox). */
  replyTo?: string;
  messageId?: string;
  ownerChannel?: boolean;
  /** Owner channel only: display name on From; the address stays the account's. */
  fromName?: string;
  /** Owner channel only: a plus-variant of the account address to send as
   *  (a Gmail "Send mail as" alias); Gmail falls back to the account address
   *  when it is not configured. */
  fromAddress?: string;
  /** Files to send: the owner channel's, and an Outbox draft's (platform
   *  2.15.0). Base64 so the intent stays plain data over Connector RPC. */
  attachments?: { filename: string; mime: string; contentBase64: string }[];
}

export interface SendResult {
  externalMessageId?: string;
  providerThreadId?: string;
}

/** What the host hands a Sender alongside the intent. Bundled senders read
 *  the vault themselves and ignore it; an extension's Sender cannot — it
 *  runs out-of-process with no vault access, so the host resolves the
 *  account's credentials and passes them in at send time. */
export interface SenderContext {
  credentials: Credentials | null;
}

/** A file attached to an owner-channel message. `id` is stable across API
 *  sessions (Gmail: the MIME part id; attachment ids rotate). */
export interface AddressedAttachment {
  id: string;
  filename: string;
  mime: string;
  size: number;
  /** Sent with `Content-Disposition: inline` (Apple Mail does this for PDFs
   *  and images). Inline images under 8 KB (signature logos) are omitted. */
  inline: boolean;
}

/** A message addressed To a given address, as an owner-channel source lists
 *  it. `sent` = it is in this account's own Sent mail (only mail the account
 *  actually sent is). Non-sent rows are metadata only: `text` is ''. */
export interface AddressedMail {
  providerId: string;
  messageId: string;
  inReplyTo?: string;
  references: string[];
  providerThreadId?: string;
  sent: boolean;
  from: string;
  sender?: string;
  subject: string;
  date: number;
  to: string[];
  cc: string[];
  text: string;
  ownChannel: boolean;
  automated: boolean;
  /** Sent rows only; `[]` or absent otherwise (sources predating it omit it). */
  attachments?: AddressedAttachment[];
}

export interface AddressedQuery {
  toAddress: string;
  /** Request window start (ms epoch): Sent rows on/after it. */
  since: number;
  /** Audit window start for non-Sent rows; defaults to `since`. */
  auditSince?: number;
}

/** Outbound transport for one source id. Reachable ONLY from the send
 *  pipeline — i.e. only after a confirmation gate — never from the MCP
 *  plane directly. */
export interface Sender {
  send(intent: SendIntent, ctx?: SenderContext): Promise<SendResult>;
  /** Optional (platform 2.15.0): this source keeps a provider draft — the
   *  Outbox draft is also a Gmail/Outlook draft, kept in step both ways. */
  drafts?: DraftMirror;
}

/** Only the fields present change; everything else on the provider draft
 *  (HTML body, signature, inline images, Bcc, attachments not removed) is
 *  kept. An attachment's identity is its filename, unique within a draft. */
export type DraftPatch = Partial<
  Pick<
    SendIntent,
    'to' | 'cc' | 'subject' | 'bodyMarkdown' | 'bodyHtml' | 'attachments'
  >
> & { removeAttachments?: string[] };

/** A provider draft as it is now. `bodyText`: its plain-text rendering. */
export interface DraftContent {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string | null;
  bodyText: string;
  /** Platform 2.15.0: the HTML body, when the draft has one. */
  bodyHtml?: string;
  attachments: { filename: string; mime: string; size: number }[];
}

export type DraftReadResult =
  | { state: 'draft'; ref: DraftRef; content: DraftContent }
  | { state: 'sent'; externalMessageId?: string }
  /** Provably deleted (Outlook Deleted Items). */
  | { state: 'deleted' }
  /** No longer a draft; whether it was sent is unknown. */
  | { state: 'gone' };

/** A source's provider drafts. Every ref-based op picks credentials by
 *  `ref.accountId` — bundled senders from the vault, an extension's from
 *  `ctx.credentials`, exactly as `send` does with `intent.accountId`. */
export interface DraftMirror {
  create(intent: SendIntent, ctx?: SenderContext): Promise<DraftRef>;
  /** Returns the ref (ids may change). */
  update(
    ref: DraftRef,
    patch: DraftPatch,
    ctx?: SenderContext,
  ): Promise<DraftRef>;
  read(ref: DraftRef, ctx?: SenderContext): Promise<DraftReadResult>;
  remove(ref: DraftRef, ctx?: SenderContext): Promise<void>;
  /** Sends the provider draft as it is. Same never-retry rules as send(). */
  send(ref: DraftRef, ctx?: SenderContext): Promise<SendResult>;
}

// ── Calendar writes (platform 2.16.0) ───────────────────────────────────────

/** A calendar an account can see, as its source's CalendarWriter lists it. */
export interface WritableCalendar {
  /** Provider calendar id (== calendar.event metadata.calendarId). */
  id: string;
  name: string;
  color: string | null;
  /** Google primary / Graph isDefaultCalendar. */
  primary: boolean;
  /** The USER's right on the calendar (Google accessRole owner|writer /
   *  Graph canEdit) — not whether Kia's grant can write; core adds that. */
  canWrite: boolean;
  /** Owned by someone else (Google accessRole !== 'owner' / Graph owner). */
  shared: boolean;
  /** IANA zone, when the provider says. */
  timeZone: string | null;
}

export type EventCategory = 'work' | 'personal' | 'kids';
export const EVENT_CATEGORIES: readonly EventCategory[] = [
  'work',
  'personal',
  'kids',
];

/** What a CalendarWriter is asked to create — plain data, as SendIntent. */
export interface EventIntent {
  accountId: AccountId;
  /** Stable per create attempt; the writer derives the provider's
   *  idempotency id from it, so a retry with the same key is safe. */
  idempotencyKey: string;
  calendarId: string;
  title: string;
  /** Timed: ISO instant with offset. All-day: YYYY-MM-DD, end EXCLUSIVE. */
  start: string;
  end: string;
  allDay: boolean;
  /** IANA zone the user thinks in. */
  timeZone: string;
  location: string | null;
  /** Plain text. */
  description: string | null;
  /** [] = nobody is invited. */
  attendees: { email: string; name?: string }[];
  /** 'auto' = a Meet / Teams link if the provider can make one. */
  conference: 'none' | 'auto';
  category: EventCategory;
  kia: { draftId: string; sourceDocumentId: string | null };
}

export interface CreatedEvent {
  eventId: string;
  iCalUID: string | null;
  htmlLink: string | null;
  conferenceUrl: string | null;
  /** The provider is still making the video link. */
  conferencePending: boolean;
  /** A note for the user, e.g. why no video link was added. */
  note: string | null;
}

/** A change to an event that already exists (platform 2.21.0). Only the
 *  fields present change; `start`, `end` and `timeZone` travel together
 *  (ISO instants with offset, the IANA zone the user thinks in, as
 *  EventIntent). `location: null` clears the location. The event is
 *  addressed by `accountId` + `calendarId` + `eventId`; for a recurring
 *  event `eventId` is the occurrence's own id, so the patch changes that
 *  occurrence only. Timed events only: there is no all-day or description
 *  field on purpose. */
export interface EventPatch {
  accountId: AccountId;
  calendarId: string;
  eventId: string;
  title?: string;
  start?: string;
  end?: string;
  timeZone?: string;
  location?: string | null;
}

export interface UpdatedEvent {
  eventId: string;
  htmlLink: string | null;
}

/** Calendar writes for one source id (platform 2.16.0). Like Sender,
 *  `createEvent` is reachable ONLY after a confirmation gate. Credentials
 *  arrive in ctx: an extension runs out-of-process with no vault access. */
export interface CalendarWriter {
  listCalendars(ctx: SenderContext): Promise<WritableCalendar[]>;
  createEvent(intent: EventIntent, ctx: SenderContext): Promise<CreatedEvent>;
  /** Platform 2.21.0. Optional: a connector built before it lacks the
   *  method, and the host answers with an error starting `unsupported:`. A
   *  provider failure is thrown with a message fit to show the user. */
  updateEvent?(patch: EventPatch, ctx: SenderContext): Promise<UpdatedEvent>;
}

export const CALENDAR_WRITER_OPS = [
  'listCalendars',
  'createEvent',
  'updateEvent',
] as const;
export type CalendarWriterOp = (typeof CALENDAR_WRITER_OPS)[number];

export const DRAFT_MIRROR_OPS = [
  'create',
  'update',
  'read',
  'remove',
  'send',
] as const;
export type DraftMirrorOp = (typeof DRAFT_MIRROR_OPS)[number];

// ─────────────────────────────────────────────────────────────────────────────
// 4. THE INFERENCE PLANE — LLM / vision behind one queue
// ─────────────────────────────────────────────────────────────────────────────

/** 'interactive' answers a user or MCP call NOW; 'background' drains in
 *  idle / night / maintenance windows. */
export type Lane = 'interactive' | 'background';

/** Every inference kind a provider can serve. `embed` (text → vectors) is
 *  background-only (platform 2.11.0). */
export type InferenceKind = 'complete' | 'see' | 'read' | 'hear' | 'embed';

/** `embed` result (InferencePlane / ExtensionInference): one vector per
 *  input text, in input order. */
export interface EmbedResult {
  vectors: Float32Array[];
  modelId: string;
}

/** ONE front door to models. Nobody loads a model or owns a GPU queue. */
export interface Inference {
  complete(
    prompt: string,
    opts?: {
      maxTokens?: number;
      lane?: Lane;
      /** A caller-owned task id; a provider routed for that task may
       *  answer it (see `InferencePlane.setRoute`). */
      task?: string;
      /** Groups calls of one caller-defined run for a provider's budget. */
      budgetKey?: string;
      /** Cancels the call while it waits: at the background gate, and for
       *  its turn at the local model (rejects AbortError; nothing is sent
       *  to the model). A request the model is already answering goes on. */
      signal?: AbortSignal;
    },
  ): Promise<string>;
  /** Vision: OCR, layout, "what is in this image". */
  see(
    image: Uint8Array,
    prompt: string,
    opts?: {
      mime?: string;
      lane?: Lane;
      task?: string;
      budgetKey?: string;
      /** Cancels the call while it waits: at the background gate, and for
       *  its turn at the local model (rejects AbortError; nothing is sent
       *  to the model). A request the model is already answering goes on. */
      signal?: AbortSignal;
    },
  ): Promise<string>;
  /** OCR only: image/page in, plain text out. Distinct from `see` because
   *  cheap native OCR and the costly VLM route to DIFFERENT providers —
   *  the two-pass pipeline addresses them by kind. */
  read(
    image: Uint8Array,
    opts?: {
      mime?: string;
      lane?: Lane;
      /** Background lane only: cancels the call while it waits at the gate
       *  (rejects AbortError; the provider is never invoked). Not forwarded
       *  to providers. */
      signal?: AbortSignal;
    },
  ): Promise<string>;
  /** ASR: spoken audio in, transcript text out. Distinct from `see`/`read`
   *  (vision) — routed to a provider whose model carries an audio encoder.
   *  `format` labels the bytes for the runtime (llama.cpp accepts wav/mp3).
   *  `timestamps: true` keeps the ASR runtime's segment-timestamp line
   *  prefixes (`[HH:MM:SS.mmm --> HH:MM:SS.mmm] …`) in the returned text;
   *  the return stays plain text either way. */
  hear(
    audio: Uint8Array,
    opts?: {
      format?: 'wav' | 'mp3';
      timestamps?: boolean;
      /** Fail-closed: reject instead of transcribing when the VAD model is
       *  unavailable, rather than the default warn-once-and-continue path. */
      vad?: 'required';
      /** whisper language code ('en', 'de', 'uk', …) — pins `-l`. Anything
       *  not in whisper's language table is ignored (auto-detect). */
      language?: string;
      /** Detect the spoken language instead of transcribing. Resolves to
       *  the JSON string `{"language":"uk","probability":0.46}`, or
       *  `{"language":null}` when no speech was found. `timestamps` and
       *  `language` are ignored on a detect run. */
      detectLanguage?: true;
      /** Use the opt-in accuracy tier (non-turbo large-v3) instead of the
       *  default. Rejects with AsrModelNotInstalledError / AsrModelUnsupportedError
       *  (never NoProviderError) when it cannot; never triggers a download. */
      model?: 'accuracy';
      lane?: Lane;
      /** Background lane only: cancels the call while it waits at the gate
       *  (rejects AbortError; the provider is never invoked). Not forwarded
       *  to providers. */
      signal?: AbortSignal;
    },
  ): Promise<string>;
}

/** `host.inference.*` as an extension sees it: the plane's four calls plus
 *  `lane()`, so an extension can read `LaneState` (why the background lane
 *  is or isn't open) instead of hammering a closed lane. `lane()` is
 *  deliberately NOT a member of `Inference` itself — the plane has no
 *  access to prefs/scheduler and cannot resolve `LaneState` on its own
 *  (`backgroundLaneState`, `src/main/core/boot.ts`); the extension platform
 *  injects the resolver only at the point it builds this namespace. */
export interface ExtensionInference extends Inference {
  lane(): Promise<LaneState>;
  /** Widened over `Inference.complete`: a deterministic decoding profile
   *  for classification-style prompts, a separate system message, and a
   *  generation token obtained from `describe()` — rejected with
   *  ModelChangedError (discriminate by `name`, never `instanceof`: it
   *  crosses the extension RPC boundary, `src/shared/extension-rpc.ts`,
   *  where class identity does not survive) when the model changed
   *  between `describe()` and this call. `see`/`read`/`hear` are
   *  deliberately NOT widened — only `complete` gained these fields on
   *  the plane (`InferencePlane`, `src/main/core/inference.ts`). */
  complete(
    prompt: string,
    opts?: {
      maxTokens?: number;
      lane?: Lane;
      profile?: 'default' | 'deterministic';
      system?: string;
      generation?: number;
      task?: string;
      budgetKey?: string;
      /** JSON Schema the reply must match. The local provider constrains
       *  decoding to it (llama-server `response_format: json_schema`);
       *  remote providers ignore it. Best effort: llama-server drops a
       *  schema its grammar converter can't compile (e.g. a `\\d` in a
       *  `pattern`; use `[0-9]`), so callers still validate the reply. */
      schema?: Record<string, unknown>;
      /** GBNF grammar constraining local decoding (exclusive with `schema`);
       *  remote providers ignore it. */
      grammar?: string;
      /** Local only: return the top-N alternatives of the first generated
       *  token as `firstTokens` (completeWithMeta). */
      topLogprobs?: number;
    },
  ): Promise<string>;
  /** `complete`, plus who answered — the provider and model that actually
   *  served the call (after any fallback). */
  completeWithMeta(
    prompt: string,
    opts?: {
      maxTokens?: number;
      lane?: Lane;
      profile?: 'default' | 'deterministic';
      system?: string;
      generation?: number;
      task?: string;
      budgetKey?: string;
      /** JSON Schema the reply must match. The local provider constrains
       *  decoding to it (llama-server `response_format: json_schema`);
       *  remote providers ignore it. Best effort: llama-server drops a
       *  schema its grammar converter can't compile (e.g. a `\\d` in a
       *  `pattern`; use `[0-9]`), so callers still validate the reply. */
      schema?: Record<string, unknown>;
      /** GBNF grammar constraining local decoding (exclusive with `schema`);
       *  remote providers ignore it. */
      grammar?: string;
      /** Local only: return the top-N alternatives of the first generated
       *  token as `firstTokens` (completeWithMeta). */
      topLogprobs?: number;
    },
  ): Promise<{
    text: string;
    providerId: string;
    modelId: string;
    firstTokens?: { token: string; logprob: number }[];
  }>;
  /** Resolves the provider that WOULD answer `kind` right now, exactly as
   *  the call path's internal `pick(kind)` does, and reports its model
   *  identity plus the plane's current generation token — so an extension
   *  can compute a cache key BEFORE calling and later pass the generation
   *  back to `complete()` to be rejected if the model changed underneath
   *  it. `null` when no ready provider supports the kind; never throws. */
  /** Text → vectors on the background lane (never interactive). */
  embed(texts: string[], opts?: { task?: string }): Promise<EmbedResult>;
  /** `opts.lane` is the lane the caller will execute on (default
   *  interactive): a background loop names its lane so it sees the model of
   *  another device that answers this one's background work. */
  describe(
    kind: InferenceKind,
    opts?: { lane?: Lane },
  ): Promise<{
    providerId: string;
    modelId: string;
    generation: number;
  } | null>;
}

/** Another device of the account answers background calls of some kinds
 *  for this one (a leader that is unfit for them). The plane asks it in place
 *  of "the first ready local provider"; task routes and interactive calls are
 *  never its business. */
export interface InferenceLender {
  /** This kind is handed to another device. */
  takes(kind: InferenceKind): boolean;
  /** A helper is connected for it right now. */
  ready(kind: InferenceKind): boolean;
  /** Who answers this kind: the helper's own provider id and model. Null =
   *  never known. */
  identity(kind: InferenceKind): { providerId: string; modelId: string } | null;
  /** Rejects with `LaneClosedError` when no helper can take it. The identity
   *  returned is the one that actually answered. */
  handle(call: {
    kind: InferenceKind;
    payload: unknown;
    signal?: AbortSignal;
  }): Promise<{ value: unknown; providerId: string; modelId: string }>;
  /** Fired when takes/ready/identity may have changed. */
  onChange(fn: () => void): () => void;
}

/** A device's own AI ability and free compute, as the sync surface reports it. */
export interface AiFitness {
  /** Few cores, little memory, or a CPU-only model. */
  weak: boolean;
  onPower: boolean;
  /** The background lane is closed here, or a local call is executing. */
  busy: boolean;
  /** Why the background lane is closed here, or `open`. A leader hands its
   *  background AI work to a helper while this is closed for a reason other
   *  than `disabled`. */
  lane?: LaneState;
  kinds: InferenceFitness[];
  /** The whole-job workers of this device. Absent on an older core. */
  work?: WorkFitness[];
}

/** One lendable worker as this device can run it. */
export interface WorkFitness {
  worker: string;
  version: number;
  /** It can run here now. */
  ready: boolean;
  /** What it is able to do here now, or once a model on its way arrives. */
  can: string[];
  /** What it is able to do here at this moment. */
  now: string[];
}

/** One job handed to a helping device: this worker, on this change. */
export interface LentJob {
  worker: string;
  version: number;
  change: Change;
}

/** What a lent job reaches back to the leader for. */
export interface LentJobIo {
  /** Bytes of the job's own document, from the leader's source. */
  fetchBytes(documentId: DocumentId): Promise<Uint8Array | null>;
  /** The leader's durable attempt counter for this document. */
  bump(key: string): Promise<number>;
  signal: AbortSignal;
}

/** What a lent job returns. The leader's engine writes it. */
export interface LentJobResult {
  outcome: WorkOutcome;
  docs: DocumentInput[];
  enrich: EnrichInput[];
}

/** Another device runs whole jobs of the workers it takes. */
export interface WorkLender {
  takes(worker: string): boolean;
  /** A helper is there for it right now. */
  ready(worker: string): boolean;
  run(job: LentJob, io: LentJobIo): Promise<LentJobResult>;
  onChange(fn: () => void): () => void;
}

/** What this device can run itself, per kind. */
export interface InferenceFitness {
  kind: InferenceKind;
  local: 'ready' | 'possible' | 'none';
  providerId: string | null;
  modelId: string | null;
}

export type ProviderStatus =
  | 'ready'
  | 'standby'
  | 'unsupported' // this hardware can't run it
  | { downloading: { pct: number } }
  | { error: string };

/** The pluggable BACK of the front door — in-process pool today, LAN or
 *  cloud tomorrow; callers never know. */
export interface InferenceProvider {
  readonly id: string; // 'local' | 'lan:mac-studio' | 'anthropic'
  /** Display name for user-facing lines ("Some tasks are sent to …"). */
  readonly name?: string;
  /** Off this machine. A remote provider is picked ONLY for a task that
   *  has an explicit route to it (`InferencePlane.setRoute`), never by
   *  kind alone. */
  readonly remote?: boolean;
  readonly supports: InferenceKind[];
  /** `task` is set when the plane asks on behalf of a routed task; a
   *  remote provider answers whether it can serve THAT task now. */
  status(task?: string): ProviderStatus;
  handle(req: {
    kind: InferenceKind;
    payload: unknown;
    lane: Lane;
    /** The caller's cancel signal. A provider that makes calls wait their
     *  turn drops a waiting call when it fires. */
    signal?: AbortSignal;
  }): Promise<unknown>;
  /** Model identity for a kind this provider supports — asked BEFORE a
   *  call, not derived from one. Optional so every existing provider (none
   *  of which implement it yet) keeps compiling unchanged; a provider that
   *  omits it is reported by the plane as `{ modelId: provider.id }`. Never
   *  throws; `null` when the provider cannot resolve a model right now. */
  describe?(kind: InferenceKind): {
    modelId: string;
  } | null;
  /** Subscribe to "the model this provider would serve just changed" —
   *  e.g. the user switched the selected model, or the servable model was
   *  re-resolved to a different one. The plane bumps its generation token
   *  on each call. Optional for the same reason as `describe`; a provider
   *  that never changes model mid-run need not implement it. */
  onChange?(cb: () => void): () => void;
  /** Can this provider still become `ready` without user action (it will
   *  auto-install)? Absent = no. Tells "wait" from "this will never work"
   *  (windows-ocr spec §3); a `downloading` status counts on its own. */
  mayBecomeReady?(): boolean;
}

/** Thrown when a caller passes a `generation` it got from `describe()` and
 *  the model that will actually answer is no longer the one that
 *  generation was recorded against. Two throw sites share this ONE class:
 *  the plane's own `checkGeneration` (`src/main/core/inference.ts`,
 *  comparing the caller's recorded generation against the plane's CURRENT
 *  one — `source: 'generation'`, the ordinary case, `expected !== actual`)
 *  and a provider's own `handle()` re-check (e.g.
 *  `src/main/providers/local-llm/provider.ts`, used when a provider's
 *  internal model resolution could in principle drift out of step with
 *  the plane's generation counter — `source: 'model-drift'`, an
 *  `onChange`-coverage gap, not the ordinary case: there, `expected` and
 *  `actual` are the SAME generation number, because the counter never
 *  moved even though the model did; that equality is not a mistake to
 *  suppress, it IS the diagnostic).
 *
 *  `source` exists because that distinction must not live ONLY in this
 *  comment: a caller on the far side of the extension RPC boundary sees
 *  nothing but `name` plus fields, and `expected === actual` alone reads
 *  as "no fields to compare" rather than "the counter didn't move but the
 *  model did anyway" — an anomaly worth surfacing differently from an
 *  ordinary stale-generation rejection. `source` makes that read possible
 *  from the payload alone.
 *
 *  Lives here, not next to either throw site, so both `@main/core/inference`
 *  and a provider module can import the identical class without an
 *  inverted dependency (a provider must not depend on the plane).
 *
 *  Discriminate by `name === 'ModelChangedError'`, not `instanceof`: errors
 *  cross the extension RPC boundary (`src/shared/extension-rpc.ts`) via a
 *  process fork, and class identity does not survive that trip — `name`
 *  and the fields below are what a caller on the other side actually
 *  sees. Exactly one field-type contract for both throw sites so a caller
 *  need not branch on `typeof expected` to read it safely. */
export class ModelChangedError extends Error {
  readonly expected: number;

  readonly actual: number;

  readonly modelId: string;

  /** `'generation'`: the ordinary case — the plane's generation counter
   *  moved between `describe()` and this call. `'model-drift'`: the
   *  anomalous case — a provider's own model resolution changed while the
   *  generation counter did NOT move, i.e. an `onChange`-coverage bug. */
  readonly source: 'generation' | 'model-drift';

  constructor(
    expected: number,
    actual: number,
    modelId: string,
    source: 'generation' | 'model-drift',
  ) {
    super(
      source === 'generation'
        ? `the model changed between lookup and call (expected generation ${expected}, now ${actual})`
        : `the model drifted to '${modelId}' without a generation bump (still generation ${expected}) — an onChange-coverage gap`,
    );
    this.name = 'ModelChangedError';
    this.expected = expected;
    this.actual = actual;
    this.modelId = modelId;
    this.source = source;
  }
}

/** A model request didn't fit the model's context: one request larger than
 *  the context, or the server's shared KV cache exhausted by concurrent
 *  requests. Discriminate by `name === 'ContextOverflowError'` (it crosses
 *  the extension RPC boundary like `ModelChangedError`). A caller can retry
 *  with a smaller prompt. */
export class ContextOverflowError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ContextOverflowError';
  }
}

/** Thrown to background-lane callers while the lane is closed (or while
 *  the local model is held for another kind). Fail-fast on purpose:
 *  parking the request as a pending promise would pin the caller's entire
 *  async chain — including batches of loaded documents — in memory until
 *  the lane reopens (observed as ~1.5 GB held for a full daytime window).
 *  Workers catch this and DEFER the change to the ledger instead. Lives
 *  here (not in the plane) so a provider can throw the same class. */
export class LaneClosedError extends Error {
  constructor(
    message = 'background inference lane is closed — outside the processing window',
  ) {
    super(message);
    this.name = 'LaneClosedError';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. WORKER — the one feed-consumer role
// ─────────────────────────────────────────────────────────────────────────────

export interface WorkerSession {
  readonly signal: AbortSignal;
  /** Sugar over the Inference plane, pinned to the 'background' lane. */
  inference(prompt: string, opts?: { maxTokens?: number }): Promise<string>;
  /** Vision sugar over the Inference plane, pinned to the 'background' lane. */
  see(
    image: Uint8Array,
    prompt: string,
    opts?: { mime?: string },
  ): Promise<string>;
  /** `see`, plus who described the image (the answering provider and
   *  model), pinned to the 'background' lane. */
  seeWithMeta(
    image: Uint8Array,
    prompt: string,
    opts?: { mime?: string; task?: string },
  ): Promise<{ text: string; providerId: string; modelId: string }>;
  /** OCR sugar over the Inference plane, pinned to the 'background' lane. */
  read(image: Uint8Array, opts?: { mime?: string }): Promise<string>;
  /** ASR sugar over the Inference plane, pinned to the 'background' lane. */
  hear(audio: Uint8Array, opts?: { format?: 'wav' | 'mp3' }): Promise<string>;
  /** Bytes via the document's own source (its `fetchBytes`). */
  fetchBytes(doc: Document): Promise<Uint8Array | null>;
  /** Durable attempt counter for a crash-prone step, keyed per (worker,
   *  document, key). Written immediately, outside the batch, and appends
   *  NO document change (so it never re-feeds the doc). Returns the count
   *  including this attempt. Cleared when the doc's `done` outcome commits. */
  bump(key: string): Promise<number>;
  /** Could a local provider of `kind` still become ready without user
   *  action (downloading, or will auto-install)? False when nothing can. */
  mayBecomeReady(kind: 'see' | 'read'): boolean;
  /** Is a provider of `kind` ready right now? Cheap and synchronous. The
   *  vision worker renders VLM-only rasters at the VLM's edge when no `read`
   *  provider exists (#136-C). Absent = unknown: callers assume one exists. */
  hasProvider?(kind: 'see' | 'read'): boolean;
  /** Bundled workers only (#147 §2): wait for a background admission slot
   *  for ONE CPU-heavy step and resolve to its `release()`. Call it after
   *  the step's input is in hand — never across `fetchBytes`, a network
   *  wait or a retry backoff — and release in a `finally`. Absent = none. */
  admit?(): Promise<() => void>;
  /** Emitted docs are committed by the ENGINE (under the worker's synthetic
   *  account) in the SAME transaction as this worker's cursor. */
  emit(doc: DocumentInput): void;
  /** Write back onto an EXISTING document — committed by the ENGINE in the
   *  SAME transaction as this worker's cursor (see CommitBatch.enrich).
   *
   *  RE-ENTRANCY OBLIGATION: an enrich write-back re-emits the document as a
   *  'document' change on the feed. A worker whose matches() would re-match
   *  its own enrichment MUST guard against re-processing it (e.g. by checking
   *  a metadata marker the enrich sets) or it will loop forever. */
  enrich(e: EnrichInput): void;
  log(level: LogLevel, msg: string): void;
}

/** 'done' advances; 'skip' is terminal (never retried); 'defer' parks the
 *  change for the worker's NEXT scheduled window — the two-pass pattern.
 *  A thrown error retries up to maxAttempts, records 'failed', moves on. */
export type WorkOutcome = 'done' | 'skip' | 'defer' | 'retry';

/** A consumer with a durable cursor over the document feed. Results live in
 *  the module's PrivateDb or come back as documents via emit(). Delivery is
 *  at-least-once: `work` must be idempotent. */
export interface Worker {
  readonly name: string;
  readonly version: number;
  /** 'live' (default) reacts as changes land; a Cadence fires on schedule
   *  with everything since the cursor. */
  readonly schedule?: 'live' | Cadence;
  /** 'propose' turns actions into approval cards instead of executing. */
  readonly review?: 'auto' | 'propose';
  /** Bounded retries for thrown errors (default 3). */
  readonly maxAttempts?: number;
  /** Bundled workers only: the whole job may run on a helping device, which
   *  has the same worker and reaches this one for bytes and attempt counts. */
  readonly lendable?: true;
  /** The inference tasks this worker names. A lendable worker is not lent
   *  while one of them is routed to another provider on this device. */
  readonly tasks?: readonly string[];
  matches(change: Change): boolean; // PURE
  work(change: Change, session: WorkerSession): Promise<WorkOutcome | void>;
}

// ─────────────────────────────────────────────────────────────────────────────
// 6. PROJECTION — the renderer subscribes; nothing is "published" at it
// ─────────────────────────────────────────────────────────────────────────────

/** Renderer state = a pure reducer over the feed. The platform runs it and
 *  ships diffs over IPC tagged with `seq`; a reconnecting window resumes
 *  from its last seq. */
export interface Projection<S> {
  init(read: Query): Promise<S>;
  apply(state: S, changes: Change[]): S; // PURE
  /** false: documents are fed without bodies (see Store.feed `noBody`). */
  documentBodies?: boolean;
  /** Kinds a second, light tail feeds AHEAD of the main feed, so e.g. a new
   *  account reaches the state while a document backlog is still being
   *  worked through. apply() then sees these changes twice, and before the
   *  older document changes around them: it must be idempotent for them and
   *  must ignore documents of an account it does not hold. */
  leadKinds?: Change['kind'][];
}

// ─────────────────────────────────────────────────────────────────────────────
// 7. EXTENSIONS — contributions are return values, capabilities are shape
// ─────────────────────────────────────────────────────────────────────────────

/** NOTE THE ABSENCE of 'db.write': writes to the shared store are return
 *  values (Source batches, Worker emits) committed by the engine. */
export interface SyncCursorWire {
  seq: number;
  cursor: number;
}
/** One account in an offer between devices (sync step 1). `credentials` is a
 *  login: it crosses only the mutually authenticated channel. */
/** One login between devices: JSON text of the credentials, or null for a login
 *  removed on the leader. Versioned by `(epoch, n)`. */
export interface SecretWire {
  accountId: string;
  epoch: number;
  n: number;
  value: string | null;
}

/** The settings a joining device adds to its offer (alpha-cent spec 7.9 rule
 *  6): its user settings by `user_prefs` key, and its installed connectors as
 *  the extension set holds them. */
export interface OfferedSettingsWire {
  prefs: Record<string, unknown>;
  extensions: Record<string, { enabled: boolean; ref?: string }>;
}

export interface OfferedSourceWire {
  source: string;
  identifier: string;
  config: string;
  cadence: string | null;
  credentials: unknown | null;
  owner_device_id: string | null;
}
/** A write that crosses to the leader (multi-device sync, step 3). */
export interface ForwardRequestWire {
  kind: 'ui' | 'core' | 'commit';
  extensionId?: string;
  name: string;
  payload: unknown;
}
export type ForwardResultWire =
  | { ok: true; value: unknown }
  | { ok: false; code: 'no-master' | 'handler'; message: string };

export type LeaseReason =
  | 'solo'
  | 'holder'
  | 'not-signed-in'
  | 'follower'
  | 'fenced'
  | 'pending-approval'
  | 'unjoined'
  | 'no-keystore'
  | 'stale-root';

/** What the lease says about this device right now. */
export interface LeaseSnapshot {
  isMaster: boolean;
  reason: LeaseReason;
  multiDevice: boolean;
  approved: boolean;
  holder: string | null;
  epoch: number;
  priorRenewedAt: number | null;
  priorHolder?: string | null;
}

/** The one leader fact core publishes: whether this device leads. */
export interface SyncRoleWire {
  leader: boolean;
  follower: boolean;
  multiDevice: boolean;
  epoch: number;
  priorRenewedAt: number | null;
  reason: LeaseReason | 'fenced-boot' | 'follower-copy';
}

/** What a host without a sync service reports: this device alone, leading. */
export const LONE_ROLE: SyncRoleWire = {
  leader: true,
  follower: false,
  multiDevice: false,
  epoch: 0,
  priorRenewedAt: null,
  reason: 'solo',
};

/** Where a device stands, from its sync state and the write fence: `alone`
 *  never led with tracking, `leader-fenced` leads but may not write yet. */
export type SyncPhaseWire =
  | 'alone'
  | 'joining'
  | 'leader'
  | 'leader-fenced'
  | 'follower';

export interface SyncStatusWire {
  /** The phase core is in right now (platform 2.24.0). */
  phase: SyncPhaseWire;
  /** This process stepped down from leading and follows after a relaunch
   *  (platform 2.24.0). False again once it leads. */
  steppedDown: boolean;
  /** Device-owned accounts another device owns: they run, and send, there. */
  elsewhere: { source: string; identifier: string; ownerDeviceId: string }[];
  /** True while the lease head is not yet known (always false until Task 11). */
  headPending: boolean;
  role: 'normal' | 'follower';
  tracking: boolean;
  historyId: string | null;
  masterDeviceId: string | null;
  after: SyncCursorWire;
  head: SyncCursorWire;
  schemaVersion: number;
  joining: boolean;
  joined: boolean;
  documents: number;
  /** Accounts other than the synthetic worker, device-owned ones included. */
  accounts: number;
  lastSwap: 'swapped' | 'abandoned' | null;
  /** Size of the old database a join set aside, 0 when none. */
  archiveBytes: number;
  /** The epoch of the master this device last applied from, or led as. */
  epoch: number;
  /** Digest of the copied set this device computed; a follower echoes the one
   *  its master sent. */
  copiedSet: string;
  /** The highest login stamp held: what a follower asks the leader for next. */
  secretsAfter: { epoch: number; n: number };
  /** Where this device's own epoch began, once it has led. */
  grant: { seq: number; cursor: number } | null;
  /** The database file plus its journal: a cheap stand-in for the size of a
   *  snapshot, so a joiner can weigh its disk before anything is built. */
  dbBytes: number;
  /** The id this device told core it is known by, once it has. */
  deviceId: string | null;
  /** Results of this device that wait in the delivery queue for a leader. */
  outbound: { waiting: number };
  /** Settings changed with no leader reachable that still wait to be
   *  delivered; `key` is `core.<pref>`, `core.extensions.<id>` or
   *  `<extension id>.<name>`. */
  queuedSettings: {
    rowId: number;
    key: string;
    value: unknown;
    stuck: boolean;
  }[];
}

export type Cap =
  | 'query'
  | 'net'
  | 'files'
  | 'db'
  | 'ui'
  | 'commands'
  | 'inference'
  | 'events'
  | 'attention'
  /** Sets up lookouts (standing requests the app checks on a schedule and
   *  tells the person about once), through the same operations the AI tools
   *  and the app use (platform 2.26.0). An extension that is not bundled
   *  lists, reads, pauses, resumes, stops and deletes only the lookouts it
   *  set up itself (ownership is by extension id, not by name); a bundled extension can do all of that for every lookout. An extension that is
   *  not bundled can also preview only sources it provides itself (block ids
   *  starting with its own id and a slash), also through a recipe. */
  | 'lookouts'
  /** Reads and writes this extension's own settings, which follow the user to
   *  every device (alpha-cent spec 7.9). */
  | 'prefs'
  /** Keeps one account-wide secret per name, stored in the vault so it follows
   *  the account to every device. Privileged. */
  | 'secrets'
  /** Copies this device's data to and from a sibling. Privileged. */
  | 'sync'
  /** May deliver outbound messages through the host's send pipeline — the
   *  host calls the extension's Sender only AFTER a user confirmation gate;
   *  extensions never initiate sends. Not a host namespace: there is no
   *  host.send.* surface. */
  | 'send'
  /** May create calendar events through the host's event-draft pipeline —
   *  the host calls the extension's CalendarWriter only AFTER a user
   *  confirmation gate (platform 2.16.0). Not a host namespace either. */
  | 'calendar.write'
  /** Privileged, bundled-tier only: run in the main process and receive the
   *  opaque main-process handle as activate()'s extras.mainProcess. Rejected
   *  for marketplace/dev extensions at manifest validation. */
  | 'unsafe.mainProcess';

/** Platform-side OAuth providers an extension source may bind to. The
 *  platform owns the provider's profile (auth URL + token exchange) and
 *  refresher — the extension never sees a client secret.
 *
 *  Single source of truth for the accepted set: the registry
 *  (`oauth-providers.ts`, via `Record<OAuthProviderId, …>`) and the manifest
 *  validator (`manifest.ts`) both derive from this array, so neither can
 *  drift from `OAuthProviderId` or from each other. */
export const OAUTH_PROVIDER_IDS = ['google', 'microsoft', 'github'] as const;
export type OAuthProviderId = (typeof OAUTH_PROVIDER_IDS)[number];

/** A `contributes.sources` entry: a bare source id, or an id plus an OAuth
 *  provider binding — `{ id: 'google-docs', oauth: 'google' }` makes
 *  `auth.oauth(scopes)` work during that source's connect flow and enables
 *  platform-side token refresh during pull. */
export type SourceContribution =
  | string
  | { id: string; oauth: OAuthProviderId };

/** A source that signs in through a platform OAuth provider. Surfaced at
 *  install/update/review consent and on the marketplace detail view — the
 *  user must see that a third-party source will open a provider sign-in
 *  window before install, not only at connect time. */
export interface OAuthSourceBinding {
  id: string;
  provider: OAuthProviderId;
}

/** B3: `contributes.ui[].slot` — the only slot a contribution may declare in
 *  this revision. `'settings-section'` and `'sidebar-item'` are reserved by
 *  the design spec but not implemented; a manifest naming either is an
 *  unknown-slot rejection, same as any other unrecognized value. */
export type UiContributionSlot = 'screen';

/** A contribution's sidebar placement is a SUGGESTION only — the product
 *  decides final group/order/icon/gating and may override any field or
 *  ignore the suggestion entirely (design spec, decision 2). Core never
 *  treats this as authoritative. */
export interface UiNavSuggestion {
  group?: string;
  order?: number;
  icon?: string;
}

/** One `contributes.ui` entry: a bespoke renderer screen, loaded at runtime
 *  from the package's `dist/ui/<id>.js` (any tier; the install consent names it).
 *  `id` is namespaced into the routed view id as
 *  `ext:<extension id>/<id>` (`src/renderer/state/view.ts`'s `ExtView`).
 *  `params` declares the FLAT param keys this view's deep links accept —
 *  there is no nested params bag. */
export interface UiContribution {
  id: string;
  slot: UiContributionSlot;
  title: string;
  nav?: UiNavSuggestion;
  params?: string[];
}

export interface Manifest {
  id: ExtensionId;
  name: string;
  version: string;
  engine: string; // platform semver range
  /** Relative path to the CJS bundle, e.g. 'dist/index.js' — must resolve
   *  inside the extension directory (containment-checked at validation). */
  entry: string;
  /** Optional relative path to a PNG icon inside the package (conventionally
   *  'icon.png' — the marketplace also fetches that fixed path from the repo
   *  root pre-install). Same containment check as `entry`; ≤200 KB. Authors
   *  shipping a brand's mark must use the official, unmodified asset per
   *  that brand's guidelines. */
  icon?: string;
  contributes: {
    sources?: SourceContribution[];
    tools?: string[];
    /** Source ids this extension provides an outbound Sender for — []
     *  for none. Required since platform 2.0.0. */
    senders: string[];
    /** Source ids this extension provides a CalendarWriter for (platform
     *  2.16.0). Optional: absent = none. */
    calendarWriters?: string[];
    /** Source ids whose connector moves a login into the vault itself before
     *  it is copied to another device (platform 2.18.0). Optional. */
    prepareExport?: string[];
    commands?: Array<{ id: string; title: string }>;
    /** Names of the lookout source blocks activate() may return; the block id
     *  is `<extension id>/<name>` (platform 2.26.0). Optional. */
    lookoutBlocks?: string[];
    /** Names of the lookout recipes activate() may return (platform 2.26.0). */
    lookoutRecipes?: string[];
    /** B3: renderer screens this extension contributes. Bundled tier only;
     *  requires the `ui` cap. See `manifest.ts`'s `parseManifest` for the
     *  enforced rules and `UiContribution` above for the shape. */
    ui?: UiContribution[];
  };
  caps: Cap[];
  /** Declarative database descriptor path, required when caps includes db. */
  database?: { schema: string };
  /** Multi-device sync (platform 2.18.0): which of this extension's
   *  `ui.handle` names are writes. On a follower `forward` names are run by the
   *  leader and `deliver` names wait in the durable queue. */
  sync?: { forward?: string[]; deliver?: string[] };
  /** Platform 2.3.0: read-only local folders this extension asks to read —
   *  always an array (`[]` when the manifest declares none). External tier
   *  only; requires the `files` cap. Bound into consent via
   *  `ConsentRecord.fileRoots`. */
  fileRoots: DeclaredFileRoot[];
}

/** A local folder a marketplace extension declares it will read. `path` is
 *  home-relative (`~/…`) and shown verbatim on the consent modal. */
export interface DeclaredFileRoot {
  id: string;
  path: string;
  purpose: string;
}

/** What consent records of a declared root: `purpose` is display copy. */
export type ConsentedFileRoot = Pick<DeclaredFileRoot, 'id' | 'path'>;

/** Declarative database shape and immutable migration history published by a
 * connector as `database.schema` (normally `dist/database.json`). */
export interface PluginDatabaseDescriptor {
  format: 1;
  objects: { name: string; kind: 'table' | 'index' | 'view' | 'trigger' }[];
  modules: {
    name: string;
    migrations: { version: number; statements: string[] }[];
  }[];
  legacy: {
    tables: { name: string; columns: string[] }[];
    versionTable?: string;
    userVersionModule?: string;
  };
}

/** A tool on the outward MCP surface. `call` captures the module's caps via
 *  closure — the tool reaches exactly as far as the user consented. */
export interface McpTool {
  readonly name: string; // 'find_receipts', 'archive_thread'
  readonly description: string;
  readonly inputSchema: unknown; // JSON Schema
  /** Advisory reach label, defaulting to 'standard'; 'powerful' marks
   *  raw-SQL-class tools. It is METADATA ONLY: the registry surfaces it to
   *  clients on `tools/list` as `_meta.tier` (registry.ts) so a
   *  consent-aware client can tell the two apart, and nothing else reads it.
   *  There is no consent gate behind it — a 'powerful' tool is listed and
   *  callable exactly like a 'standard' one, and a tool's reach is bounded
   *  solely by the caps its module was granted at install. */
  readonly tier?: 'standard' | 'powerful';
  /** Calls run as foreground work (pausing background ingest) unless a tool
   *  sets this to false — for a tool that waits on that very work (`refresh`). */
  readonly foreground?: boolean;
  /** When true, `digital_memory_info` calls this tool with no arguments and
   *  includes the result under `more[<tool name>]`, so a client sees what the
   *  tool offers without a separate call. The tool must answer a call with
   *  `{}` quickly and with a small result. */
  readonly overview?: boolean;
  call(args: Record<string, unknown>): Promise<unknown>;
}

/** @deprecated Use PluginDb. Kept as a source-compatible name while the
 * platform moves all plugins onto the shared worker-backed database. */
export type PrivateDb = PluginDb;

/** Host-stamped provenance for a delivered event. `from` is the emitter's
 *  extension id (or the literal 'platform' for platform-emitted events),
 *  stamped by the host at emit time — never read from, defaulted from, or
 *  overridable by the payload or by any argument the emitting extension
 *  supplies. `at` is the host's `Date.now()` at the moment of emission.
 *  Plain data: it must survive the fork boundary (structured clone /
 *  `serialization: 'advanced'`) unchanged, so it carries no methods and no
 *  class identity. */
export interface EventMeta {
  from: string;
  at: number;
}

export interface CapSurfaces {
  query: { query: Query };
  /** The platform's fetch — shared retry/backoff applies by default. */
  net: { net: PluginNet };
  files: { files: ScopedFiles };
  db: { db: PrivateDb };
  ui: {
    ui: {
      notify(msg: string, level?: LogLevel): void;
      /**
       * B1 (host-owned renderer eventing): registers a renderer-callable
       * handler for `name`, reachable through the host's `ext:invoke` IPC
       * channel. Resolves ONLY once the host has acknowledged the
       * registration — never optimistically — and rejects if `name` is
       * already registered (by this extension or another live incarnation
       * of it), or if this extension's tier denies `ui.handle` (external
       * tier; declaring the `ui` cap still permits `notify`). The
       * resolved disposer removes only this registration; calling an old
       * disposer after the name has been registered again is a no-op. Removal
       * suppresses local dispatch immediately and rolls it back if the host
       * acknowledgement rejects. A same-key handle also rejects while the
       * registration or its removal is pending.
       */
      handle(
        name: string,
        fn: (payload: unknown) => unknown | Promise<unknown>,
      ): Promise<() => Promise<void>>;
      /** Removes a previously registered handler. Local-first: this
       *  extension stops serving `name` immediately, even while the host
       *  notification that follows is still in flight. A rejected host
       *  notification is propagated and restores the local handler. */
      unhandle(name: string): Promise<void>;
      /** Pushes an unsolicited event to every renderer window over the
       *  host's `ext:push` channel. Does not require a prior `handle()`
       *  for `name`. External tier: denied, like handle/unhandle. */
      broadcast(name: string, payload: unknown): Promise<void>;
      /** Calls one of THIS extension's own `handle` names through the host, so
       *  a write named in the manifest's `sync` block is forwarded or queued on
       *  a follower and runs locally on the leader (multi-device sync). */
      call(name: string, payload: unknown): Promise<unknown>;
    };
  };
  commands: {
    commands: {
      register(id: string, handler: (args: unknown) => unknown): () => void;
    };
  };
  /** Real-time model access ('interactive' lane by default) — for commands
   *  and tools. `lane()` is extension-facing ONLY: it is not a member of
   *  `Inference` itself (the plane cannot resolve `LaneState` on its own —
   *  see `InferencePlane.setLanePolicy`), so it lives here, on the surface
   *  the extension boundary hands out, not on the base contract that
   *  `InferencePlane`/`EngineDeps` also implement. */
  inference: { inference: ExtensionInference };
  /** Lifecycle + cross-extension signals ONLY. Data changes are the feed. */
  events: {
    events: {
      /** `meta` is additive: a one-argument `(payload) => void` listener
       *  keeps compiling and running unchanged — `meta.from` is there for
       *  a listener that wants to know who sent it. */
      on(
        event: string,
        cb: (payload: unknown, meta: EventMeta) => void,
      ): () => void;
      emit(event: string, payload: unknown): void;
    };
    /** Background jobs (platform 2.23.0), see `extension-jobs.ts`: a timer,
     *  a due time, a corpus change or an event wakes a job; core supplies
     *  who leads, the power rule (parked on battery while warm), the wake
     *  from sleep, and stops the jobs when the extension is deactivated. */
    jobs: {
      create(opts?: {
        /** The extension's own leader gate; left out, core's answer. */
        role?: import('./extension-jobs').JobsRole;
        log?: (level: 'warn', message: string) => void;
      }): import('./extension-jobs').Jobs;
    };
  };
  lookouts: {
    lookouts: {
      /** The blocks and recipes a lookout can be built from. */
      catalog(): Promise<LookoutCatalog>;
      /** Checks a lookout and shows a sample; saves a draft, nothing live. An
       *  extension that is not bundled is refused a source that is not its own
       *  (`<its title> can only use its own lookout sources.`), whether it
       *  comes from a definition or a recipe. With `lookoutId` the draft is a
       *  change to that lookout: creating it adds a new version of the same
       *  lookout (same source block and recipe only; never an ended, deleted or
       *  another extension's lookout). */
      preview(input: PreviewInput): Promise<PreviewResult>;
      /** Creates the lookout the person agreed to, from a preview's draft. */
      create(draftId: string): Promise<Lookout>;
      list(): Promise<LookoutListEntry[]>;
      get(id: string): Promise<LookoutDetail | null>;
      manage(
        id: string,
        action: 'pause' | 'resume' | 'stop' | 'delete',
      ): Promise<Lookout>;
    };
  };
  attention: {
    attention: {
      publish(
        items: readonly AttentionItemWire[],
      ): Promise<{ rejected: { id: string; reason: string }[] }>;
      resolve(
        id: string,
        revision?: number,
      ): Promise<{ rejected: { id: string; reason: string }[] }>;
    };
  };
  /** Settings that belong to the user: stored under `<extension id>.<name>`
   *  in the copied `user_prefs` table, so they reach every device. */
  prefs: {
    prefs: {
      /** `undefined` when nothing was saved under `name`. `name` is one word
       *  without dots. */
      get(name: string): Promise<unknown | undefined>;
      /** Rejects for a value that is not JSON. On a device that is not the
       *  master the master stores it; rejects when it can't be reached. */
      set(name: string, value: unknown): Promise<void>;
      /** Called when another device changed one of this extension's settings. */
      onChange(cb: (name: string, value: unknown) => void): () => void;
    };
  };
  /** Account-wide secrets, bundled-tier only. Stored as the vault row
   *  `secret:<extension id>:<name>`, so they travel to followers like a login.
   *  `name` matches `/^[a-z0-9-]{1,40}$/`. */
  secrets: {
    secrets: {
      /** `null` when nothing was stored under `name`. */
      get(name: string): Promise<string | null>;
      /** Rejects with `SyncReadOnly` on a device that is a read-only copy. */
      put(name: string, value: string): Promise<void>;
      /** Called after this extension's own `put` and when a secret of this
       *  extension arrives from the leader. */
      onChange(cb: (name: string) => void): () => void;
    };
  };
  /** Privileged, bundled-tier only (alpha-cent spec 7.6). */
  sync: {
    sync: {
      status(): Promise<SyncStatusWire>;
      buildDelta(
        after: SyncCursorWire,
        out: string,
        capBytes: number,
        /** The epoch the asker last applied from; absent, nothing is rewound. */
        fromEpoch?: number,
      ): Promise<
        | {
            status: 'ok';
            target: SyncCursorWire;
            rows: number;
            bytes: number;
            sha256: string;
          }
        | { status: 'too-large' }
      >;
      buildSnapshot(
        out: string,
      ): Promise<{ bytes: number; target: SyncCursorWire; sha256: string }>;
      applyDelta(
        stagePath: string,
        /** `pullStartedAt`: when the pull that fetched the stage began (ms). */
        opts?: { pullStartedAt?: number },
      ): Promise<{
        applied: number;
        target: SyncCursorWire;
        tables: string[];
        /** The `user_prefs` keys the delta upserted or deleted. */
        prefKeys: string[];
      }>;
      /** After `applyDelta` rejected with `code === 'search-index'`: rebuilds
       *  the search index, at most once a day (`'skipped'` inside that). */
      repairSearchIndex(): Promise<'repaired' | 'skipped'>;
      prepareSwap(
        file: string,
        sha256: string,
        masterDeviceId: string,
        opts?: { markId: string; attempt: number },
      ): Promise<'ready' | 'no-disk' | 'invalid' | 'pending'>;
      discardForeignPending(
        markId: string,
        attempt: number,
      ): Promise<'dropped-swap' | 'dropped-restore' | 'none' | 'own'>;
      swapStatus(): Promise<{
        pending: 'swap' | 'restore' | null;
        outcome: 'ok' | 'failed' | null;
        markId: string | null;
        attempt: number | null;
      }>;
      clearSwapStatus(markId: string, attempt: number): Promise<void>;
      prepareRestore(): Promise<'ready' | 'no-archive'>;
      /** Stores the id and, once on a device that never joined, claims its
       *  device-owned accounts under `<identifier>#<id8>`. */
      setDeviceId(id: string): Promise<void>;
      /** What each device is called, from the device list. */
      setDeviceNames(
        list: { deviceId: string; label: string }[],
      ): Promise<void>;
      beginJoin(): Promise<void>;
      exportSources(toDevice: string): Promise<OfferedSourceWire[]>;
      /** Does this device hold a login it could move? Reads only; moves nothing. */
      hasMoveableLogins(): Promise<boolean>;
      /** The joiner's user settings and connectors, for the offer (spec 7.9). */
      exportSettings(): Promise<OfferedSettingsWire>;
      /** The master adds what it lacks; a repeated `offerId` changes nothing. */
      importSettings(
        offerId: string,
        settings: OfferedSettingsWire,
      ): Promise<{ prefs: string[]; extensions: string[] }>;
      finishJoin(): Promise<void>;
      leaveJoin(): Promise<void>;
      forgetMoved(): Promise<void>;
      canAcceptSources(): Promise<boolean>;
      importSources(
        offerId: string,
        list: OfferedSourceWire[],
        from: string,
      ): Promise<{
        created: string[];
        existing: string[];
        needsConnector: string[];
      }>;
      /** Logins stamped above `after`, decrypted in main (alpha-cent spec 7.8). */
      exportSecrets(after: { epoch: number; n: number }): Promise<SecretWire[]>;
      /** Stores logins from the leader; follower only. */
      importSecrets(list: SecretWire[]): Promise<{ applied: number }>;
      isBusy(): Promise<string | null>;
      /** The lease snapshot registration last reported (spec K2). */
      setLease(s: LeaseSnapshot): Promise<void>;
      /** Starts leading, no restart (alpha-cent spec 7.8): promotes a follower
       *  (left fenced, head pending) or seeds a lone device.
       *  `relayImported: false` skips re-sending rows applied as a follower: no
       *  other joined device could lack them. Default true. */
      lead(opts: { epoch: number; relayImported?: boolean }): Promise<void>;
      /** The one exit from the fence. */
      open(kind: 'head-acked' | 'lease'): Promise<void>;
      /** Stops leading; the caller relaunches. */
      demote(masterDeviceId: string): Promise<void>;
      /** Follower, joining or fenced. */
      readOnly(): Promise<boolean>;
      deleteArchive(): Promise<void>;
      /** Installs how a follower's write reaches the leader (step 3). A
       *  function, so it works for a host that shares the main process
       *  (remote-mcp is one); null removes it. */
      setForwarder(
        f: ((req: ForwardRequestWire) => Promise<ForwardResultWire>) | null,
      ): Promise<void>;
      /** The leader runs a forwarded request; a follower refuses. */
      runForwarded(req: ForwardRequestWire): Promise<ForwardResultWire>;
      /** Sends what waits in the delivery queue, or runs it here after a
       *  promotion. */
      drainOutbound(): Promise<{ sent: number; waiting: number }>;
      /** Settings waiting for a leader, one per key. */
      queuedSettings(): Promise<
        { rowId: number; key: string; value: unknown; stuck: boolean }[]
      >;
      /** Drops a waiting setting (never a data row). */
      discardQueued(rowId: number): Promise<void>;
      /** Primary keys the swap kept for a plugin's owner-capture table, by
       *  the plugin's id and the table's logical name (platform 2.25.0;
       *  before, one stored table name). */
      retained(plugin: string, table: string): Promise<string[]>;
      /** In-process only (it takes functions): another device of the account
       *  answers this one's background AI calls. Null removes it. */
      setAiLender(l: InferenceLender | null): Promise<void>;
      /** In-process only: another device runs whole jobs of this one's
       *  lendable workers. Null removes it. */
      setWorkLender(l: WorkLender | null): Promise<void>;
      /** In-process only: runs one job lent by the leader on this device's
       *  own worker; nothing is written here. */
      runLentWork(job: LentJob, io: LentJobIo): Promise<LentJobResult>;
      /** In-process only (it takes a function): how core asks for a pull from
       *  the leader now, after a change this copy relayed. Null removes it. */
      setPuller(f: (() => Promise<void>) | null): Promise<void>;
      /** What this device can run itself, and whether it is free to. */
      aiFitness(): Promise<AiFitness>;
      /** Answers one call lent by the leader, on this device's own
       *  providers (never a remote one). */
      runAiCall(call: {
        kind: InferenceKind;
        payload: unknown;
      }): Promise<{ value: unknown; providerId: string; modelId: string }>;
    };
  };
  /** Host-initiated only — no extension→host surface. */
  send: {};
  'calendar.write': {};
  /** Privileged, bundled-tier only: main-process handle passed as
   *  extras.mainProcess in activate(), not as a host surface. */
  'unsafe.mainProcess': {};
}

/** The public `sync` surface of an extension host. */
export type SyncSurface = CapSurfaces['sync']['sync'];

/** THE list of public sync methods: the host builder, the RPC allowlist and
 *  the tests all iterate it. Main-only members of the sync service (`close`,
 *  `onApplied`, `onRole`, `setRunners`, ...) are deliberately not here.
 *  `setForwarder` takes a function, so it only works for the in-process host:
 *  a forked host cannot pass one over the RPC wire. */
export const SYNC_SURFACE_METHODS = [
  'status',
  'buildDelta',
  'buildSnapshot',
  'applyDelta',
  'repairSearchIndex',
  'prepareSwap',
  'prepareRestore',
  'swapStatus',
  'discardForeignPending',
  'clearSwapStatus',
  'setDeviceId',
  'setDeviceNames',
  'beginJoin',
  'exportSources',
  'hasMoveableLogins',
  'exportSettings',
  'importSettings',
  'finishJoin',
  'leaveJoin',
  'forgetMoved',
  'canAcceptSources',
  'importSources',
  'exportSecrets',
  'importSecrets',
  'isBusy',
  'setLease',
  'lead',
  'open',
  'demote',
  'readOnly',
  'deleteArchive',
  'setForwarder',
  'runForwarded',
  'drainOutbound',
  'retained',
  'queuedSettings',
  'discardQueued',
  'setAiLender',
  'setWorkLender',
  'runLentWork',
  'setPuller',
  'aiFitness',
  'runAiCall',
] as const satisfies readonly (keyof SyncSurface)[];

// Compile-time cover check: a key added to the type but not the list fails here.
type _SyncMissing = Exclude<
  keyof SyncSurface,
  (typeof SYNC_SURFACE_METHODS)[number]
>;
export const _syncSurfaceCovered: _SyncMissing extends never ? true : never =
  true;

export interface BaseHost {
  self: { id: ExtensionId; dataDir: string };
  log(level: LogLevel, msg: string): void;
  /** The one leader fact. Not a capability: every host has it. The
   *  platform event `sync.role` fires on every change. */
  role: { get(): Promise<SyncRoleWire> };
}

type UnionToIntersection<U> = (
  U extends unknown ? (u: U) => void : never
) extends (i: infer I) => void
  ? I
  : never;

/** A host whose SHAPE is its grants — an ungranted namespace does not exist. */
export type HostFor<G extends Cap> = BaseHost &
  UnionToIntersection<CapSurfaces[G]>;

/** THE one plugin type. activate() returns any MIX of contributions, which
 *  share module state via closure. */
export interface ExtensionModule<G extends Cap = Cap> {
  activate(
    host: HostFor<G>,
    /** Bundled-tier only: set when granted caps include 'unsafe.mainProcess'
     *  AND the child runtime was given a mainApi handle. Undefined otherwise
     *  — including always for out-of-process (forked) children. */
    extras?: { mainProcess: unknown },
  ): Promise<{
    sources?: Source[];
    tools?: McpTool[];
    /** Senders keyed by SOURCE id — each must be listed in
     *  contributes.senders and its source contributed by this extension. */
    senders?: Record<string, Sender>;
    /** Calendar writers keyed by SOURCE id — each must be listed in
     *  contributes.calendarWriters and its source contributed by this
     *  extension (platform 2.16.0). */
    calendarWriters?: Record<string, CalendarWriter>;
    /** Lookout source blocks by name, each declared in
     *  `contributes.lookoutBlocks` (platform 2.26.0). Extensions contribute
     *  SOURCE blocks only in this version (and recipes without steps or
     *  endings); anything else is skipped with a warning. `decl` is the block's
     *  description (the id is `<extension id>/<name>`); `poll` is asked on the
     *  lookout's schedule and answers plain JSON. */
    lookoutBlocks?: Record<
      string,
      {
        decl: Omit<LookoutBlockDecl, 'id'>;
        poll(input: SourcePollInput): Promise<SourcePollResult>;
      }
    >;
    /** Lookout recipes by name, each declared in
     *  `contributes.lookoutRecipes` (platform 2.26.0). */
    lookoutRecipes?: Record<string, Omit<LookoutRecipeDecl, 'id'>>;
  }>;
  deactivate?(): void | Promise<void>;
}

/** Runtime status of an installed extension, projected into AppState. */
export type ExtensionStatus =
  | 'disabled'
  | 'needs-consent'
  | 'activating'
  | 'activated'
  | 'errored';

export interface ExtensionSnapshot {
  id: string;
  name: string;
  version: string;
  origin: 'marketplace' | 'dev' | 'bundled';
  enabled: boolean;
  status: ExtensionStatus;
  error?: string;
  caps: Cap[];
  sourceIds: string[];
  /** Sources bound to a platform OAuth provider — rendered alongside caps
   *  wherever permissions are shown (marketplace detail, review consent). */
  oauthSources: OAuthSourceBinding[];
  /** data:image/png;base64 URI of the manifest icon, loaded from the
   *  installed dir — absent when the manifest declares none. */
  iconDataUrl?: string;
  ref?: string;
  /** B3: this extension's validated `contributes.ui` entries — the ONLY way
   *  routing metadata reaches the renderer (no separate IPC channel, no
   *  extension-main catalog bootstrap). The real projection
   *  (`extension-platform.ts`'s `snapshot()`) always populates this as an
   *  array, `[]` for none, never omitting it — optional here only so the
   *  many pre-existing test fixtures that build an `ExtensionSnapshot`
   *  literal without this field keep compiling unchanged. */
  ui?: UiContribution[];
  /** Local folders this extension declares (platform 2.3.0) — shown where
   *  permissions are reviewed. Always an array from the real projection;
   *  optional for the same fixture reason as `ui`. */
  fileRoots?: DeclaredFileRoot[];
  /** Main's stamp of the latest entry into 'activated' — the renderer's
   *  reload key for contributed pages. */
  activatedAt?: string;
  /** #137: the host is soft-stopped (no process) while every contribution
   *  stays registered; the next call wakes it. Status stays 'activated'.
   *  Present only when true. */
  dormant?: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// 8. PLATFORM SERVICES — prefs, logs, mcp, the canonical projection
// ─────────────────────────────────────────────────────────────────────────────

/** Get-started checklist latches — nullable ISO timestamps, set once by the
 *  main process when each step's real signal fires. "Ever completed": a later
 *  disconnect/removal never un-checks a step. */
export interface OnboardingPrefs {
  sourceBackfilledAt: string | null; // step 1 — any account reaches 'live'
  mcpConnectedAt: string | null; // step 2 — first MCP client connected
  firstQueryAt: string | null; // step 3 — first tools/call served
  dismissedAt: string | null; // manual Skip
}

export interface CalendarPrefs {
  defaultCalendar: { accountId: string; calendarId: string } | null;
  /** Local "HH:MM"; days are ISO weekdays, 1 = Monday … 7 = Sunday. */
  workingHours: { start: string; end: string; days: number[] } | null;
  /** IANA zone; null = the system zone. */
  timeZone: string | null;
}

/** App-level settings — not per-account (Account.config), not per-extension
 *  (PrivateDb). */
export interface AppPrefs {
  theme: 'system' | 'light' | 'dark';
  logLevel: LogLevel;
  launchAtLogin: boolean;
  showInMenuBar: boolean;
  processing: { enabled: boolean; window: 'always' | 'night' | 'idle' };
  /** Local model management: `override` pins a catalog model id ('auto' =
   *  hardware tier), `autoInstall` lets deferred vision work trigger the
   *  download (a Settings Cancel sets it false). */
  models: { override: string; autoInstall: boolean };
  onboarding: OnboardingPrefs;
  /** Outbound confirmation default for every account without a per-account
   *  override. 'chat' (mode C) is a deliberate GLOBAL opt-in here (decision
   *  2026-07-27) — the per-account setting offers only review/link and acts
   *  as the opt-out for individual accounts. */
  outbound: { defaultMode: ConfirmMode };
  /** Calendar drafting (platform 2.16.0). Nulls = defaults: the only
   *  account's primary calendar, 09:00–18:00 Mon–Fri, the system zone. */
  calendar: CalendarPrefs;
  /** Product feature switches. A missing key means "not decided": the
   *  product applies its own default. Core knows no feature names. */
  features: Record<string, boolean>;
  /** Heads-ups from AI apps: the client names the person muted (at most 50).
   *  A muted app's heads-up is still listed, but tells nobody. */
  headsup: { muted: string[] };
}

export interface Prefs {
  get(): AppPrefs;
  patch(p: Partial<AppPrefs>): Promise<void>; // deep-merge; sanitized on load
  onChange(cb: (p: AppPrefs) => void): () => void;
}

/** ONE log sink. The MCP call audit rides it too (scope 'mcp.call'). */
export interface LogRecord {
  ts: string;
  level: LogLevel;
  scope: string; // 'engine' | 'source:gmail' | 'worker:…' | 'mcp.call'
  msg: string;
  fields?: Record<string, unknown>;
}

export interface LogStore {
  tail(opts?: { scope?: string; level?: LogLevel }): AsyncIterable<LogRecord[]>;
  export(): Promise<string>; // zip path, for a bug report
}

/** One MCP tool call as seen by the user-facing activity feed — the
 *  enriched sibling of the raw 'mcp.call' LogSink audit. Written to
 *  <dataDir>/mcp-activity.jsonl by BOTH processes (main for HTTP sessions,
 *  the mcpStdio sibling for client-spawned stdio); read only by main.
 *  See src/main/core/mcp/activity.ts. */
export interface McpActivityRecord {
  ts: string; // ISO timestamp
  /** 'remote' = served through the product's public handler; 'agent' =
   *  a hosted agent acting for the user. */
  transport: 'http' | 'stdio' | 'remote' | 'agent';
  client: string | null; // MCP initialize clientInfo.name, e.g. "claude-desktop"
  tool: string;
  ok: boolean;
  ms: number;
  summary: string; // one human line, e.g. `search "invoices" → 12 hits`
  detail?: string[]; // document titles touched (absent when none)
  error?: string; // present when ok === false
}

/** The key the local server is written under in an app's MCP settings —
 *  by the one-click writer and in the manual-setup snippets alike. Kept
 *  distinct from the legacy 'Kia' key: a fresh app identity, not a silent
 *  takeover of an existing Kia entry in a shared config file. */
export const MCP_SERVER_KEY = 'KIAgent';

/** Records kept/replayed by the activity feed — the file's rotation target
 *  and the renderer's list cap (shared: the renderer can't import main). */
export const MCP_ACTIVITY_RECENT_MAX = 200;

/** THE canonical renderer projection — shipped by the platform so main and
 *  renderer cannot drift. Derived fields live in init() and apply() only. */
export interface AppState {
  accounts: Array<{
    account: Account;
    docCount: number;
    recent: Array<{ id: DocumentId; title: string | null; ts: string }>;
  }>;
  processing: {
    pending: number;
    done: number;
    skipped: number;
    failed: number;
    /** Why background local work is (not) running right now. */
    lane: LaneState;
    /** Scans/images not yet read plus pictures and pages not yet described
     *  (core/local-processing-stats.ts `localWaitingCount`); null
     *  until the first count lands — never read it as 0. */
    waiting: number | null;
    /** Local model calls executing now, in start order. */
    active: ActiveCall[];
    /** A local model download in flight, if any. */
    download: { providerId: string; pct: number } | null;
  };
  mcp: { port: number | null; clients: number };
  identity: Identity | null;
  prefs: AppPrefs;
  extensions: ExtensionSnapshot[];
  /** False until the feed projection's first init() snapshot has been
   *  applied. Boot seeds `accounts: []` before that snapshot lands (which
   *  can take seconds on a big corpus), so renderers use this to
   *  distinguish "still hydrating" from "genuinely no sources" rather than
   *  reading an empty `accounts` array as the latter. */
  ready: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────
// 9. ENGINE & SCHEDULER
// ─────────────────────────────────────────────────────────────────────────────

/** A projection's handle: `reinit()` reads the state again from current rows.
 *  For writes that never reach the feed, such as a follower applying a delta
 *  from its leader. Calls while a read is pending fold into it. */
export interface ProjectionHandle extends Handle {
  reinit(): void;
}

export interface Handle {
  readonly status: SyncStatus;
  /** The per-consumer ledger — drives the processing UI. */
  stats(): Promise<{
    pending: number;
    done: number;
    skipped: number;
    failed: number;
    deferred: number;
  }>;
  stop(): Promise<void>;
}

/** What the sign-in half of a connect produced: enough for the device that
 *  writes to create the account. A read-only copy sends it to the leader. */
export interface Connected {
  sourceId: string;
  identifier: string;
  config: Record<string, unknown> | undefined;
  /** The login the flow captured, merged with what the source returned. */
  credentials: Credentials | null;
  /** The person chose folders in this flow, so a known account's scope is
   *  replaced, not kept. */
  usedPicker: boolean;
}

/** The one state machine. Owns transactional commits, parent resolution,
 *  status transitions, retry/backoff, cadence, and feeding workers +
 *  projections. Commit-path pipeline: convert → detect languages → index. */
export interface Engine {
  connect(source: Source, auth: AuthChannel): Promise<Account>;
  run(account: Account): Handle; // pull → commit, forever
  /** Stop the sync, then ONE transactional cascade via `removeAccount`. */
  remove(account: AccountId): Promise<void>;
  attach(worker: Worker): Handle; // tail feed → work; cursor journaled
  project<S>(
    projection: Projection<S>,
    onDiff: (state: S, seq: Seq) => void,
  ): ProjectionHandle;
  readMessageEvidence(
    input: MessageEvidenceReadInput,
  ): Promise<MessageEvidenceReadResult>;
}

export interface MessageEvidenceReadInput {
  documentId: DocumentId;
  expectedContentHash: string;
  authors: string[];
}

export interface MessageEvidenceReadResult {
  status: 'ok' | 'unsupported' | 'unavailable' | 'stale';
  messages: import('./message-evidence').MessageEvidenceV1[];
}

/** The live signals ALL throttling derives from — one place. */
export interface SchedulerEnv {
  onBattery: boolean;
  thermal: 'nominal' | 'fair' | 'serious';
  appFocus: 'focused' | 'unfocused' | 'hidden';
  userActive: boolean;
}

/** Why the background inference lane is (or isn't) open right now. Every
 *  non-'open' value is a reason the UI can name — without this, queued work
 *  parked on a closed lane looks like a dead pipeline. */
/** A local model call kind, as the inference plane names them. */
export type ActiveCallOp = InferenceKind;
/** One local model call executing now (AppState.processing.active). */
export interface ActiveCall {
  op: ActiveCallOp;
  task: string | null;
}

/** Why background work may or may not run right now. Contract (platform
 *  2.8.0): ONLY `'open'` permits background admission — every other value,
 *  including values added in later versions, means closed. */
export type LaneState =
  | 'open'
  | 'disabled'
  | 'battery'
  | 'until-idle'
  | 'until-night'
  /** Weak host (few cores / ≤8 GiB / local model on CPU) while any account
   *  is still in its initial backfill. */
  | 'until-synced';

/** The ONE timing authority — nothing else owns a timer. Durable:
 *  lastRun/nextRun persist; a missed window catches up on boot. */
export interface Scheduler {
  readonly env: SchedulerEnv;
  jobs(): Promise<
    Array<{
      id: string; // 'source:gmail:acc123' | 'worker:drive-organizer'
      cadence: Cadence;
      lastRun: string | null;
      nextRun: string | null;
    }>
  >;
  trigger(id: string): Promise<void>; // "Sync now" / "Run now"
}

/** The platform event that says a heads-up was added with notify on. */
export const ATTENTION_NOTIFY = 'attention.notify';

export interface AttentionNotifyPayload {
  id: string;
  title: string;
  detail: string | null;
  from: string;
}

/** Events only a bundled extension may subscribe to. */
export const BUNDLED_ONLY_EVENTS: readonly string[] = [
  'attention.notify',
  'lookouts.fired',
];
