import type {
  Account,
  AccountId,
  AppPrefs,
  AppState,
  Cadence,
  Cap,
  CreatedEvent,
  DeclaredFileRoot,
  Document,
  DocumentId,
  EventIntent,
  EventPatch,
  FolderCount,
  FolderNode,
  Identity,
  LogLevel,
  LogRecord,
  McpActivityRecord,
  OAuthSourceBinding,
  InferenceKind,
  OutboxStatus,
  ProviderStatus,
  Query,
  RecentExtraction,
  Seq,
  SourceDescriptor,
  UiContribution,
} from './contracts';
import type { AttentionItemWire } from './attention';
import type {
  Lookout,
  LookoutCatalog,
  LookoutDetail,
  LookoutListEntry,
  PreviewInput,
  PreviewResult,
} from './lookouts';
import {
  PRODUCT_INVOKE_CHANNELS,
  PRODUCT_PUSH_CHANNELS,
  type ProductInvokes,
  type ProductPushes,
} from './composition';
import type { ExtErrorCode } from './source-errors';

/**
 * The renderer ↔ main contract. One projection push carries ALL live app
 * state; the invoke channels are commands and page-local reads. (The legacy
 * app needed 85 channels; the feed/projection design needs these.)
 */

/** An event draft as the Outbox shows it — the wire mirror of main's
 *  `EventDraftView` (calendar-out/types.ts), so the renderer imports nothing
 *  from main. Only draft|failed|unknown rows are ever listed. */
export interface CalendarDraftView {
  id: string;
  accountId: AccountId;
  revision: number;
  payload: Omit<EventIntent, 'accountId' | 'idempotencyKey' | 'kia'>;
  status:
    | 'draft'
    | 'creating'
    | 'created'
    | 'failed'
    | 'discarded'
    | 'expired'
    | 'unknown';
  error: string | null;
  createdAt: string;
  expiresAt: string;
  calendarName: string | null;
  accountEmail: string | null;
  /** The review page's When line ("Tue 3 Nov, 18:00–19:30 (Europe/Berlin)"),
   *  built in main so the sheet and the page never word it differently. */
  when: string;
  source: { title: string | null; createdAt: string | null } | null;
  similarEvents: {
    kind: 'event' | 'draft';
    title: string;
    start: string;
    calendar: string;
  }[];
}

/** `daySection()` output: escaped markup from day-view-html.ts. */
export interface CalendarDayView {
  revision: number;
  html: string;
  lineHtml: string;
  busyClash: boolean;
}

export type CalendarConfirmOutcome =
  | { kind: 'created'; event: CreatedEvent }
  | { kind: 'failed' | 'unknown'; error: string }
  | { kind: 'changed' | 'gone' | 'discarded' };

/** The outcome of changing an existing event; `reason` is a sentence for
 *  the user (never an error code). */
export type CalendarUpdateOutcome =
  | { ok: true }
  | { ok: false; reason: string };

/** A calendar an event can be added to (mirror of main's CalendarListItem). */
export interface CalendarListEntry {
  accountId: AccountId;
  accountEmail: string;
  source: string;
  calendarId: string;
  name: string;
  primary: boolean;
  shared: boolean;
  timeZone: string | null;
  indexed: boolean;
  canWrite: boolean;
  isDefault: boolean;
  note?: string;
}

/** Pushed to every window on each projection diff. `seq` is the feed
 *  position the state reflects; `rev` is the broadcast ordering counter
 *  (patches to non-feed slices re-push with the same seq but a higher rev). */
export interface AppStatePush {
  state: AppState;
  seq: Seq;
  rev: number;
}

/** Interactive connect-flow events (AuthChannel surfaced to the renderer).
 *  Every variant carries `flowId`: the renderer routes on `evt.flowId !==
 *  flowId` (`AddSourcePanel.tsx:83`), a union-wide property access that a
 *  flowId-less variant would break with TS2339. `flowId` is a plain `string`
 *  here and everywhere (A-6) — main's branded `Id<'flow'>` assigns into it. */
export type ConnectEvent =
  | { flowId: string; kind: 'status'; msg: string }
  | { flowId: string; kind: 'qr'; qr: string }
  | { flowId: string; kind: 'prompt'; requestId: string; schema: unknown }
  /** AuthChannel.pickFolders / FolderSelectionChannel.pickFolders — open the
   *  shared folder picker; the tree is served lazily over the
   *  accounts:picker-* invokes below (serializable fields only; the spec's
   *  callbacks stay main-side, keyed by requestId). `selected` is the complete
   *  current covering set, pre-checked AND removable — distinct from the
   *  renderer's `existingPaths`, which renders rows inert. `purpose` drives
   *  copy and empty-selection rules only, never behaviour. */
  | {
      flowId: string;
      kind: 'folder-picker';
      requestId: string;
      multiSelect: boolean;
      modes: Array<{ key: string; label: string }>;
      selected: FolderNode[];
      /** Ancestor ids to open expanded so `selected` is visible on open —
       *  see `FolderPickerSpec.expand`. OPTIONAL on the wire (unlike
       *  `selected`, whose B-2 bridging is required): empty and absent both
       *  mean "open collapsed", so there is nothing for a required field to
       *  disambiguate, and sources that cannot compute ancestry omit it. */
      expand?: string[];
      purpose: 'connect' | 'manage';
      /** `FolderPickerSpec.note`: one muted line above Save. Optional, like
       *  `expand` — absent means no line. */
      note?: string;
    }
  | { flowId: string; kind: 'done'; account: Account }
  /** Reconnect terminal. NOT `done` — the account already exists, and `done`'s
   *  `Account` payload would invite the renderer to treat a reconnect as a
   *  fresh add. */
  | { flowId: string; kind: 'reconnected'; accountId: AccountId }
  /** Manage-folders terminal. The three counts are FOLDER counts, derived by
   *  the connect broker from the before/after `folderRoots` sets — NOT
   *  document counts. `applyFolderScope` returns `{archived, reattributed,
   *  remaining, stale}`; the document counts in it are logged (A-7) and never
   *  sent here. */
  | {
      flowId: string;
      kind: 'scope-saved';
      accountId: AccountId;
      added: number;
      retained: number;
      removed: number;
    }
  | { flowId: string; kind: 'error'; msg: string };

/**
 * B1 (host-owned renderer eventing): the TWO fixed channels an extension's
 * renderer UI reaches the host's extension-RPC bridge through. There is
 * deliberately no per-extension or per-name channel — `ipcMain.handle`
 * matches exact channel strings and Electron has no catch-all, so routing
 * happens on `extensionId`/`name` INSIDE the envelope, not on the channel.
 */
export interface ExtInvokeRequest {
  extensionId: string;
  name: string;
  payload: unknown;
  /** How long this call may take before it resolves RPC_DEADLINE_EXCEEDED,
   *  for a flow that is long by nature (a sign-in, a join). Without it a
   *  call has 20 seconds; the host keeps it between `EXT_INVOKE_MIN_TIMEOUT_MS`
   *  and `EXT_INVOKE_MAX_TIMEOUT_MS`. */
  timeoutMs?: number;
}

/** The bounds of `ExtInvokeRequest.timeoutMs`: a second to ten minutes. */
export const EXT_INVOKE_MIN_TIMEOUT_MS = 1_000;
export const EXT_INVOKE_MAX_TIMEOUT_MS = 10 * 60_000;

/** `ext:invoke` NEVER rejects the IPC call — Electron serializes only
 *  `Error.message` on a rejection (see `electron.d.ts` around the
 *  `ipcMain.handle` doc comment), which would lose `code` entirely. Every
 *  outcome — success, an unknown destination, a denied tier, a malformed
 *  request, an untrusted sender, or a failed/timed-out handler — resolves
 *  this discriminated envelope instead. */
export type ExtInvokeEnvelope =
  | { ok: true; value: unknown }
  | { ok: false; code: ExtErrorCode; message: string };

/** `ext:push`: an extension's `host.ui.broadcast(name, payload)` fanned out
 *  to every renderer window, same shape as the request minus the
 *  round-trip. */
export interface ExtPushEvent {
  extensionId: string;
  name: string;
  payload: unknown;
}

/** The renderer's search request is exactly Query.search's argument. */
export type SearchRequest = Parameters<Query['search']>[0];

export interface StorageStats {
  dbBytes: number;
  docCount: number;
  accountCount: number;
  dataDir: string;
}

/** What a factory reset actually did (alpha-cent#192). Every extension's
 *  data is reset first, one namespace at a time, stopping at the first
 *  failure; the main index, accounts and credentials then go in ONE
 *  transaction. `coreWiped` says whether that transaction committed: VACUUM
 *  and the extension restarts come after it and can still fail, so neither
 *  `ok: false` nor `error` means "nothing was deleted". Nothing is ever
 *  restored. */
export interface FactoryResetOutcome {
  /** Everything wiped, and every extension running again. */
  ok: boolean;
  /** null: the reset failed where the deletion may have committed without
   *  saying so (a DB worker that died before replying), and the store could
   *  not be asked afterwards. */
  coreWiped: boolean | null;
  /** Extensions whose data could not be reset (the reset stopped there) or
   *  that did not start again afterwards; each now needs recovery. */
  failed: Array<{ pluginId: string; error: string }>;
  /** What stopped the reset, or failed after the core wipe. */
  error: string | null;
}

export interface McpInfo {
  port: number | null;
  clients: Array<{ id: string; name: string; connected: boolean }>;
}

export interface ScheduledJob {
  id: string;
  cadence: unknown;
  lastRun: string | null;
  nextRun: string | null;
}

export interface ExtensionPreview {
  ok: true;
  token: string;
  /** The PINNED ref (main's canonical resolution) — what the sheet shows
   *  and provenance is read from, never what the user typed. */
  ref: string;
  id: string;
  name: string;
  version: string;
  caps: Cap[];
  /** Sources that will sign in through a platform OAuth provider — part of
   *  what the user consents to at install, alongside caps. */
  oauthSources: OAuthSourceBinding[];
  /** Local folders the extension will read (platform 2.3.0) — consented
   *  together with caps. Always populated by the platform; optional only so
   *  existing preview literals keep compiling (same as `ui` on snapshots). */
  fileRoots?: DeclaredFileRoot[];
  /** Contributed pages (platform 2.5.0) — a non-empty list adds the
   *  full-app-access consent row. */
  ui: UiContribution[];
  /** The sources it contributes, so a catalog can offer "Install &
   *  connect". Always populated by the platform; optional for literals. */
  sourceIds?: string[];
  sizeBytes: number;
  integrity: string | null;
  /** data:image/png;base64 URI of the staged package's manifest icon — the
   *  consent modal shows the real icon before commit. */
  iconDataUrl?: string;
}

export interface MarketplaceListItem {
  owner: string;
  repo: string;
  fullName: string;
  displayName: string;
  description: string;
  installedId?: string; // filled by catalog.ts, never by github-source.ts
  /** data:image/png;base64 URI fetched from the repo's conventional
   *  root-level icon.png (HEAD) — absent when the repo has none. */
  iconDataUrl?: string;
}

export interface PluginDetail {
  listing: MarketplaceListItem;
  readmeMarkdown: string;
  latest: {
    tag: string;
    version: string;
    publishedAt: string;
    tarballUrl: string | null;
    prerelease: boolean;
  } | null;
}

export interface UpdateInfo {
  id: string;
  installedVersion: string;
  latestVersion: string;
  ref: string;
  /** `latestVersion` needs a newer app than this one — nothing to install
   *  until the app itself updates. */
  needsNewerApp?: boolean;
}

/** Lifecycle of an update check/download. `disabled` = gated off (dev/unsigned-mac). */
export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'up-to-date'
  | 'error'
  | 'disabled';

export interface UpdateState {
  status: UpdateStatus;
  /** The running app version (`app.getVersion()`). */
  currentVersion: string;
  /** Target version when available/downloaded, else null. */
  version: string | null;
  /** 0..100 while downloading. */
  percent?: number;
  bytesPerSecond?: number;
  /** User-readable error text when status === 'error'. */
  error?: string;
  /** epoch ms of the last completed check. */
  checkedAt?: number;
  /** Why disabled, e.g. 'dev' | 'unsigned-macos'. */
  reason?: string;
}

/** One row of the in-app Outbox history panel (spec §10).
 *
 *  The error fields are a MAIN-SIDE projection: `error-copy.ts` lives under
 *  `src/main/` and the renderer must not import across that layer, so the
 *  IPC mapper runs `shapeOutboundError` and ships the verdict. */
export interface OutboxPanelRow {
  draftId: string;
  status: OutboxStatus;
  /** A draft's scheduled send time (ISO), or null. */
  sendAt: string | null;
  /** A time an AI app suggested (schedule_drafts), for a draft that is not
   *  scheduled; the user confirms it. Null otherwise. */
  suggestedSendAt: string | null;
  /** A pending draft's schedule note: "Missed its time — send now or
   *  reschedule", "Edited — schedule again". Null otherwise. */
  note: string | null;
  kind: 'reply' | 'new';
  /** The account's `identifier`; '(removed)' if it vanished. */
  accountLabel: string;
  recipientDisplay: string;
  subject: string | null;
  /** First 140 chars of the body, whitespace-collapsed to one line. */
  bodyPreview: string;
  /** Human sentence for the row: `shaped.message` for 'failed', the stored
   *  sentence verbatim for 'delivery_unknown', null for every other status
   *  (a retried failed→sent row keeps its stale error in the DB by design). */
  error: string | null;
  /** `shaped.summary` — the technical one-liner, rendered behind a
   *  <details>Technical details</details>. Null unless status is 'failed'. */
  errorDetail: string | null;
  /** `shaped.canRetry` — gates the "Try again" action (`outbox:reopen`:
   *  the SAME row back to review; provably-not-sent failures only). */
  canRetry: boolean;
  /** The message MAY have gone out — gates OFF one-click "Draft again". */
  deliveryUncertain: boolean;
  createdAt: string;
  sentAt: string | null;
  /** Verbatim from the row (`store/outbox.ts` `OutboxRow.to`/`.cc`). */
  to: string[];
  cc: string[];
  bcc: string[];
  /** The row's revision: the in-app Send names the one it shows. */
  revision: number;
  /** The account's source id (brand mark, "Slack · 10:52"). */
  sourceId: string;
  /** The drafting MCP client's name; null for panel re-drafts and rows
   *  older than schema v8. */
  createdBy: string | null;
  createdVia: 'mcp-local' | 'mcp-remote' | 'mcp-agent' | 'panel';
  /** The provider draft this row keeps in step with; null = never tried
   *  (account can't mirror). */
  mirror: OutboxMirrorStatus | null;
}

export interface OutboxMirrorStatus {
  /** "Gmail", "Outlook" (null on rows from before it was recorded). */
  provider: string | null;
  /** A provider draft exists for this row. */
  synced: boolean;
  /** Why the create failed ("Not synced: …"); null when synced. */
  error: string | null;
  /** Sent from the provider, not from Kia. */
  sentElsewhere: boolean;
}

/** One draft in full, for the in-app review. */
export interface OutboxDraftDetail extends OutboxPanelRow {
  body: string;
  /** An email's body as it will be sent (core's rendering, safe to insert:
   *  raw HTML escaped, links http(s)/mailto only). Absent for chats. */
  bodyHtml?: string;
  /** Each file: name, size in bytes, where it came from ("from ~/…"). */
  attachments: { filename: string; size: number; origin: string }[];
}

/** What a review-sheet edit did: the draft as it now stands; `changed` =
 *  it had moved on from the revision the sheet showed (nothing applied). */
export interface OutboxReviseResult {
  detail: OutboxDraftDetail | null;
  changed: boolean;
}

/** What "Send later…" did (or its cancel). `changed`: the draft moved on
 *  from the revision the sheet showed — nothing was scheduled; `failed`:
 *  why it can't be scheduled (`error`); `gone`: no such draft. */
export interface OutboxScheduleResult {
  outcome:
    | 'scheduled'
    | 'unscheduled'
    | 'changed'
    | 'already'
    | 'failed'
    | 'gone';
  detail: OutboxDraftDetail | null;
  error?: string;
}

/** What the in-app Send did, with the row as it now stands (its `error`
 *  and `canRetry` say what to show after a failure). `gone` = no such
 *  draft, `row` null. */
export interface OutboxSendResult {
  /** `changed`: the draft is at another revision than the one shown —
   *  `row` is the current one; review it again. */
  outcome: 'sent' | 'failed' | 'already' | 'gone' | 'changed';
  row: OutboxPanelRow | null;
  /** `failed` while the row is still a draft (the mail app couldn't be
   *  reached before sending): why — nothing was sent. */
  error?: string;
}

/** invoke(channel, payload) → response. */
// Core's channels, plus the product's (src/shared/composition.ts).
export interface Invokes extends ProductInvokes {
  'app:get-state': { req: void; res: AppStatePush };

  'sources:list': { req: void; res: SourceDescriptor[] };
  /**
   * Recursive file count preview for a prospective local-folder account.
   * Honors the local-folder source's exclude rules; null when the path is
   * not a readable directory.
   */
  'sources:count-files': {
    req: { path: string };
    res: { count: number; capped: boolean } | null;
  };
  /**
   * Folder-tree browsing for the in-app folder picker. `special` returns the
   * roots (quick links or drive roots); `path` returns a folder's immediate
   * subdirectories. Unreadable paths yield empty entries.
   */
  'sources:list-folders': {
    req: { special: 'quick' | 'drives' } | { path: string };
    res: {
      entries: Array<{ path: string; name: string; hasChildren: boolean }>;
    };
  };

  /** Starts an interactive connect flow; progress arrives via push:connect.
   *  `oauthClient` (issue #89) overrides the build-time OAuth client for this
   *  one flow — the gate's restricted/BYO Google client. */
  'accounts:add': {
    req: {
      sourceId: string;
      oauthClient?: { clientId: string; clientSecret: string };
    };
    res: { flowId: string };
  };
  /** Connect several sources that share ONE OAuth profile behind a single
   *  consent (first-run setup). One ordinary flow per source, run in order. */
  'accounts:add-group': {
    req: {
      sourceIds: string[];
      scopes: string[];
      oauthClient?: { clientId: string; clientSecret: string };
    };
    res: { flowIds: Record<string, string> };
  };
  /** Re-authenticate an EXISTING account in place; progress arrives via
   *  push:connect and terminates with `reconnected`. `oauthClient` (R2)
   *  carries the gate's restricted/BYO Google client for the same reason
   *  `accounts:add` does — core persists nothing. Spelled inline, and
   *  structurally identical to main's `OAuthClientOverride`
   *  (`auth/oauth-window.ts:33-36`): ipc.ts must stay main-free.
   *
   *  C-5: below this wire the client rides on the BROKER
   *  (`connect-broker.startReconnect(accountId, { oauthClient })`), never on
   *  the engine — `engine.reconnect(accountId, auth, signal?)` takes no
   *  client. This req shape is unaffected by that ruling. */
  'accounts:start-reconnect': {
    req: {
      accountId: AccountId;
      oauthClient?: { clientId: string; clientSecret: string };
    };
    res: { flowId: string };
  };
  /** Edit an existing account's folder scope with its CURRENT credentials.
   *  Never authenticates; terminates with `scope-saved`. */
  'accounts:start-manage-folders': {
    req: { accountId: AccountId };
    res: { flowId: string };
  };
  'accounts:prompt-answer': {
    req: { requestId: string; answers: Record<string, unknown> };
    res: void;
  };
  /** Cancels an in-flight connect flow: rejects its pending prompt/pickers,
   *  closes its OAuth window, and keeps a late connect() success from
   *  creating+starting an account. No-op for unknown/settled flowIds (the
   *  renderer's unmount cleanup races flows that settled a beat earlier). */
  'accounts:cancel-flow': { req: { flowId: string }; res: void };
  /** Lazy tree reads for an open connect-flow folder picker (`folder-picker`
   *  ConnectEvent). All reject on an unknown/settled requestId. */
  'accounts:picker-roots': {
    req: { requestId: string; mode: string };
    res: FolderNode[];
  };
  'accounts:picker-children': {
    req: { requestId: string; id: string };
    res: FolderNode[];
  };
  /** null when the source's spec has no count (or counting failed). */
  'accounts:picker-count': {
    req: { requestId: string; id: string };
    res: FolderCount | null;
  };
  /** Resolves the pending pickFolders with the chosen covering roots. */
  'accounts:picker-confirm': {
    req: { requestId: string; nodes: FolderNode[] };
    res: void;
  };
  /** Rejects the pending pickFolders — connect() throws, the flow errors. */
  'accounts:picker-cancel': { req: { requestId: string }; res: void };
  'accounts:remove': { req: { accountId: AccountId }; res: void };
  'accounts:pause': { req: { accountId: AccountId }; res: void };
  'accounts:resume': { req: { accountId: AccountId }; res: void };
  'accounts:sync-now': { req: { accountId: AccountId }; res: void };
  'accounts:set-cadence': {
    req: { accountId: AccountId; cadence: Cadence | null };
    res: void;
  };
  'accounts:update-config': {
    req: { accountId: AccountId; config: Record<string, unknown> };
    res: void;
  };
  /** Outbound-only config write: persists via the store WITHOUT
   *  engine.updateConfig — changing a confirmation mode must never restart
   *  a running sync loop. */
  'accounts:update-outbound': {
    req: { accountId: AccountId; outbound: Record<string, unknown> };
    res: void;
  };
  /** One declared boolean source option (`config.options.<key>`) — spec
   *  source-options §3.4. Restarts a running loop; no reconcile allowance. */
  'accounts:set-option': {
    req: { accountId: AccountId; key: string; value: boolean };
    res: void;
  };

  'search:query': {
    req: SearchRequest;
    res: Array<Document & { snippet?: string }>;
  };
  'docs:get': { req: { id: DocumentId }; res: Document | null };
  'docs:children': { req: { id: DocumentId }; res: Document[] };

  'attention:list': {
    req: { kinds?: AttentionItemWire['kind'][] } | undefined;
    res: AttentionItemWire[];
  };
  'attention:act': {
    req: { id: string; action: 'dismiss' };
    res: void;
  };

  'lookouts:catalog': { req: void; res: LookoutCatalog };
  'lookouts:list': { req: void; res: LookoutListEntry[] };
  'lookouts:get': { req: { id: string }; res: LookoutDetail | null };
  'lookouts:preview': { req: PreviewInput; res: PreviewResult };
  'lookouts:create': { req: { draftId: string }; res: Lookout };
  'lookouts:manage': {
    req: { id: string; action: 'pause' | 'resume' | 'stop' | 'delete' };
    res: Lookout;
  };
  /** AI apps that asked to tell the person something (`notify_me`) since the
   *  app started, plus every muted name. The apps are known to the leading
   *  device only: when it cannot be reached `partial` is true and only the
   *  muted names are listed. */
  'headsup:clients': {
    req: void;
    res: {
      clients: { name: string; lastAt: number; muted: boolean }[];
      partial?: boolean;
    };
  };
  'headsup:mute': { req: { client: string; muted: boolean }; res: void };

  'prefs:get': { req: void; res: AppPrefs };
  'prefs:patch': { req: Partial<AppPrefs>; res: AppPrefs };

  'identity:get': { req: void; res: Identity | null };
  'identity:set': { req: Identity; res: void };

  'logs:recent': {
    req: { scope?: string; level?: LogLevel } | void;
    res: LogRecord[];
  };
  'logs:export': { req: void; res: string };
  'logs:report-error': { req: string; res: void };
  'mcp-activity:recent': { req: void; res: McpActivityRecord[] };

  /** Outbox history panel: recent outbound rows, newest first. `status`
   *  filters to any subset of `OutboxStatus`; `before` is a keyset cursor —
   *  the last row of the previous page — for paging past the default/max
   *  page size. Payload-less and `{ limit }`-only calls keep today's
   *  behaviour exactly (every status, no cursor). */
  'outbox:list': {
    req: {
      limit?: number;
      status?: OutboxStatus[];
      before?: { createdAt: string; draftId: string };
    };
    res: OutboxPanelRow[];
  };
  /** Exact count of pending ('draft') rows across every account, after the
   *  same overdue-draft sweep `outbox:list` runs. */
  'outbox:pending-count': { req: void; res: { pending: number } };
  /** Discard a pending draft (no-op if it left 'draft' meanwhile). */
  'outbox:discard': { req: { draftId: string }; res: void };
  /** Duplicate a terminal row into a fresh draft (the app opens its review). */
  'outbox:redraft': {
    req: { draftId: string };
    /** `notCarriedOver`: files added in the mail app, which went with the
     *  old provider draft. */
    res: { draftId: string; notCarriedOver: string[] };
  };
  /** The review sheet's own file picker: the user's choice of files onto
   *  the draft (main opens the dialog). `detail` null = cancelled. */
  'outbox:add-files': {
    req: { draftId: string; revision: number };
    res: OutboxReviseResult;
  };
  /** Takes files off a draft, by filename. */
  'outbox:remove-files': {
    req: { draftId: string; revision: number; filenames: string[] };
    res: OutboxReviseResult;
  };
  /** Open the confirm page for a still-actionable row in the default
   *  browser (pending drafts, and retryable failures → "Try again"). */
  'outbox:open-confirm': { req: { draftId: string }; res: void };
  /** One draft in full (after the overdue sweep); null for an unknown id. */
  'outbox:get': { req: { draftId: string }; res: OutboxDraftDetail | null };
  /** The in-app review's Send: the page confirm's own gate and send. */
  'outbox:send': {
    req: { draftId: string; revision: number };
    res: OutboxSendResult;
  };
  /** Try again on a provably-failed (or expired) draft: the same row back
   *  to review as a new revision. */
  'outbox:reopen': { req: { draftId: string }; res: { draftId: string } };
  /** The review sheet's "Send later…": confirm the shown revision for a
   *  send at `sendAt` (ISO); null cancels the schedule. */
  'outbox:schedule': {
    req: { draftId: string; revision: number; sendAt: string | null };
    res: OutboxScheduleResult;
  };
  /** Source ids that can send (bundled + extension senders). */
  'outbox:sender-sources': { req: void; res: string[] };
  /** `reconnect`: the account's newest draft could not become a provider
   *  draft because its grant predates draft sync. */
  'outbox:mirror-status': {
    req: { accountId: string };
    res: { reconnect: boolean };
  };

  // Calendar event drafts in the Outbox (calendar spec §5.6).
  'calendar-out:list': { req: void; res: CalendarDraftView[] };
  'calendar-out:confirm': {
    req: { id: string; revision: number };
    res: CalendarConfirmOutcome;
  };
  'calendar-out:confirm-all': {
    req: { items: { id: string; revision: number }[] };
    res: { created: number; failed: number; changed: number };
  };
  'calendar-out:retry': { req: { id: string }; res: CalendarConfirmOutcome };
  'calendar-out:discard': { req: { id: string }; res: void };
  'calendar-out:restore': { req: { id: string }; res: void };
  'calendar-out:list-calendars': { req: void; res: CalendarListEntry[] };
  /** Change an existing event (title, time, location) at its provider.
   *  `reason` is a sentence for the user. Guests are told by the provider,
   *  so only the app's own renderer may call it (sender-validated). */
  'calendar-out:update-event': {
    req: EventPatch;
    res: CalendarUpdateOutcome;
  };
  /** The review page's day view for one draft at the revision the sheet
   *  shows; null = no day view (stale revision, not a draft, timed out). */
  'calendar-out:day-view': {
    req: { id: string; revision: number };
    res: CalendarDayView | null;
  };

  'mcp:info': { req: void; res: McpInfo };
  'mcp:connect-client': { req: { id: string }; res: void };
  'mcp:disconnect-client': { req: { id: string }; res: void };

  'scheduler:jobs': { req: void; res: ScheduledJob[] };
  'scheduler:trigger': { req: { id: string }; res: void };

  'storage:stats': { req: void; res: StorageStats };
  /** Items that entered memory in the last 24 hours, per account. */
  'storage:added-24h': {
    req: void;
    res: Array<{ accountId: AccountId; count: number }>;
  };
  'maintenance:compact': { req: void; res: void };
  'maintenance:export': { req: { destDir: string }; res: void };
  'maintenance:reset-all': { req: void; res: FactoryResetOutcome };

  /** Tasks the plane routes to a provider (typically off this computer),
   *  for the "Some tasks are sent to …" line. */
  'inference:routes': {
    req: void;
    res: Array<{ task: string; providerName: string; remote: boolean }>;
  };
  'inference:providers': {
    req: void;
    res: Array<{
      id: string;
      supports: InferenceKind[];
      status: ProviderStatus;
      /** Off this computer (the provider's `remote` flag). */
      remote: boolean;
      /** True only for providers the main process can install on demand
       *  (local-llm, local-asr) — the renderer gates Download/Cancel/Retry on
       *  this, NOT on status (apple-vision reports non-ready statuses but has
       *  nothing to install). */
      installable: boolean;
      /** Present when the provider's bundled program is not on disk: a
       *  development build that never ran `npm run vendor:inference:prebuilt`
       *  (`devBuild`), or a package missing its assets. */
      notInstalled?: { devBuild: boolean };
      /** Selectable model variants beyond the provider's default — present
       *  only for local-asr. */
      variants?: Array<{
        id: 'accuracy';
        label: string;
        sizeBytes: number;
        status: ProviderStatus;
      }>;
    }>;
  };
  /** Start (or retry) the named provider's model download; also re-enables
   *  the SHARED autoInstall consent. Unknown providerId is a no-op. */
  'inference:install': {
    req: { providerId: string; variant?: 'accuracy' };
    res: void;
  };
  /** Abort EVERY active installer and disable autoInstall until re-enabled
   *  (cancel is global — the consent is one shared pref). */
  'inference:cancel': { req: void; res: void };
  /** Vision-pipeline queue counts + the "Recently processed" list. */
  'inference:stats': {
    req: void;
    res: {
      processed: number;
      recent: RecentExtraction[];
      /** Pictures and scanned pages still to be described, and whether a
       *  vision model is on or can come on to describe them. */
      describe?: { waiting: number; modelOn: boolean };
      /** PDFs in which no readable text was found: how many, and the most
       *  recently changed (at most 50). */
      noTextPdfs?: {
        count: number;
        recent: Array<{ id: DocumentId; title: string | null }>;
      };
    };
  };
  /** The local-llm model catalog + the resolved selection, for the Settings
   *  override picker and active-model display. */
  'inference:models': {
    req: void;
    res: {
      options: Array<{
        id: string;
        label: string;
        totalBytes: number;
        installed: boolean;
      }>;
      selectedId: string; // override resolved, or the auto-picked tier for this machine
    };
  };

  /** Build identity. `productName` is the resolved product.json name (falls
   *  back to DEFAULT_PRODUCT_NAME) — the renderer never hardcodes a brand. */
  'app:info': {
    req: void;
    res: { version: string; platform: string; productName: string };
  };
  /** Reveal a path in the system file manager. */
  'app:open-path': { req: { path: string }; res: void };

  /** Auto-updater state machine (electron-updater, ported into core). */
  'update:get-state': { req: void; res: UpdateState };
  /** Kicks off a check; resolves with the post-kickoff state. */
  'update:check': { req: void; res: UpdateState };
  /** Restart and install an already-downloaded update. */
  'update:quit-and-install': { req: void; res: void };

  /** Official kia-plugins catalog (5-min cached). Rejects on first-ever fetch failure. */
  'marketplace:list': { req: void; res: MarketplaceListItem[] };
  'marketplace:detail': {
    req: { owner: string; repo: string };
    res: PluginDetail;
  };
  'marketplace:check-updates': { req: void; res: UpdateInfo[] };

  /** Stage a local extension package (dir or .tgz). Marketplace refs: Plan B. */
  'extension:install-preview': {
    req: { ref: string };
    res: ExtensionPreview | { ok: false; error: string };
  };
  /** Records consent for the staged manifest's caps, installs, hot-activates. */
  'extension:install-commit': {
    req: { token: string };
    res: { ok: boolean; id?: string; error?: string };
  };
  /** Installs a connector from its pinned ref with its consent recorded and no
   *  prompt. A follower's commit forwards this to the leader (sync spec 7.9);
   *  it is not shown to users as a separate step. */
  /** The pending `kiagent://install` link, once (null when none). */
  'extension:install-link-take': {
    req: Record<string, never>;
    res: { seq: number; owner: string; repo: string; tag?: string } | null;
  };
  'extension:install': {
    /** `integrity`: the SRI the user approved on the forwarding device. */
    req: { ref: string; integrity?: string | null };
    res: { ok: boolean; id?: string; error?: string };
  };
  'extension:uninstall': {
    req: { id: string };
    res: { ok: boolean; error?: string };
  };
  'extension:set-enabled': {
    req: { id: string; enabled: boolean };
    res: { ok: boolean; error?: string };
  };
  /** Connectors from the user's other devices that could not install here
   *  (sync spec 7.9). Settings names them; the platform retries hourly. */
  'extension:failed': {
    req: undefined;
    res: { failed: { id: string; name: string; error: string }[] };
  };

  /** The renderer's half of B1's host-owned extension RPC — see
   *  `ExtInvokeRequest`/`ExtInvokeEnvelope`. Never rejects. */
  'ext:invoke': { req: ExtInvokeRequest; res: ExtInvokeEnvelope };
  /**
   * Records fresh consent for an installed extension's on-disk manifest
   * (the Marketplace "Review permissions" action), then activates it.
   */
  'extension:grant-consent': {
    req: { id: string };
    res: { ok: boolean; error?: string };
  };
  /** A contributed page's bundle source, for the renderer's page loader. */
  'extensions:ui-source': {
    req: { extensionId: string; contributionId: string };
    res: { source: string };
  };
}

/** main → renderer broadcasts. */
export interface Pushes extends ProductPushes {
  'push:app-state': AppStatePush;
  'push:connect': ConnectEvent;
  'push:logs': LogRecord[];
  'push:mcp-activity': McpActivityRecord[];
  'push:update-state': UpdateState;
  /** Fired after outbox rows may have changed (create, a transition that
   *  actually moved a row, an expireOverdue sweep that expired ≥1 row, or an
   *  account removal, which cascades in SQL and cannot report a precise
   *  delta). Coalesced to at most one broadcast per 50 ms. Carries no
   *  payload — this is a hint to re-read `outbox:list`/`outbox:pending-count`,
   *  never a statement that a specific row changed. */
  'push:outbox-changed': void;
  'push:attention-changed': void;
  /** Lookouts may have changed (made, managed, fired). Coalesced to one
   *  broadcast per 50 ms; no payload: re-read `lookouts:list`. */
  'push:lookouts-changed': void;
  /** Event drafts may have changed (calendar spec §5.6). Coalesced to one
   *  broadcast per 50 ms; no payload — re-read `calendar-out:list` and
   *  `outbox:pending-count`. */
  'push:calendar-out-changed': void;
  /** A `kiagent://install` link is waiting: take it with
   *  `extension:install-link-take`. No payload. */
  'push:install-link': void;
  /** B1: an extension's `host.ui.broadcast(name, payload)`, fanned out to
   *  every renderer window verbatim. */
  'ext:push': ExtPushEvent;
}

export type InvokeChannel = keyof Invokes;
export type PushChannel = keyof Pushes;

/** A channel a product extension answers: main registers no handler. */
export type ProductInvokeChannel = keyof ProductInvokes;
/** A channel main itself answers. */
export type CoreInvokeChannel = Exclude<InvokeChannel, ProductInvokeChannel>;

export function isProductInvokeChannel(
  channel: InvokeChannel,
): channel is ProductInvokeChannel {
  return Object.prototype.hasOwnProperty.call(PRODUCT_INVOKE_CHANNELS, channel);
}

/**
 * The handler main must supply for every channel it answers. Both IPC seams
 * (`updaterInvokeHandlers`, `outboundInvokeHandlers`) return `Pick`s of this
 * so their slices compose into main's one exhaustive map; it lives here
 * rather than in main.ts so neither seam has to import from the entrypoint.
 */
export type InvokeHandlers = {
  [C in CoreInvokeChannel]: (
    req: Invokes[C]['req'],
  ) => Invokes[C]['res'] | Promise<Invokes[C]['res']>;
};

/**
 * Runtime allowlists for preload, derived from maps rather than written as
 * arrays.
 *
 * The reason is the shape, not the style. `[...] as const satisfies readonly
 * InvokeChannel[]` — what these used to be — only rejects names that aren't
 * channels; it accepts an INCOMPLETE list, so a list holding a single entry
 * compiled clean and a forgotten entry surfaced as preload's runtime
 * "unknown invoke channel" instead. `Record<InvokeChannel, 0>` says *exactly
 * these keys*, so a missing one is a compile error (TS1360) and a typo still
 * is (TS2353). The values carry nothing — 0 is just the cheapest inhabitant.
 *
 * The `Object.keys` cast is sound precisely because the satisfies clause
 * above it holds, and preload only ever builds Sets from these.
 */
const INVOKE_CHANNEL_MAP = {
  ...PRODUCT_INVOKE_CHANNELS,
  'app:get-state': 0,
  'sources:list': 0,
  'sources:count-files': 0,
  'sources:list-folders': 0,
  'accounts:add': 0,
  'accounts:add-group': 0,
  'accounts:start-reconnect': 0,
  'accounts:start-manage-folders': 0,
  'accounts:prompt-answer': 0,
  'accounts:cancel-flow': 0,
  'accounts:picker-roots': 0,
  'accounts:picker-children': 0,
  'accounts:picker-count': 0,
  'accounts:picker-confirm': 0,
  'accounts:picker-cancel': 0,
  'accounts:remove': 0,
  'accounts:pause': 0,
  'accounts:resume': 0,
  'accounts:sync-now': 0,
  'accounts:set-cadence': 0,
  'accounts:update-config': 0,
  'accounts:update-outbound': 0,
  'accounts:set-option': 0,
  'search:query': 0,
  'docs:get': 0,
  'docs:children': 0,
  'attention:list': 0,
  'attention:act': 0,
  'lookouts:catalog': 0,
  'lookouts:list': 0,
  'lookouts:get': 0,
  'lookouts:preview': 0,
  'lookouts:create': 0,
  'lookouts:manage': 0,
  'headsup:clients': 0,
  'headsup:mute': 0,
  'prefs:get': 0,
  'prefs:patch': 0,
  'identity:get': 0,
  'identity:set': 0,
  'logs:recent': 0,
  'logs:export': 0,
  'logs:report-error': 0,
  'mcp-activity:recent': 0,
  'outbox:list': 0,
  'outbox:pending-count': 0,
  'outbox:discard': 0,
  'outbox:redraft': 0,
  'outbox:open-confirm': 0,
  'outbox:get': 0,
  'outbox:send': 0,
  'outbox:reopen': 0,
  'outbox:schedule': 0,
  'outbox:sender-sources': 0,
  'outbox:mirror-status': 0,
  'outbox:add-files': 0,
  'outbox:remove-files': 0,
  'calendar-out:list': 0,
  'calendar-out:confirm': 0,
  'calendar-out:confirm-all': 0,
  'calendar-out:retry': 0,
  'calendar-out:discard': 0,
  'calendar-out:restore': 0,
  'calendar-out:list-calendars': 0,
  'calendar-out:update-event': 0,
  'calendar-out:day-view': 0,
  'mcp:info': 0,
  'mcp:connect-client': 0,
  'mcp:disconnect-client': 0,
  'scheduler:jobs': 0,
  'scheduler:trigger': 0,
  'storage:stats': 0,
  'storage:added-24h': 0,
  'maintenance:compact': 0,
  'maintenance:export': 0,
  'maintenance:reset-all': 0,
  'inference:providers': 0,
  'inference:routes': 0,
  'inference:install': 0,
  'inference:cancel': 0,
  'inference:stats': 0,
  'inference:models': 0,
  'app:info': 0,
  'app:open-path': 0,
  'update:get-state': 0,
  'update:check': 0,
  'update:quit-and-install': 0,
  'marketplace:list': 0,
  'marketplace:detail': 0,
  'marketplace:check-updates': 0,
  'extension:install-preview': 0,
  'extension:install-commit': 0,
  'extension:install-link-take': 0,
  'extension:install': 0,
  'extension:uninstall': 0,
  'extension:set-enabled': 0,
  'extension:failed': 0,
  'extension:grant-consent': 0,
  'extensions:ui-source': 0,
  'ext:invoke': 0,
} as const satisfies Record<InvokeChannel, 0>;

export const INVOKE_CHANNELS = Object.keys(
  INVOKE_CHANNEL_MAP,
) as readonly InvokeChannel[];

const PUSH_CHANNEL_MAP = {
  ...PRODUCT_PUSH_CHANNELS,
  'push:app-state': 0,
  'push:connect': 0,
  'push:logs': 0,
  'push:mcp-activity': 0,
  'push:update-state': 0,
  'push:outbox-changed': 0,
  'push:attention-changed': 0,
  'push:lookouts-changed': 0,
  'push:calendar-out-changed': 0,
  'push:install-link': 0,
  'ext:push': 0,
} as const satisfies Record<PushChannel, 0>;

export const PUSH_CHANNELS = Object.keys(
  PUSH_CHANNEL_MAP,
) as readonly PushChannel[];

export const MAX_RENDERER_ERROR_CHARS = 8192;

/** What preload exposes on window.kiagent. */
export interface RendererApi {
  invoke<C extends InvokeChannel>(
    channel: C,
    payload: Invokes[C]['req'],
  ): Promise<Invokes[C]['res']>;
  on<C extends PushChannel>(
    channel: C,
    cb: (payload: Pushes[C]) => void,
  ): () => void;
}
