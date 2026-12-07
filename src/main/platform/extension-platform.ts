/**
 * The extension platform orchestrator — owns the per-extension state
 * machine (spec §3.3: disabled → activating → activated | needs-consent |
 * errored), glues installer → consent → host supervisor → SourceRegistry/
 * MCP registration, and projects ExtensionSnapshot[] into AppState via
 * onChange. All IPC handlers call methods here.
 */
import path from 'path';
import fs from 'fs';
import os from 'os';
import NodeModule from 'module';

import type {
  AccountId,
  CalendarWriterOp,
  Cap,
  ConsentRecord,
  CreatedEvent,
  Credentials,
  DeclaredFileRoot,
  DraftMirror,
  DraftMirrorOp,
  DraftReadResult,
  DraftRef,
  ExtensionId,
  ExtensionSnapshot,
  ExtensionStatus,
  LaneState,
  LogLevel,
  Manifest,
  McpTool,
  Query,
  SendResult,
  Source,
  UpdatedEvent,
  WritableCalendar,
} from '@shared/contracts';
import { LONE_ROLE } from '@shared/contracts';
import type {
  LookoutBlockDecl,
  LookoutRecipeDecl,
} from '@shared/lookout-blocks';
import { POWER_PARKED, POWER_RESUMED } from '@shared/extension-jobs';
import { pluginTablesOf } from '@shared/plugin-sql';
import type { ExtensionPreview, ExtInvokeEnvelope } from '@shared/ipc';
import type { Contributions } from '@shared/extension-rpc';
import { sourceErrorCode, wireErrorCode } from '@shared/source-errors';
import { validateSourceOptions } from '@shared/source-options';
import type { AppDb } from '@main/db/app-db';
import type { DbOwner } from '@main/db/coordinator';
import type { AttentionService } from '@main/attention/service';
import type { CoreOpName, CoreOps } from '@main/core/ops';
import { BlockMissing, type BlockRegistry } from '@main/lookouts/registry';

import type { CoreStore } from '@main/core/store/store';
import type { CoreScheduler } from '@main/core/scheduler';
import type { SenderRegistry, SourceRegistry } from '@main/core/boot';
import {
  createCalendarWriterRegistry,
  type CalendarWriterRegistry,
} from '@main/calendar-out/writers';
import type { LogSink } from '@main/core/engine/engine';
import { freshCredentials } from '@main/core/engine/fresh-credentials';
import type { OAuthProfile } from '@main/auth/oauth-window';

import {
  bundledRefusal,
  createInstaller,
  type InstallerDeps,
} from '@main/marketplace/installer';
import { provenanceOf } from '@shared/install-link';
import type { SyncService } from '../core/sync/service';
import {
  createExtensionSync,
  RELEASE_CHANGED_FORWARD,
  RELEASE_CHANGED_RECONCILE,
  type InstallFromRefOpts,
  type PendingRecord,
  type ExtensionSetStore,
  type ExtensionsSet,
  type LocalExtension,
  type ReconcileResult,
} from './extension-set';
import { forwardCore, NO_MASTER_MESSAGE } from '../core/sync/forward-core';

import {
  consentedFileRoots,
  fileRootsCovered,
  loadIconDataUrl,
  oauthSourceBindings,
  prepareExportContributions,
  senderContributions,
  calendarWriterContributions,
  sourceContributions,
  toolContributions,
  lookoutBlockContributions,
  lookoutRecipeContributions,
  uiContributions,
  containedRealPath,
  pageEntryPath,
  MAX_DESCRIPTOR_BYTES,
  MAX_PAGE_BYTES,
} from './manifest';
import { oauthProviders } from './oauth-providers';
import {
  discoverExtensions,
  readEnabledState,
  readInstalled,
  writeEnabledState,
  writeInstalled,
  type InstalledRecord,
} from './extensions';
import { markGone, isHostGone } from './host-gone';
import { createExtensionHost } from './host-process';
import {
  buildSurfaces,
  createEventBus,
  type SurfaceDeps,
} from './host-surfaces';
import {
  parseDatabaseDescriptor,
  type PluginDatabaseDescriptor,
} from './database-descriptor';
import { reconcileDeclaredRoots } from './declared-roots';
import type { FileRootRegistry } from './file-roots';
import { createScopedFiles } from './scoped-files';
import { createNetworkService, scopedTestNetFetch } from './network-service';
import { KIA_TEST_HOOKS, KIA_TEST_HOOKS_SENTINEL } from './test-hooks';
import type { NetworkService } from './network-service';
import { createInMemoryHostPair, type HostTransport } from './transport';
import { runExtensionHost } from './extension-host-entry';
import { createUiRegistry, type UiBroadcastEvent } from './ui-registry';
import { withAccountTypes } from './account-types';
import { clampSkippedCount } from './skipped-count';

/** A recorded GitHub package from outside the store, or a bare-URL one. No
 *  record (a discovered dev folder) is not outside the store. */
function isOutsideStore(ref: string | undefined): boolean {
  if (ref === undefined) return false;
  const { kind } = provenanceOf(ref);
  return kind === 'github' || kind === 'url';
}

// Loads a privileged (in-process) extension entry via Node's real internal
// module loader, Module._load — the primitive require() itself delegates to.
// This is deliberately NOT createRequire(__filename)/bare require(): both
// resolve, under this repo's jest runtime, to jest's own instrumented module
// registry rather than Node's real one — createRequire's `.cache` is an
// ephemeral snapshot recomputed on each access (deletions from it silently
// don't stick) and a bare require's `.cache` is consulted by jest's loader,
// not Node's, so evicting it does not cause a later require() to reload
// (verified empirically — see the cache-bust note in activate()). Module's
// own `_load`/`_cache` are the lower-level primitives require() is built on;
// they are real and mutable under both jest and plain Node/webpack (target
// electron-main externalizes the 'module' built-in, so this static import is
// never touched by webpack's bundle-scoped require rewriting).
function loadExtensionModule(entryAbsPath: string): unknown {
  return (
    NodeModule as unknown as {
      _load(request: string, parent: NodeModule, isMain: boolean): unknown;
    }
  )._load(entryAbsPath, module, false);
}

function bustRequireCacheUnder(dir: string): void {
  const cache = (NodeModule as unknown as { _cache: Record<string, unknown> })
    ._cache;
  for (const key of Object.keys(cache)) {
    if (key.startsWith(dir + path.sep)) delete cache[key];
  }
}

/** B1: `callUi`'s bound on a single ui.handle round trip, passed straight to
 *  `RpcEndpoint.call`'s own deadline machinery (unlike the sender RPC below,
 *  which has none and needs `withTimeout`). Same order of magnitude as the
 *  outbound sender's 60s — a renderer call is interactive, so this stays
 *  well under it. */
const EXT_INVOKE_TIMEOUT_MS = 20_000;

/** Promise.race against a rejecting timer — the timer is always cleared (and
 *  unref'd, so a pending one never holds the process open). Used for the
 *  extension-sender RPC, which has NO timeout of its own: a child that hangs
 *  mid-send would otherwise wedge the confirmation pipeline forever, leaving
 *  the outbox row parked in 'sending' with no terminal state and no way for
 *  the user to retry. */
function withTimeout<T>(
  p: Promise<T>,
  ms: number,
  message: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    p,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}

// A hand-edited installed.json is untrusted input (readInstalled is a bare
// JSON.parse cast, spec §3.1 gap): only 'marketplace' is ever honored from
// disk, everything else (including a forged 'bundled') collapses to 'dev'.
// 'bundled' origin is NEVER read from a record — it is assigned exclusively
// by the bundledDir discovery loop below, which never consults installed.json.
function clampRecordOrigin(
  record: InstalledRecord | undefined,
): 'marketplace' | 'dev' {
  return record?.origin === 'marketplace' ? 'marketplace' : 'dev';
}

// Bundled extensions' install dir lives inside the app package (signed,
// possibly read-only, wiped on update) — it can never double as a data dir.
// Every other origin keeps the original convention: a `data` subdir of the
// extension's own install dir.
function computeDataDir(e: Entry, deps: ExtensionPlatformDeps): string {
  if (e.origin === 'bundled') {
    const root =
      deps.bundledDataDir ??
      path.join(path.dirname(deps.extDir), 'bundled-extensions-data');
    return path.join(root, e.manifest.id);
  }
  return path.join(e.dir, 'data');
}

// The data dir is a promise the platform makes to every extension: activate()
// may assume it already exists. Nothing else creates it — a bundled extension's
// data dir deliberately lives under userData, away from the signed (possibly
// read-only, wiped-on-update) install dir, so on a fresh profile the path is
// simply absent. An extension whose first act is to stat or grant a root over
// it then dies with ENOENT before registering anything, and that activation
// error surfaces only as status, so the app looks healthy while the extension
// is silently gone. Idempotent: a no-op on profiles that already have it.
function ensureDataDir(e: Entry, deps: ExtensionPlatformDeps): string {
  const dir = computeDataDir(e, deps);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function recoveryMarkerPath(extDir: string, pluginId: string): string {
  return path.join(extDir, '.recovery', `${pluginId}.json`);
}

function writeRecoveryMarker(
  extDir: string,
  pluginId: string,
  error: unknown,
): void {
  const marker = recoveryMarkerPath(extDir, pluginId);
  fs.mkdirSync(path.dirname(marker), { recursive: true });
  fs.writeFileSync(
    marker,
    JSON.stringify(
      {
        pluginId,
        code: 'PLUGIN_RECOVERY_REQUIRED',
        error: error instanceof Error ? error.message : String(error),
        createdAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
}

function clearRecoveryMarker(extDir: string, pluginId: string): void {
  try {
    fs.unlinkSync(recoveryMarkerPath(extDir, pluginId));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

function recoveryRequiredError(
  pluginId: string,
  error: unknown,
): Error & {
  code: 'PLUGIN_RECOVERY_REQUIRED';
} {
  return Object.assign(
    new Error(
      `plugin ${pluginId} recovery required: ${
        error instanceof Error ? error.message : String(error)
      }`,
    ),
    { code: 'PLUGIN_RECOVERY_REQUIRED' as const },
  );
}

/** Deactivate budget for the in-process (bundled, `unsafe.mainProcess`) tier
 *  before the inert kill backstop fires. Deliberately generous: see the
 *  comment at the `killAfterMs` spread in createExtensionHost below. */
const IN_PROCESS_KILL_AFTER_MS = 30_000;

/** #140: the most the window waits for in-process (`unsafe.mainProcess`)
 *  entries to report 'activated'. Activation keeps going past it. */
export const IN_PROCESS_READY_MS = 5_000;

/** #137: idle time before an allowlisted utility host soft-stops. */
export const DORMANT_AFTER_MS = 5 * 60_000;

export interface InProcessStartReport {
  /** ms from startInProcess() to 'activated', per entry that made it. */
  activatedMs: Record<string, number>;
  /** Entries still 'activating' at the bound. */
  pending: string[];
}

export interface ExtensionPlatformDeps {
  extDir: string;
  /** Second discovery root for extensions shipped inside the app package
   *  (e.g. resources/bundled-extensions). Entries found here: origin
   *  'bundled', bundled manifest tier (may declare privileged caps),
   *  auto-consented, not uninstallable. */
  bundledDir?: string;
  /** Mutable data root for bundled extensions' `host.self.dataDir` — their
   *  install dir (inside the app package) is read-only/replaced on update,
   *  so it can never double as a data dir the way a marketplace/dev
   *  extension's install dir does. When omitted, defaults to a
   *  `bundled-extensions-data` directory sibling of `extDir`. */
  bundledDataDir?: string;
  /** Opaque main-process handle handed to in-process privileged extensions
   *  ('unsafe.mainProcess') as activate()'s extras.mainProcess. Core never
   *  types it; the product build supplies it. */
  mainApi?: unknown;
  /** Builds a caller-bound main-process handle for each privileged plugin. */
  mainApiForPlugin?: (pluginId: string) => unknown;
  /** The one boot-owned worker service. */
  db?: AppDb;
  attention: AttentionService;
  /** The lookouts the extensions reach (platform 2.26.0): the registry their
   *  blocks and recipes are added to, and the operations `host.lookouts`
   *  runs, the same ones the MCP tools and the app use. Absent (some tests):
   *  contributions are ignored and `host.lookouts` rejects. */
  lookouts?: { blocks: BlockRegistry; coreOps: Pick<CoreOps, 'run'> };
  sync?: SyncService;
  /** The power rule behind `host.jobs` (the scheduler's), and the computer
   *  waking from sleep. Absent (tests): nothing is ever parked. */
  power?: {
    parked(): boolean;
    onParked(fn: (parked: boolean) => void): () => void;
    onResume?(fn: () => void): () => void;
  };
  /** The store behind `host.prefs` (the app's `CorePrefs`). */
  prefs?: SurfaceDeps['prefs'];
  /** The store behind `host.secrets` (`store.secrets`). */
  secrets?: SurfaceDeps['secrets'];
  /** The user's extension set (`core.extensions`, spec 7.9). Absent: the
   *  platform neither records nor reconciles. */
  extensionSet?: ExtensionSetStore;
  /** Trusted root grants restored/created by product main-process flows. */
  fileRoots?: FileRootRegistry;
  /** The app's userData dir — a declared root may never cover or sit inside it. */
  userDataDir?: string;
  /** Home directory declared `~/` roots resolve against (test seam; default
   *  `os.homedir()`). */
  homeDir?: string;
  /** Optional test/integration seam; production uses the guarded default. */
  networkFactory?: (owner: string, signal: AbortSignal) => NetworkService;
  store: CoreStore;
  /** What `host.query`'s interactive reads go through: the read worker, so
   *  a search never queues behind ingest on the writer. Bulk pages
   *  (documentPage, seedPage) stay on the writer: on the one read worker
   *  they held MCP, renderer and search reads for seconds. Omitted (tests),
   *  the writer's `store.read` answers everything. */
  reads?: Query;
  sources: SourceRegistry;
  /** Where cap-gated extension Senders land. Same lifecycle as `sources`:
   *  registered on activation, dropped on every host exit (crash included),
   *  re-registered by the respawn. */
  senders: SenderRegistry;
  /** Calendar writers (platform 2.16.0). Optional only so test harnesses
   *  need not pass one; omitted, the platform keeps a private registry. */
  calendarWriters?: CalendarWriterRegistry;
  scheduler: CoreScheduler;
  registerTool(tool: McpTool): () => void;
  /** `lane` is deliberately excluded here: it is supplied at surface-build
   *  time from `laneState()` below, not carried on this dep, so every
   *  existing caller of this constructor keeps compiling unchanged. */
  inference: Omit<SurfaceDeps['inference'], 'lane'>;
  /** Resolves the CURRENT `LaneState` (open / disabled / battery /
   *  until-idle / until-night) on demand — both `host.inference.lane()`
   *  and the `platform.lane` event call this SAME resolver, which is what
   *  makes them unable to disagree. The extension platform cannot compute
   *  this itself (`backgroundLaneState` needs `platform.prefs` and
   *  `platform.scheduler.env`, which this platform never receives), so the
   *  construction site (main.ts) injects it. */
  laneState(): LaneState;
  logSink: LogSink;
  notify(msg: string, level?: LogLevel): void;
  transportFactory(extensionId: string): HostTransport;
  onChange(snapshot: ExtensionSnapshot[]): void;
  hostTimeouts?: {
    readyTimeoutMs?: number;
    activateTimeoutMs?: number;
    /** Budget for a child's own deactivate() before the kill backstop fires.
     *  Defaults to 2000 ms for a forked child; the in-process tier gets
     *  IN_PROCESS_KILL_AFTER_MS instead (see transportFactory). Overriding
     *  here wins for BOTH tiers. */
    killAfterMs?: number;
    /** Backoff before handshake-retry `attempt` (test seam; default 10 s ×3). */
    handshakeRetryDelayMs?(attempt: number): number;
  };
  /** How long commits are gathered before one `corpus.changed` event goes
   *  out (test seam; default `CORPUS_CHANGED_MS`). */
  corpusChangedMs?: number;
  /** #137: utility extensions that may go dormant when idle — the product's
   *  audited allowlist (product.json `dormantExtensions`). Absent/empty: none.
   *  `KIA_DORMANT_HOSTS=0` disables dormancy regardless. Never applies to
   *  bundled or `unsafe.mainProcess` entries. */
  dormantExtensions?: readonly string[];
  /** product.json `testNetExtensionId`: the one extension that may get the test loopback allowance. */
  testNetExtensionId?: string;
  /** Test seam for DORMANT_AFTER_MS. */
  dormantAfterMs?: number;
  download?: InstallerDeps['download'];
  /** OAuth plumbing for `contributes.sources: [{ id, oauth: 'google' }]`:
   *  register/unregister mirror the connect broker's profile map, and
   *  `refreshers` must be the SAME Map instance the engine reads token
   *  refreshers from (CorePlatform.refreshers). Optional so a platform
   *  without connect wiring (some tests) still runs — an oauth contribution
   *  then logs a warning instead of registering. */
  oauth?: {
    registerProfile(sourceId: string, profile: OAuthProfile): void;
    unregisterProfile(sourceId: string): void;
    refreshers: Map<
      string,
      (creds: Credentials) => Promise<Credentials | null>
    >;
  };
}

interface Entry {
  manifest: Manifest;
  dir: string;
  entryAbsPath: string;
  record?: InstalledRecord;
  origin: 'marketplace' | 'dev' | 'bundled';
  enabled: boolean;
  status: ExtensionStatus;
  error?: string;
  host: ReturnType<typeof createExtensionHost> | null;
  activation?: AbortController;
  sourceIds: string[];
  /** Loaded once per Entry (dir contents only change through reinstall,
   *  which rebuilds the Entry) — snapshot() must stay cheap. */
  iconDataUrl?: string;
  /** Stamp of the latest entry into 'activated' (see ExtensionSnapshot). */
  activatedAt?: string;
  /** When the current activation began — for the "activated in" log line. */
  activationStartedAt?: number;
  /** #137: soft-stopped host, registrations kept (snapshot `dormant`). */
  dormant?: boolean;
}

function descriptorForEntry(e: Entry): PluginDatabaseDescriptor | undefined {
  if (!e.manifest.caps.includes('db')) return undefined;
  const relative = e.manifest.database?.schema;
  if (!relative) {
    throw new Error(
      'PLUGIN_DB_DESCRIPTOR_REQUIRED: database.schema is required for db-capability plugins',
    );
  }
  const root = path.resolve(e.dir);
  const packageRoot = fs.realpathSync(root);
  const descriptorPath = path.resolve(root, relative);
  const resolvedDescriptorPath = fs.realpathSync(descriptorPath);
  const resolvedRel = path.relative(packageRoot, resolvedDescriptorPath);
  if (resolvedRel.startsWith('..') || path.isAbsolute(resolvedRel))
    throw new Error(
      'database.schema must resolve inside the extension directory',
    );
  const stat = fs.statSync(resolvedDescriptorPath);
  if (!stat.isFile() || stat.size > MAX_DESCRIPTOR_BYTES)
    throw new Error(
      'database.schema must be a regular file no larger than 4 MiB',
    );
  return parseDatabaseDescriptor(
    JSON.parse(fs.readFileSync(resolvedDescriptorPath, 'utf8')),
  );
}

export interface ExtensionPlatform {
  /** Emits a platform event (`meta.from === 'platform'`) to subscribers. */
  emitPlatformEvent(name: string, payload: unknown): void;
  /** Finds the installed and bundled extensions without activating any, so
   *  a factory reset can run before they do (alpha-cent#192). `start()`
   *  loads them itself when this has not run. */
  load(): Promise<void>;
  start(): Promise<void>;
  /** #140: starts the enabled in-process (`unsafe.mainProcess`) entries and
   *  resolves once each has left 'activating' — or at `boundMs` (default
   *  IN_PROCESS_READY_MS), logging the ones still pending. Never awaits a
   *  handshake retry; activation continues in the background. */
  startInProcess(opts?: { boundMs?: number }): Promise<InProcessStartReport>;
  /** #140: starts every enabled utility-process entry (all but in-process).
   *  Resolves when each activate() returned. `signal` (the boot chain's):
   *  once aborted, nothing further spawns — queued activations are skipped
   *  and pending ones cancelled before host.start(). */
  startUtility(signal?: AbortSignal): Promise<void>;
  stop(): Promise<void>;
  snapshot(): ExtensionSnapshot[];
  installPreview(
    ref: string,
  ): Promise<ExtensionPreview | { ok: false; error: string }>;
  installCommit(
    token: string,
  ): Promise<{ ok: boolean; id?: string; error?: string }>;
  uninstall(id: string): Promise<{ ok: boolean; error?: string }>;
  /** Installs a connector from its pinned ref and records its consent here
   *  without a prompt (the user granted it on another of their devices).
   *  Preview and commit in one step. */
  installFromRef(
    ref: string,
    opts: InstallFromRefOpts,
  ): Promise<{ ok: boolean; id?: string; error?: string }>;
  /** Brings this device in line with the user's extension set (default: the
   *  stored one; nothing before one exists). Never changes the set. */
  reconcileExtensions(set?: ExtensionsSet): Promise<ReconcileResult>;
  /** Once, on a device that can write: the set from what is installed now. */
  seedExtensionSet(): Promise<void>;
  /** A join offer's connectors: marketplace installs with their refs, never a
   *  dev install (spec 7.9 rule 6). */
  offerExtensions(): ExtensionsSet;
  /** Master side of a join: adds the offered entries the set lacks. Returns
   *  the ids added. */
  unionExtensions(offered: ExtensionsSet): Promise<string[]>;
  /** A user action's set write failed and is waiting for a retry. */
  hasPendingExtensionRecords(): boolean;
  /** What the last reconcile could not install here, for Settings. */
  failedExtensions(): { id: string; name: string; error: string }[];
  setEnabled(
    id: string,
    enabled: boolean,
  ): Promise<{ ok: boolean; error?: string }>;
  /**
   * Records fresh consent for an installed extension's ON-DISK manifest
   * (the Marketplace "Review permissions" action), then activates it.
   * Consent is always read from the manifest on disk — never from
   * renderer-supplied caps — so the renderer can only confirm, not grant,
   * whatever the manifest actually declares.
   */
  grantConsent(id: string): Promise<{ ok: boolean; error?: string }>;
  /** The source of a declared contributed page (`dist/ui/<id>.js`) of an
   *  enabled extension. The path comes from the platform's own entry, never
   *  from the request; throws naming the reason otherwise. */
  uiSource(
    extensionId: string,
    contributionId: string,
  ): Promise<{ source: string }>;
  /** Factory-reset extension-owned namespaces, then restart eligible hosts.
   *  `beforeCoreWipe` runs after every extension reset succeeded and right
   *  before the core wipe; it does not run when an extension reset failed. */
  resetAll(opts?: {
    beforeCoreWipe?: () => Promise<void>;
  }): Promise<ResetAllResult>;
  /**
   * Re-resolves `laneState()` and emits `platform.lane` when it changed
   * since the last emission — see `createLaneGate`. Called from main.ts's
   * 5 s publisher tick, which is the only trigger; `createLaneGate` dedups,
   * so reason-only changes (e.g. 'battery' -> 'until-synced') emit exactly
   * once. `wake` (a pending lane wake consumed by the same tick) re-emits
   * 'open' even when unchanged, so an extension whose background request was
   * refused between two ticks is told the lane reopened. Never throws.
   */
  refreshLane(wake?: boolean): void;
  /** B1: dispatches an `ext:invoke` request to whichever extension
   *  incarnation currently owns (extensionId, name) in the ui registry.
   *  ALWAYS resolves an envelope — never rejects, so `ext:invoke`'s own
   *  ipcMain.handle can pass this straight through unchanged. */
  callUi(
    extensionId: string,
    name: string,
    payload: unknown,
    /** `timeoutMs`: this call's own bound instead of the 20 seconds every
     *  call gets (a flow that is long by nature). Not applied to a call a
     *  follower forwards to the leader. */
    opts?: { timeoutMs?: number },
  ): Promise<ExtInvokeEnvelope>;
  /** Subscribes to every extension's `ui.broadcast` — the product's
   *  `ext:push` relay is the one caller. */
  onUiBroadcast(cb: (evt: UiBroadcastEvent) => void): () => void;
}

export interface ResetAllFailure {
  pluginId: string;
  code: 'PLUGIN_RECOVERY_REQUIRED';
  error: string;
}

export interface ResetAllResult {
  ok: boolean;
  failed: ResetAllFailure[];
}

/** A second: an ingest that commits hundreds of times a second wakes the
 *  extensions once a second, and a single commit is seen within one. */
export const CORPUS_CHANGED_MS = 1_000;

/**
 * Gathers commit signals behind the `corpus.changed` event: the first one
 * starts a timer and the ones that follow ride on it, so `emit` runs at most
 * once per `ms` and never later than `ms` after a commit. `stop()` drops a
 * pending emission.
 */
export function createCommitGate(
  emit: () => void,
  ms: number,
): { note(): void; stop(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return {
    note() {
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        emit();
      }, ms);
      timer.unref?.();
    },
    stop() {
      if (timer) clearTimeout(timer);
      timer = undefined;
    },
  };
}

/**
 * Pure de-duplication gate behind the `platform.lane` event. `check()`
 * resolves `laneState()`, compares it against the last value THIS gate
 * emitted, and calls `emit(state)` only when it changed — so a
 * `'battery' -> 'disabled'` transition (both CLOSED — the plane's own
 * boolean never flips) still emits, exactly as much as `'disabled' ->
 * 'open'` does. `refreshLane()`, called by main.ts's 5 s publisher, is the
 * only trigger; the single `last` comparison means no duplicate and no skipped transition.
 * Exception: `check(true)` (a lane wake — background work was refused since
 * the last tick) re-emits an unchanged 'open', because the extension may have
 * been refused in between and would otherwise never learn the lane reopened.
 *
 * A throw from `laneState()` or `emit()` is caught and reported to
 * `onError` rather than propagating into the publisher tick.
 *
 * Exported for direct unit testing of the emission/dedup/error-guard
 * behavior without spinning up a full extension host.
 */
export function createLaneGate(
  laneState: () => LaneState,
  emit: (state: LaneState) => void,
  onError: (err: unknown) => void,
): { check(wake?: boolean): void } {
  let last: LaneState | null = null;
  return {
    check(wake = false) {
      try {
        const state = laneState();
        if (state === last && !(wake && state === 'open')) return;
        last = state;
        emit(state);
      } catch (err) {
        onError(err);
      }
    },
  };
}

export function createExtensionPlatform(
  deps: ExtensionPlatformDeps,
): ExtensionPlatform {
  const entries = new Map<string, Entry>();
  // Known from the manifests, before any connector has registered: a resumed
  // join waits only for those that move their own login (multi-device sync).
  deps.sources.setPrepareExportAdvertiser?.((id) =>
    [...entries.values()].some(
      (e) => e.enabled && prepareExportContributions(e.manifest).includes(id),
    ),
  );
  const calendarWriters =
    deps.calendarWriters ?? createCalendarWriterRegistry();
  const bus = createEventBus(deps.logSink);
  // Step 3: an applied delta names the copied tables it touched, so an
  // extension that shows them can refresh.
  // `tables` are the stored names; `plugins` gives each plugin its own
  // tables by logical name, so no extension has to know how they are stored.
  deps.sync?.onApplied?.((tables) =>
    bus.emit('platform', 'sync.applied', {
      tables,
      plugins: pluginTablesOf(tables),
    }),
  );
  // The one leader fact, published to every extension on each change.
  deps.sync?.onRole?.((r) => bus.emit('platform', 'sync.role', r));
  // The power rule and the wake from sleep, for `host.jobs`.
  const offParked = deps.power?.onParked((parked) =>
    bus.emit('platform', POWER_PARKED, { parked }),
  );
  const offResume = deps.power?.onResume?.(() =>
    bus.emit('platform', POWER_RESUMED, {}),
  );
  // B1: ONE registry shared across every extension's incarnations, same
  // lifetime as `bus` — see ui-registry.ts's header for why identity is
  // keyed on DbOwner.handle rather than the coarser incarnation timestamp.
  const uiRegistry = createUiRegistry();

  // The payload carries the RESOLVED LaneState, not the raw boolean the
  // plane owns, so a listener learns WHY the lane is closed (battery vs.
  // disabled vs. outside the window) — not only that it flipped. Both
  // triggers below share this ONE gate instance (see createLaneGate), so
  // `lane()`, this event, and `refreshLane()` can never disagree.
  //
  // `refreshLane()` (called by main.ts's 5 s publisher) is the only trigger;
  // `createLaneGate` dedups so reason-only changes (e.g. 'battery' ->
  // 'until-synced') emit exactly once.
  const laneGate = createLaneGate(
    deps.laneState,
    (state) => bus.emit('platform', 'platform.lane', { state }),
    (err) =>
      deps.logSink.log(
        'platform',
        'error',
        `platform.lane emit failed: ${String(err)}`,
      ),
  );
  let running = false;
  // The corpus changed: every commit the change feed can see, gathered so a
  // burst is one event. No payload: a follower reads on from its own cursor
  // (`documentPage({ afterSeq })`), which is what makes a missed or merged
  // event harmless.
  const commitGate = createCommitGate(() => {
    if (running) bus.emit('platform', 'corpus.changed', {});
  }, deps.corpusChangedMs ?? CORPUS_CHANGED_MS);
  deps.store.onCommit?.(() => {
    if (running) commitGate.note();
  });
  let offWorker: (() => void) | undefined;
  const onWorkerRespawn = () => {
    if (!running) return;
    void Promise.all(
      [...entries.keys()].map((id) =>
        runExclusive(id, async () => {
          const e = entries.get(id);
          if (!e?.enabled) return;
          await deactivate(e);
          if (e.enabled) await activate(e);
        }),
      ),
    ).catch((error) =>
      deps.logSink.log(
        'extensions',
        'error',
        `worker respawn host rebuild failed: ${String(error)}`,
      ),
    );
  };

  // Per-extension lifecycle serialization. Keyed on the extension id string
  // (NOT on an Entry object reference) so a composite op that replaces an
  // Entry (installCommit's deactivate-existing → build-new-Entry sequence)
  // still chains onto the SAME queue as any other op for that id — a
  // replaced Entry can never fork a second, independent chain.
  //
  // `runExclusive` chains `fn` onto whatever is queued for `id`, but the
  // chain link stored for the NEXT caller always settles (via the trailing
  // .then(ok, ok)) regardless of whether `fn` itself resolved or rejected —
  // so one op's failure can never wedge every later op on that id. The
  // caller of `runExclusive` still gets `fn`'s own outcome (resolution or
  // rejection) via the returned promise.
  const opChains = new Map<string, Promise<void>>();

  function runExclusive<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = opChains.get(id) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    opChains.set(
      id,
      run.then(
        () => undefined,
        () => undefined,
      ),
    );
    return run;
  }

  function registerLifecycleListeners(): void {
    if (!offWorker && deps.db?.onWorkerRespawn)
      offWorker = deps.db.onWorkerRespawn(onWorkerRespawn);
  }

  const installer = createInstaller({
    extDir: deps.extDir,
    download: deps.download,
    bundledIds: () =>
      new Set(
        [...entries.values()]
          .filter((e) => e.origin === 'bundled')
          .map((e) => e.manifest.id),
      ),
    sourceIdOwners: () => {
      const owners: Record<string, string> = {};
      for (const d of deps.sources.list()) owners[d.id] = 'builtin';
      for (const [id, e] of entries) {
        for (const { id: sid } of sourceContributions(e.manifest))
          owners[sid] = id;
      }
      return owners;
    },
  });

  const snapshot = (): ExtensionSnapshot[] =>
    [...entries.values()].map((e) => ({
      id: e.manifest.id,
      name: e.manifest.name,
      version: e.manifest.version,
      origin: e.origin,
      enabled: e.enabled,
      status: e.status,
      error: e.error,
      caps: e.manifest.caps as Cap[],
      sourceIds: sourceContributions(e.manifest).map((s) => s.id),
      oauthSources: oauthSourceBindings(e.manifest),
      fileRoots: e.manifest.fileRoots,
      iconDataUrl: e.iconDataUrl,
      ref: e.record?.ref,
      // B3: always an array — an extension with no contributes.ui yields
      // [], never undefined (uiContributions' own contract).
      ui: uiContributions(e.manifest),
      activatedAt: e.activatedAt,
      ...(e.dormant ? { dormant: true } : {}),
    }));

  const changed = () => deps.onChange(snapshot());

  /** Re-checked on every status change: the waiters behind whenSettled. */
  const statusWatchers = new Set<() => void>();

  /** Resolves true once entry `id` is gone or no longer 'activating';
   *  false at `timeoutMs`. */
  function whenSettled(id: string, timeoutMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = (settled: boolean) => {
        if (timer) clearTimeout(timer);
        statusWatchers.delete(check);
        resolve(settled);
      };
      function check(): void {
        if (entries.get(id)?.status !== 'activating') done(true);
      }
      statusWatchers.add(check);
      timer = setTimeout(() => done(false), timeoutMs);
      timer.unref?.();
      check();
    });
  }

  /** THE one path that changes an external extension's declared-root grants:
   *  its consented declarations while consent covers it, [] otherwise
   *  (lapsed consent, uninstall). Bundled extensions own their grants via
   *  mainApi.grantRoot and are never swept. Called only while the entry has
   *  no live host, so revoking fires no watcher. */
  async function syncDeclaredRoots(
    e: Entry,
    declared: readonly DeclaredFileRoot[],
  ): Promise<void> {
    if (e.origin === 'bundled' || !deps.fileRoots) return;
    await reconcileDeclaredRoots({
      registry: deps.fileRoots,
      extensionId: e.manifest.id,
      declared,
      home: deps.homeDir ?? os.homedir(),
      userDataDir: deps.userDataDir,
      log: (level, msg) => deps.logSink.log('extensions', level, msg),
    });
  }

  const setStatus = (e: Entry, status: ExtensionStatus, error?: string) => {
    if (status !== 'activated') e.dormant = false;
    if (status === 'activated' && e.status !== 'activated') {
      e.activatedAt = new Date().toISOString();
      if (e.activationStartedAt !== undefined)
        deps.logSink.log(
          `extension:${e.manifest.id}`,
          'info',
          `activated in ${Date.now() - e.activationStartedAt} ms`,
        );
    }
    // The status is otherwise only visible to the renderer; a failed
    // activation must leave a trace in the log.
    if (status === 'errored' && (e.status !== 'errored' || e.error !== error))
      deps.logSink.log(
        `extension:${e.manifest.id}`,
        'error',
        `extension errored: ${error ?? 'unknown error'}`,
      );
    e.status = status;
    e.error = error;
    changed();
    for (const check of [...statusWatchers]) check();
  };

  async function consentCovers(manifest: Manifest): Promise<boolean> {
    const rec = await deps.store.consents.latest(manifest.id);
    return (
      rec !== null &&
      rec.manifestVersion === manifest.version &&
      manifest.caps.every((c) => rec.caps.includes(c)) &&
      fileRootsCovered(manifest.fileRoots, rec.fileRoots) &&
      (uiContributions(manifest).length === 0 || rec.pages)
    );
  }

  /** Credentials for an extension Sender, resolved host-side at send time
   *  (past the confirmation gate): refreshed exactly like a pull's
   *  `session.credentials()`. A refresh the provider REJECTED (revoked or
   *  expired grant) is re-worded into the outbound layer's auth contract —
   *  `reconnect … in Settings` — because the send pipeline classifies by
   *  message text, and the provider's own wording would render as "may have
   *  been sent" for a send that never started. */
  async function senderCredentials(
    sourceId: string,
    accountId: AccountId,
  ): Promise<Credentials | null> {
    try {
      return await freshCredentials({
        vault: deps.store.vault,
        account: accountId,
        refresh: deps.oauth?.refreshers.get(sourceId),
        warn: (msg) => deps.logSink.log(`sender:${sourceId}`, 'warn', msg),
      });
    } catch (err) {
      const name = deps.sources.get(sourceId)?.descriptor.name ?? sourceId;
      // Anything else failed before the sender was called (the refresh of an
      // expired token, say): provably not sent, so the outbox offers Retry
      // instead of "delivery uncertain" (the `not sent: ` contract).
      if (sourceErrorCode(err) !== 'auth') {
        throw new Error(
          `not sent: the ${name} sign-in could not be renewed just now — check the connection and try again`,
        );
      }
      const account = await deps.store.account(accountId);
      throw new Error(
        `your ${name} sign-in has expired — reconnect ${account?.identifier ?? 'the account'} in Settings`,
      );
    }
  }

  /** One `host.lookouts` call, as the extension: the same core operations the
   *  AI tools and the app use, with a caller that carries the extension's id.
   *  The service decides what that extension may see and change: one that is
   *  not bundled only its own lookouts, a bundled one all of them. */
  function runLookoutsOp(
    e: Entry,
    op: string,
    payload: unknown,
  ): Promise<unknown> {
    const bundled = e.origin === 'bundled';
    return deps.lookouts!.coreOps.run(op as CoreOpName, payload, {
      client: e.manifest.name,
      // An extension that ships with the app is the app; an outside one is a
      // client, so what it sets up leaves the quiet "added" item the person
      // can see.
      transport: bundled ? 'app' : 'local',
      ext: { id: e.manifest.id, all: bundled },
    });
  }

  /** At most this many lookout blocks, and as many recipes, per extension. */
  const MAX_LOOKOUT_DECLS = 20;
  /** Skip warnings per extension activation, before one line counts the rest. */
  const MAX_SKIP_WARNINGS = 20;

  /** Adds the extension's lookout blocks and recipes to the registry and
   *  returns what takes them out again. The manifest's lists are the filter;
   *  what fails the registry's own checks is skipped with a warning that
   *  names it and says why, and never stops the activation or the other
   *  blocks. */
  function registerLookouts(e: Entry, c: Contributions): () => void {
    const registry = deps.lookouts?.blocks;
    if (!registry) return () => {};
    const extId = e.manifest.id;
    // At most this many warnings per activation, then one line counting the
    // rest; names and reasons are cut so a hostile extension cannot flood the
    // log.
    let warned = 0;
    let unwarned = 0;
    const cut = (text: string, max: number): string => {
      const chars = Array.from(String(text));
      return chars.length <= max ? text : chars.slice(0, max).join('');
    };
    const skipped = (kind: 'block' | 'recipe', name: string, why: string) => {
      if (warned >= MAX_SKIP_WARNINGS) {
        unwarned += 1;
        return;
      }
      warned += 1;
      deps.logSink.log(
        `extension:${extId}`,
        'warn',
        `${extId}: lookout ${kind} "${cut(name, 60)}" skipped: ${cut(why, 200)}`,
      );
    };
    const isObject = (v: unknown): v is Record<string, unknown> =>
      typeof v === 'object' && v !== null && !Array.isArray(v);
    const skippedMore = clampSkippedCount(c.lookoutSkippedMore);
    unwarned += skippedMore;
    for (const m of (c.lookoutSkipped ?? []).slice(0, 100))
      skipped(m.kind, m.name, m.reason);
    const declaredBlocks = new Set(lookoutBlockContributions(e.manifest));
    const declaredRecipes = new Set(lookoutRecipeContributions(e.manifest));
    const blocks: LookoutBlockDecl[] = [];
    for (const b of c.lookoutBlocks ?? []) {
      if (!declaredBlocks.has(b.name)) {
        skipped('block', b.name, 'it is not declared in the manifest');
        continue;
      }
      if (!isObject(b.decl) || !isObject(b.decl.params)) {
        skipped('block', b.name, 'it has no parameters description');
        continue;
      }
      if (blocks.length >= MAX_LOOKOUT_DECLS) {
        skipped(
          'block',
          b.name,
          `over the limit of ${MAX_LOOKOUT_DECLS} blocks`,
        );
        continue;
      }
      blocks.push({
        ...(b.decl as Omit<LookoutBlockDecl, 'id'>),
        id: `${extId}/${b.name}`,
        // A block that does not say what leaves the device is treated as
        // saying nothing does; the registry then refuses it when the
        // extension may use the network.
        egress: typeof b.decl.egress === 'string' ? b.decl.egress : null,
      });
    }
    const recipes: LookoutRecipeDecl[] = [];
    for (const r of c.lookoutRecipes ?? []) {
      if (!declaredRecipes.has(r.name)) {
        skipped('recipe', r.name, 'it is not declared in the manifest');
        continue;
      }
      if (!isObject(r.decl) || !isObject(r.decl.params)) {
        skipped('recipe', r.name, 'it has no parameters description');
        continue;
      }
      if (recipes.length >= MAX_LOOKOUT_DECLS) {
        skipped(
          'recipe',
          r.name,
          `over the limit of ${MAX_LOOKOUT_DECLS} recipes`,
        );
        continue;
      }
      recipes.push({
        ...(r.decl as Omit<LookoutRecipeDecl, 'id'>),
        id: `${extId}/${r.name}`,
      });
    }
    // Declared in the manifest but not returned from activate(). When the
    // child could not name every skip, the names are not all known, so this
    // cannot be exact and is left out.
    if (skippedMore === 0) {
      const accounted = new Set([
        ...(c.lookoutBlocks ?? []).map((b) => `block:${b.name}`),
        ...(c.lookoutRecipes ?? []).map((r) => `recipe:${r.name}`),
        ...(c.lookoutSkipped ?? []).map((m) => `${m.kind}:${m.name}`),
      ]);
      for (const name of declaredBlocks)
        if (!accounted.has(`block:${name}`))
          skipped('block', name, 'declared but not returned');
      for (const name of declaredRecipes)
        if (!accounted.has(`recipe:${name}`))
          skipped('recipe', name, 'declared but not returned');
    }
    try {
      const { refused } = registry.setExtension(
        extId,
        {
          title: e.manifest.name,
          hasNet: e.manifest.caps.includes('net'),
        },
        blocks,
        recipes,
        async (name, input, options) => {
          try {
            if (!e.host) throw markGone(new Error('extension is not running'));
            return await e.host.callLookoutBlock(name, input, options);
          } catch (error) {
            // The extension's process exited, was stopped or is not running:
            // the block is unavailable, which is not the lookout's fault.
            // Same mechanism as a block that is not registered.
            if (error instanceof Error && isHostGone(error)) {
              throw new BlockMissing(`${extId}/${name}`);
            }
            throw error;
          }
        },
      );
      for (const r of refused) {
        const kind = recipes.some((x) => x.id === r.name) ? 'recipe' : 'block';
        skipped(kind, r.name.slice(extId.length + 1), r.why);
      }
    } catch (error) {
      deps.logSink.log(
        `extension:${extId}`,
        'warn',
        `${extId}: lookouts refused: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (unwarned > 0) {
      deps.logSink.log(
        `extension:${extId}`,
        'warn',
        `${extId}: ${unwarned} more lookout contributions skipped`,
      );
    }
    return () => {
      try {
        registry.setExtension(extId, null, [], [], () =>
          Promise.reject(new Error('extension stopped')),
        );
      } catch {
        // Nothing further to undo.
      }
    };
  }

  function registerContributions(
    e: Entry,
    c: Contributions,
    makeSource: (entry: Contributions['sources'][number]) => Source,
  ): () => void {
    const declared = new Map(
      sourceContributions(e.manifest).map((d) => [d.id, d]),
    );
    const declaredSenders = new Set(senderContributions(e.manifest));
    const declaredTools = new Set(toolContributions(e.manifest));
    const declaredWriters = new Set(calendarWriterContributions(e.manifest));
    const registeredWriters: string[] = [];
    const registeredSources: string[] = [];
    const registeredOAuthSources: string[] = [];
    const registeredSenders: string[] = [];
    const toolDisposers: Array<() => void> = [];
    for (const s of c.sources) {
      const contribution = declared.get(s.descriptor.id);
      if (!contribution) {
        deps.logSink.log(
          `extension:${e.manifest.id}`,
          'warn',
          `source id '${s.descriptor.id}' is not declared in the manifest — skipping`,
        );
        continue;
      }
      const existing = deps.sources.get(s.descriptor.id);
      if (existing && !e.sourceIds.includes(s.descriptor.id)) {
        deps.logSink.log(
          `extension:${e.manifest.id}`,
          'warn',
          `source id '${s.descriptor.id}' already registered — skipping`,
        );
        continue;
      }
      const badOptions = validateSourceOptions(s.descriptor.options);
      if (badOptions !== null) {
        deps.logSink.log(
          `extension:${e.manifest.id}`,
          'warn',
          `source '${s.descriptor.id}' has invalid options (${badOptions}) — skipping`,
        );
        continue;
      }
      deps.sources.register(makeSource(s));
      registeredSources.push(s.descriptor.id);
      if (contribution.oauth) {
        if (deps.oauth) {
          const provider = oauthProviders[contribution.oauth];
          deps.oauth.registerProfile(s.descriptor.id, provider.profile);
          deps.oauth.refreshers.set(s.descriptor.id, provider.refresher);
          registeredOAuthSources.push(s.descriptor.id);
        } else {
          deps.logSink.log(
            `extension:${e.manifest.id}`,
            'warn',
            `source '${s.descriptor.id}' declares oauth: '${contribution.oauth}' but this platform has no OAuth wiring — connect will fail`,
          );
        }
      }
    }
    e.sourceIds = registeredSources;
    // Senders, AFTER e.sourceIds is refreshed above so the third gate below
    // can test against the ids this activation genuinely registered.
    //
    // `c.senders` arrives UNFILTERED from the child — it is built purely
    // from activate()'s return value and the child has no access to the
    // manifest — so this triple gate is the ONLY filter between "the
    // extension said so" and a live outbound transport:
    //   (a) the manifest declares the 'send' cap (consented at install),
    //   (b) the id is listed in contributes.senders (disclosed up front),
    //   (c) the id is a source this extension actually registered just now
    //       (never someone else's source, never a phantom id).
    for (const id of c.senders) {
      const scope = `extension:${e.manifest.id}`;
      if (!e.manifest.caps.includes('send')) {
        deps.logSink.log(
          scope,
          'warn',
          `sender for source '${id}' requires the 'send' cap, which this extension does not declare — skipping`,
        );
        continue;
      }
      if (!declaredSenders.has(id)) {
        deps.logSink.log(
          scope,
          'warn',
          `sender id '${id}' is not declared in contributes.senders — skipping`,
        );
        continue;
      }
      if (!registeredSources.includes(id)) {
        deps.logSink.log(
          scope,
          'warn',
          `sender id '${id}' has no registered source of that id — skipping`,
        );
        continue;
      }
      const drafts = c.drafts?.includes(id)
        ? extensionDraftMirror((op, accountId, args) =>
            senderCredentials(id, accountId as AccountId).then((credentials) =>
              withTimeout(
                e.host!.callDraft(id, op, args, { credentials }),
                60_000,
                `extension draft ${op} for '${id}' timed out after 60s`,
              ),
            ),
          )
        : undefined;
      deps.senders.register(id, {
        ...(drafts ? { drafts } : {}),
        send: async (intent) => {
          // An out-of-process sender has no vault access of its own, so the
          // host resolves the account's credentials here — at send time,
          // past the confirmation gate — and hands them over in the ctx.
          // Passed UNCONDITIONALLY: SenderContext is optional on the
          // Sender contract, so a dropped argument would compile silently.
          const credentials = await senderCredentials(id, intent.accountId);
          const call = e.host!.callSender(id, intent, { credentials });
          // The RPC has no timeout; a hung child must not wedge the
          // confirmation pipeline (the row would sit in 'sending').
          return await withTimeout(
            call,
            60_000,
            `extension sender '${id}' timed out after 60s`,
          );
        },
      });
      registeredSenders.push(id);
    }
    // Calendar writers (platform 2.16.0): the same triple gate as senders —
    // the cap, the manifest list, and a source this activation registered.
    for (const id of c.calendarWriters ?? []) {
      const scope = `extension:${e.manifest.id}`;
      if (!e.manifest.caps.includes('calendar.write')) {
        deps.logSink.log(
          scope,
          'warn',
          `calendar writer for source '${id}' requires the 'calendar.write' cap, which this extension does not declare — skipping`,
        );
        continue;
      }
      if (!declaredWriters.has(id)) {
        deps.logSink.log(
          scope,
          'warn',
          `calendar writer id '${id}' is not declared in contributes.calendarWriters — skipping`,
        );
        continue;
      }
      if (!registeredSources.includes(id)) {
        deps.logSink.log(
          scope,
          'warn',
          `calendar writer id '${id}' has no registered source of that id — skipping`,
        );
        continue;
      }
      // Credentials resolved host-side per call, exactly as for a sender;
      // the child's writer gets them in ctx. 60 s bounds a hung child.
      const call = (
        op: CalendarWriterOp,
        accountId: AccountId,
        args: unknown[],
      ): Promise<unknown> =>
        senderCredentials(id, accountId).then((credentials) =>
          withTimeout(
            e.host!.callCalendar(id, op, args, { credentials }),
            60_000,
            `extension calendar ${op} for '${id}' timed out after 60s`,
          ),
        );
      calendarWriters.register(id, {
        listCalendars: (accountId) =>
          call('listCalendars', accountId, []) as Promise<WritableCalendar[]>,
        createEvent: (intent) =>
          call('createEvent', intent.accountId, [
            intent,
          ]) as Promise<CreatedEvent>,
        updateEvent: (patch) =>
          call('updateEvent', patch.accountId, [
            patch,
          ]) as Promise<UpdatedEvent>,
      });
      registeredWriters.push(id);
    }
    // Like `c.senders`, `c.tools` arrives unfiltered from the child —
    // activate() may return any name — so `contributes.tools` is the filter.
    for (const t of c.tools) {
      if (!declaredTools.has(t.name)) {
        deps.logSink.log(
          `extension:${e.manifest.id}`,
          'warn',
          `tool '${t.name}' is not declared in the manifest — skipping`,
        );
        continue;
      }
      toolDisposers.push(
        deps.registerTool({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          tier: t.tier,
          overview: t.overview,
          call: (args) => e.host!.callTool(t.name, args),
        }),
      );
    }
    const lookoutsOwned = registerLookouts(e, c);
    bus.emit('platform', 'extension.activated', { id: e.manifest.id });
    // This disposer runs on EVERY host exit — a deliberate deactivate() as
    // well as the supervisor's own CRASH cleanup — so it must only undo the
    // source-registry/tool registration, not stop cadence jobs: a crashed
    // extension respawns and re-registers its sources, and the surviving
    // cadence job's next engine.run should self-heal against them. Cadence
    // unregistration lives in deactivate() below instead, which only runs
    // for orchestrator-initiated deactivate/uninstall/disable.
    return () => {
      registeredSources.forEach((sid) => deps.sources.unregister(sid));
      // OAuth profile/refresher cleanup mirrors the source registrations
      // exactly (same disposer, same crash-respawn re-registration) — a
      // profile or refresher can never outlive its source registration, and
      // upgrade/reinstall re-registers fresh entries.
      registeredOAuthSources.forEach((sid) => {
        deps.oauth?.unregisterProfile(sid);
        deps.oauth?.refreshers.delete(sid);
      });
      // Only the ids THIS activation registered — never a re-derivation from
      // the manifest. A sender the gates above skipped was never ours to
      // unregister, and blindly dropping it would tear down whatever else
      // holds that id.
      registeredSenders.forEach((sid) => deps.senders.unregister(sid));
      registeredWriters.forEach((sid) => calendarWriters.unregister(sid));
      toolDisposers.forEach((d) => d());
      lookoutsOwned();
      bus.emit('platform', 'extension.deactivated', { id: e.manifest.id });
    };
  }

  /** Stops the scheduler cadence jobs for an extension's currently
   *  registered accounts. Called ONLY from deactivate() (orchestrator-
   *  initiated deactivate/uninstall/disable, spec §3.8) — never from the
   *  registerContributions disposer, which also runs on crash cleanup. */
  async function unregisterCadence(e: Entry): Promise<void> {
    const accounts = await deps.store.read.accounts().catch(() => []);
    for (const sid of e.sourceIds) {
      accounts
        .filter((a) => a.source === sid)
        .forEach((a) => deps.scheduler.unregister(`source:${sid}:${a.id}`));
    }
  }

  async function activate(e: Entry, bootSignal?: AbortSignal): Promise<void> {
    // Idempotency guard: a live/in-flight host already owns this entry — a
    // redundant setEnabled(true) (double-click, concurrent IPC, or any other
    // re-entrant call) is a no-op. This check, the host construction, and
    // the assignment below must all be synchronous (no `await` between
    // them) so a second concurrent activate(e) call can never slip through
    // the gap while the first call is off awaiting consent — it would see
    // `e.host` still null and race to create its own host too. Consent is
    // therefore checked AFTER reserving `e.host`, not before.
    if (e.host) return;
    const inProcess = e.manifest.caps.includes('unsafe.mainProcess');
    const dormancy =
      !inProcess &&
      e.origin !== 'bundled' &&
      process.env.KIA_DORMANT_HOSTS !== '0' &&
      (deps.dormantExtensions ?? []).includes(e.manifest.id) &&
      // The product's allowlist is of STORE connectors: a GitHub package
      // from outside the store (or a bare URL) claiming one of those ids is
      // not on it (spec §3). A local dev install is the developer's own.
      !isOutsideStore(
        readInstalled(deps.extDir).find((r) => r.id === e.manifest.id)?.ref,
      )
        ? { idleMs: deps.dormantAfterMs ?? DORMANT_AFTER_MS }
        : undefined;
    const host = createExtensionHost({
      extensionId: e.manifest.id,
      entryAbsPath: e.entryAbsPath,
      dataDir: ensureDataDir(e, deps),
      caps: e.manifest.caps as Cap[],
      transportFactory: inProcess
        ? () => {
            // Privileged tier: the real child runtime, in THIS process, over
            // the in-memory pair — same supervisor, no fork. loadExtensionModule
            // resolves the entry from the real filesystem even in the webpack
            // bundle (see its comment above for why it isn't createRequire).
            //
            // In-process semantics differ from a forked child in two ways
            // a bundled extension author must know (spec doc updated in
            // Task 9):
            //  1. kill() is simulateExit() — nothing is terminated. The
            //     primary stop path (the 'deactivate' message → the
            //     extension's own deactivate()) is identical to the forked
            //     tier; only the kill BACKSTOP is inert. A timer or server
            //     the extension leaks keeps running in the main process.
            //  2. There is no process boundary: an uncaught exception in
            //     extension async code hits the main process. Bundled tier
            //     = first-party trusted code, by definition.
            // A third difference is neutralized below: the require cache is
            // dropped for the extension's dir on exit, so disable→enable
            // loads a FRESH module instance — module-level state does not
            // survive re-activation, same as a forked child.
            const pair = createInMemoryHostPair();
            // Module._load keys Module._cache by the REAL (symlink-resolved)
            // path, not the path it was given — e.g. macOS os.tmpdir() is
            // itself a symlink (/var/folders -> /private/var/folders), so
            // comparing against the raw e.dir would silently never match.
            // Resolve once, now, while the dir is known to exist.
            let realDir = e.dir;
            try {
              realDir = fs.realpathSync(e.dir);
            } catch {
              /* dir vanished (e.g. mid-uninstall race) — fall back to e.dir */
            }
            pair.main.onExit(() => bustRequireCacheUnder(realDir));
            runExtensionHost(pair.child, {
              exit: (code) => pair.simulateExit(code),
              mainApi: deps.mainApiForPlugin
                ? deps.mainApiForPlugin(e.manifest.id)
                : deps.mainApi,
              requireModule: loadExtensionModule,
            });
            return pair.main;
          }
        : () => deps.transportFactory(e.manifest.id),
      role: () => deps.sync?.role() ?? LONE_ROLE,
      power: () => ({ parked: deps.power?.parked() ?? false }),
      makeSurfaces: async (deliverEvent, context, deliverFileChange) => {
        const owner =
          context?.owner ??
          ({
            kind: 'plugin' as const,
            extensionId: e.manifest.id,
            handle: `${e.manifest.id}:legacy-host`,
          } satisfies DbOwner);
        let opened = false;
        let network: ReturnType<typeof createNetworkService> | undefined;
        let files: ReturnType<typeof createScopedFiles> | undefined;
        try {
          if (deps.db?.plugin && e.manifest.caps.includes('db')) {
            await deps.db.plugin({
              op: 'open',
              pluginId: e.manifest.id,
              owner,
            });
            opened = true;
          }
          const serviceOwner = `${e.manifest.id}:${owner.handle ?? 'host'}`;
          if (KIA_TEST_HOOKS_SENTINEL)
            deps.logSink.log('extensions', 'info', KIA_TEST_HOOKS_SENTINEL);
          network = e.manifest.caps.includes('net')
            ? (deps.networkFactory?.(
                serviceOwner,
                context?.signal ?? new AbortController().signal,
              ) ??
              createNetworkService({
                owner: serviceOwner,
                signal: context?.signal,
                // Compiled test builds only, and only for the extension product.json
                // names (`testNetExtensionId`): one loopback port from the env.
                // Undefined (the default guard) otherwise.
                fetch: scopedTestNetFetch(
                  e.manifest.id,
                  deps.testNetExtensionId,
                  process.env,
                  KIA_TEST_HOOKS,
                ),
                log: (event) =>
                  deps.logSink.log(
                    'extensions',
                    'info',
                    'host.net.fetch',
                    event as unknown as Record<string, unknown>,
                  ),
              }))
            : undefined;
          files =
            deps.fileRoots && e.manifest.caps.includes('files')
              ? createScopedFiles({
                  pluginId: e.manifest.id,
                  owner: serviceOwner,
                  roots: deps.fileRoots,
                  signal: context?.signal,
                  log: (message) =>
                    deps.logSink.log('extensions', 'info', message),
                })
              : undefined;
          return buildSurfaces({
            extensionId: e.manifest.id,
            dataDir: ensureDataDir(e, deps),
            appDb: deps.db,
            owner,
            network,
            files,
            // Accounts name their source's documentTypes (calendar
            // accounts are found by type, never by source id).
            query: withAccountTypes(
              deps.reads
                ? {
                    ...deps.reads,
                    documentPage: deps.store.read.documentPage,
                    seedPage: deps.store.read.seedPage,
                  }
                : deps.store.read,
              deps.sources,
            ),
            inference: {
              ...deps.inference,
              lane: async () => deps.laneState(),
            },
            attention: deps.attention,
            lookouts: deps.lookouts
              ? { run: (op, payload) => runLookoutsOp(e, op, payload) }
              : undefined,
            sync: deps.sync,
            prefs: deps.prefs,
            secrets: deps.secrets,
            callUi: async (name, payload) => {
              const r = await api.callUi(e.manifest.id, name, payload);
              if (r.ok) return r.value;
              throw Object.assign(new Error(r.message), { code: r.code });
            },
            notify: deps.notify,
            bus,
            deliverEvent,
            deliverFileChange,
            uiRegistry,
            // The host's OWN record of how this extension was loaded — see
            // manifest.ts's ManifestTier: 'bundled' is the app-shipped tier
            // (may declare privileged caps); everything else ('marketplace'
            // | 'dev') is 'external'. Never derived from anything the
            // extension itself sends.
            tier: e.origin === 'bundled' ? 'bundled' : 'external',
            signal: context?.signal,
          });
        } catch (error) {
          await files?.dispose?.();
          network?.dispose();
          if (opened && deps.db?.plugin)
            await deps.db
              .plugin({ op: 'release', owner })
              .catch(() => undefined);
          throw error;
        }
      },
      logSink: deps.logSink,
      onStatus: (status, error) => setStatus(e, status, error),
      registerContributions: (c, makeSource) =>
        registerContributions(e, c, makeSource),
      // In-process: kill() is simulateExit() and reclaims NOTHING, so a short
      // backstop cannot free a resource — it can only cut the wait short and
      // let a successor activation start while this teardown is still
      // running. That race is real: the successor is a fresh module instance
      // which re-registers the extension's ipcMain channels, and
      // ipcMain.handle throws on a duplicate. So give first-party in-process
      // teardown room to finish. A forked child keeps the 2 s default, where
      // the backstop genuinely reclaims a process.
      ...(dormancy ? { dormancy } : {}),
      onDormant: (dormant) => {
        if (e.host !== host) return; // a replaced host's late signal
        e.dormant = dormant;
        changed();
      },
      ...(inProcess ? { killAfterMs: IN_PROCESS_KILL_AFTER_MS } : {}),
      // Explicit product configuration still wins for either tier.
      ...deps.hostTimeouts,
    });
    e.host = host;
    e.activationStartedAt = Date.now();
    const activation = new AbortController();
    e.activation = activation;
    // #140: quit / interactive Reset all during consent or preparation must
    // never be followed by a spawn. Aborting this activation's controller
    // cancels `prepare`, and the pre-spawn check below (no await between it
    // and host.start()) stops the reserved host instead of starting it.
    const onBootAbort = () => activation.abort();
    if (bootSignal?.aborted) activation.abort();
    else bootSignal?.addEventListener('abort', onBootAbort, { once: true });
    try {
      try {
        if (e.origin !== 'bundled' && !(await consentCovers(e.manifest))) {
          // Never started — createExtensionHost() itself has no side effects
          // (no process, no transport) until .start() is called, so releasing
          // the reservation here orphans nothing.
          e.host = null;
          await syncDeclaredRoots(e, []);
          setStatus(e, 'needs-consent');
          e.activation = undefined;
          return;
        }
        await syncDeclaredRoots(e, e.manifest.fileRoots);
        const descriptor = descriptorForEntry(e);
        if (descriptor) {
          if (!deps.db?.plugin || !deps.db.registerPluginSource)
            throw new Error('shared plugin database service is not wired');
          const legacyPath = path.join(computeDataDir(e, deps), 'private.db');
          await deps.db.registerPluginSource(
            e.manifest.id,
            legacyPath,
            descriptor,
          );
          await deps.db.plugin(
            { op: 'prepare', pluginId: e.manifest.id, descriptor },
            { signal: activation.signal },
          );
        }
        if (activation.signal.aborted || e.host !== host || !e.enabled) {
          await host.stop();
          e.host = null;
          e.activation = undefined;
          return;
        }
      } catch (err) {
        // Activation setup threw (for example descriptor registration or
        // preparation rejected) rather than completing. Without this catch, the
        // exception would propagate out of activate() with `e.host` left
        // pointing at a reserved-but-never-started host forever — every
        // future activate() call would then see `e.host` truthy and no-op on
        // the idempotency guard, permanently wedging the entry. Reset the
        // reservation (nothing was started, so nothing to tear down) and
        // park the entry in 'errored' — recoverable by a later activate().
        e.host = null;
        e.activation = undefined;
        setStatus(
          e,
          'errored',
          err instanceof Error ? err.message : String(err),
        );
        return;
      }
      // #140 A2: an abort while a utility host's handshake is in flight
      // stops the host right here — it kills the child, rejects start() and
      // blocks any late 'activated' from registering contributions. Awaited
      // below inside this exclusive op, so a queued deactivate still runs
      // after the teardown has finished. Never for the in-process tier: its
      // kill() only simulates an exit and reclaims nothing, so cutting the
      // activation short would skip the extension's own deactivate() and
      // leave its main-process resources behind. It finishes activating and
      // the queued deactivate tears it down gracefully.
      let abortStop: Promise<void> | null = null;
      const stopOnAbort = () => {
        abortStop ??= host.stop();
      };
      if (!inProcess)
        activation.signal.addEventListener('abort', stopOnAbort, {
          once: true,
        });
      try {
        await host.start().catch(() => {
          // status already 'errored' via onStatus; reset host reservation
          // so a retry via setEnabled(true) can attempt activation again
          // instead of silently no-opping on the idempotency guard.
          e.host = null;
        });
      } finally {
        activation.signal.removeEventListener('abort', stopOnAbort);
      }
      if (abortStop) {
        await abortStop;
        if (e.host === host) e.host = null;
      }
      // Every name the manifest's `sync` block lists must be a handler this
      // extension registered, or a write would silently run on the wrong side.
      if (e.host === host && e.manifest.sync) {
        const missing = [
          ...(e.manifest.sync.forward ?? []),
          ...(e.manifest.sync.deliver ?? []),
        ].filter((n) => !uiRegistry.resolve(e.manifest.id, n));
        if (missing.length) {
          await host.stop();
          e.host = null;
          setStatus(
            e,
            'errored',
            `manifest sync names with no ui.handle handler: ${missing.join(', ')}`,
          );
        }
      }
      e.activation = undefined;
    } finally {
      bootSignal?.removeEventListener('abort', onBootAbort);
    }
  }

  async function deactivate(e: Entry): Promise<void> {
    e.activation?.abort();
    e.activation = undefined;
    await e.host?.stop();
    e.host = null;
    // Declared roots live exactly as long as an activation (disable,
    // uninstall, replace, stop); activate() re-derives them.
    await syncDeclaredRoots(e, []);
    // Job-stopping is tied to deactivation (spec §3.8), not to the host
    // process merely exiting — see the note on registerContributions above.
    await unregisterCadence(e);
  }

  async function resetPluginStorage(e: Entry, rearm: boolean): Promise<void> {
    if (!e.manifest.caps.includes('db') || !deps.db?.plugin) return;
    try {
      await deps.db.plugin({ op: 'reset', pluginId: e.manifest.id });
      if (rearm) await deps.db.plugin({ op: 'rearm', pluginId: e.manifest.id });
    } catch (error) {
      if ((error as { code?: string }).code !== 'PLUGIN_DB_NOT_REGISTERED')
        throw error;
    }
  }

  let loaded = false;
  /** Discovery for load()/start(): once per start, never activates. */
  function loadEntries(): void {
    if (loaded) return;
    registerLifecycleListeners();
    fs.mkdirSync(deps.extDir, { recursive: true });
    const state = readEnabledState(deps.extDir);
    const records = readInstalled(deps.extDir);
    for (const found of discoverExtensions(deps.extDir)) {
      if (!found.manifest || !found.entryAbsPath) {
        deps.logSink.log(
          'extensions',
          'error',
          `invalid extension in ${found.dirName}: ${found.error}`,
        );
        continue;
      }
      const record = records.find((r) => r.id === found.manifest!.id);
      const enabled = state[found.manifest.id]?.enabled ?? true;
      entries.set(found.manifest.id, {
        manifest: found.manifest,
        dir: found.dir,
        entryAbsPath: found.entryAbsPath,
        record,
        origin: clampRecordOrigin(record),
        enabled,
        // #140: the window opens before most activations — an enabled entry
        // reads as "starting" from discovery on (ContributedUnavailable).
        status: enabled ? 'activating' : 'disabled',
        error: undefined,
        host: null,
        sourceIds: [],
        iconDataUrl: loadIconDataUrl(found.dir, found.manifest),
      });
    }
    if (deps.bundledDir) {
      for (const found of discoverExtensions(deps.bundledDir, {
        tier: 'bundled',
      })) {
        if (!found.manifest || !found.entryAbsPath) {
          deps.logSink.log(
            'extensions',
            'error',
            `invalid bundled extension in ${found.dirName}: ${found.error}`,
          );
          continue;
        }
        if (entries.has(found.manifest.id)) {
          deps.logSink.log(
            'extensions',
            'warn',
            `bundled extension ${found.manifest.id} shadows an installed copy — bundled wins — the installed copy remains on disk and is ignored`,
          );
        }
        const enabled = state[found.manifest.id]?.enabled ?? true;
        entries.set(found.manifest.id, {
          manifest: found.manifest,
          dir: found.dir,
          entryAbsPath: found.entryAbsPath,
          record: undefined,
          origin: 'bundled',
          enabled,
          // #140: an enabled entry reads as "starting" from discovery on.
          status: enabled ? 'activating' : 'disabled',
          error: undefined,
          host: null,
          sourceIds: [],
          iconDataUrl: loadIconDataUrl(found.dir, found.manifest),
        });
      }
    }
    // Only once discovery got through: after a throw, start() discovers
    // again rather than activating whatever was found before it.
    loaded = true;
    changed();
  }

  async function rearmPlugin(e: Entry): Promise<void> {
    if (!e.manifest.caps.includes('db') || !deps.db?.plugin) return;
    try {
      await deps.db.plugin({ op: 'rearm', pluginId: e.manifest.id });
    } catch (error) {
      if ((error as { code?: string }).code !== 'PLUGIN_DB_NOT_REGISTERED')
        throw error;
    }
  }

  function retainLegacySource(
    e: Entry,
  ): { legacy: string; retained: string; suffixes: string[] } | undefined {
    const legacy = path.join(computeDataDir(e, deps), 'private.db');
    if (!fs.existsSync(legacy)) return undefined;
    const retained = path.join(deps.extDir, '.retained-legacy', e.manifest.id);
    fs.mkdirSync(retained, { recursive: true });
    const suffixes = ['', '-wal', '-shm'].filter((suffix) =>
      fs.existsSync(`${legacy}${suffix}`),
    );
    const moved: string[] = [];
    try {
      for (const suffix of suffixes) {
        fs.renameSync(
          `${legacy}${suffix}`,
          path.join(retained, `private.db${suffix}`),
        );
        moved.push(suffix);
      }
    } catch (error) {
      for (const suffix of moved.reverse())
        if (fs.existsSync(path.join(retained, `private.db${suffix}`)))
          fs.renameSync(
            path.join(retained, `private.db${suffix}`),
            `${legacy}${suffix}`,
          );
      throw error;
    }
    return { legacy, retained, suffixes };
  }

  async function loadEntry(dir: string): Promise<Entry | null> {
    const found = discoverExtensions(path.dirname(dir)).find(
      (d) => d.dir === dir,
    );
    if (!found) return null;
    const state = readEnabledState(deps.extDir);
    const records = readInstalled(deps.extDir);
    if (!found.manifest || !found.entryAbsPath) {
      // Invalid on disk — dropped; boot discovery logs the reason.
      return null;
    }
    const record = records.find((r) => r.id === found.manifest!.id);
    const e: Entry = {
      manifest: found.manifest,
      dir: found.dir,
      entryAbsPath: found.entryAbsPath,
      record,
      origin: clampRecordOrigin(record),
      enabled: state[found.manifest.id]?.enabled ?? true,
      status: 'disabled',
      error: undefined,
      host: null,
      sourceIds: [],
      iconDataUrl: loadIconDataUrl(found.dir, found.manifest),
    };
    entries.set(found.manifest.id, e);
    return e;
  }

  const inProcessEntry = (e: Entry): boolean =>
    e.manifest.caps.includes('unsafe.mainProcess');

  /** start()'s per-id body for the entries `pick` selects. Discovery first
   *  (a no-op once loaded); `running` from here on gates the worker-respawn
   *  re-activation. Parallel across extensions, serialized per id. */
  function startEntries(
    pick: (e: Entry) => boolean,
    bootSignal?: AbortSignal,
  ): Promise<void> {
    loadEntries();
    running = true;
    const ids = [...entries.values()].filter(pick).map((e) => e.manifest.id);
    return Promise.all(
      ids.map((id) =>
        runExclusive(id, async () => {
          const e = entries.get(id);
          if (!e || !e.enabled) return;
          // #140: a queued activation whose turn comes after quit / Reset all.
          if (bootSignal?.aborted) return;
          // Already failed in this process — a reset at boot that could
          // not reset its data. Its marker is for the next start, which
          // rearms it; consuming it here would activate nothing and
          // lose the marker.
          if (e.status === 'errored') return;
          if (fs.existsSync(recoveryMarkerPath(deps.extDir, id))) {
            try {
              await rearmPlugin(e);
              clearRecoveryMarker(deps.extDir, id);
            } catch (error) {
              const recoveryError = recoveryRequiredError(id, error);
              setStatus(e, 'errored', recoveryError.message);
              return;
            }
          }
          await activate(e, bootSignal);
        }),
      ),
    ).then(() => undefined);
  }

  const api = {
    emitPlatformEvent(name: string, payload: unknown) {
      bus.emit('platform', name, payload);
    },
    async load() {
      loadEntries();
    },

    async start() {
      // Activated in PARALLEL across extensions — a hung extension's
      // handshake timeout no longer stacks in front of every other
      // extension's boot activation (and, in turn, in front of
      // createWindow()). Per-id runExclusive still isolates same-id ops: a
      // concurrent setEnabled/installCommit/uninstall for the same id
      // (racing this boot loop) can never interleave with this activation
      // — and each is re-fetched by id (not a closed-over `e`) inside the
      // callback so it always acts on whichever Entry is current by the
      // time its turn in that id's queue arrives.
      await startEntries(() => true);
    },

    async startInProcess(opts = {}) {
      const boundMs = opts.boundMs ?? IN_PROCESS_READY_MS;
      const t0 = Date.now();
      loadEntries();
      const ids = [...entries.values()]
        .filter((e) => e.enabled && inProcessEntry(e))
        .map((e) => e.manifest.id);
      startEntries(inProcessEntry).catch((error) =>
        deps.logSink.log(
          'extensions',
          'error',
          `in-process extensions failed to start: ${String(error)}`,
        ),
      );
      const activatedMs: Record<string, number> = {};
      await Promise.all(
        ids.map(async (id) => {
          const left = Math.max(0, boundMs - (Date.now() - t0));
          if (
            (await whenSettled(id, left)) &&
            entries.get(id)?.status === 'activated'
          )
            activatedMs[id] = Date.now() - t0;
        }),
      );
      const pending = ids.filter(
        (id) => entries.get(id)?.status === 'activating',
      );
      if (pending.length > 0)
        deps.logSink.log(
          'extensions',
          'warn',
          `in-process extensions still activating after ${boundMs} ms: ${pending.join(', ')} — opening the window anyway`,
        );
      return { activatedMs, pending };
    },

    async startUtility(signal) {
      await startEntries((e) => !inProcessEntry(e), signal);
    },

    async stop() {
      running = false;
      loaded = false;
      commitGate.stop();
      offParked?.();
      offResume?.();
      offWorker?.();
      offWorker = undefined;
      installer.discardAll();
      for (const id of entries.keys()) {
        // eslint-disable-next-line no-await-in-loop
        await runExclusive(id, async () => {
          const e = entries.get(id);
          if (e) await deactivate(e);
        });
      }
    },

    async resetAll(opts) {
      const candidates = [...entries.values()].filter((e) => e.enabled);
      // Under runExclusive, like the restore loop in the finally block below:
      // a bare deactivate(e) here could interleave with a concurrent
      // setEnabled/activate for the same id and tear down its fresh host.
      for (const e of candidates)
        await runExclusive(e.manifest.id, async () => {
          const current = entries.get(e.manifest.id);
          if (current) await deactivate(current);
        });
      const failed: ResetAllFailure[] = [];
      const failedIds = new Set<string>();
      try {
        // Stop at the first failed plugin namespace. Later namespaces are
        // intentionally untouched; the finally block below still restores
        // every enabled host that was deactivated at the start.
        for (const e of entries.values()) {
          if (!e.manifest.caps.includes('db')) continue;
          try {
            await resetPluginStorage(e, true);
            clearRecoveryMarker(deps.extDir, e.manifest.id);
          } catch (error) {
            const recoveryError = recoveryRequiredError(e.manifest.id, error);
            writeRecoveryMarker(deps.extDir, e.manifest.id, recoveryError);
            setStatus(e, 'errored', recoveryError.message);
            failed.push({
              pluginId: e.manifest.id,
              code: recoveryError.code,
              error: recoveryError.message,
            });
            failedIds.add(e.manifest.id);
            break;
          }
        }
        if (failed.length === 0) {
          await opts?.beforeCoreWipe?.();
          await deps.store.maintenance.resetAll();
        }
      } finally {
        // A storage failure is reported for that plugin and its durable marker
        // remains; all other previously-enabled extensions must not be left
        // silently deactivated. The failed plugin is deliberately not started
        // again because its namespace still requires recovery.
        await Promise.all(
          candidates.map((e) =>
            runExclusive(e.manifest.id, async () => {
              const current = entries.get(e.manifest.id);
              if (!current?.enabled || failedIds.has(current.manifest.id))
                return;
              await activate(current);
              if (!current.host) {
                const recoveryError = recoveryRequiredError(
                  current.manifest.id,
                  current.error ?? 'extension did not reactivate',
                );
                writeRecoveryMarker(
                  deps.extDir,
                  current.manifest.id,
                  recoveryError,
                );
                setStatus(current, 'errored', recoveryError.message);
                failed.push({
                  pluginId: current.manifest.id,
                  code: recoveryError.code,
                  error: recoveryError.message,
                });
              }
            }),
          ),
        );
      }
      changed();
      return { ok: failed.length === 0, failed };
    },

    snapshot,

    async installPreview(ref) {
      try {
        const p = await installer.preview(ref);
        return {
          ok: true,
          token: p.token,
          ref: p.ref,
          id: p.manifest.id,
          name: p.manifest.name,
          version: p.manifest.version,
          caps: p.manifest.caps as Cap[],
          oauthSources: oauthSourceBindings(p.manifest),
          fileRoots: p.manifest.fileRoots,
          ui: uiContributions(p.manifest),
          sourceIds: sourceContributions(p.manifest).map((s) => s.id),
          sizeBytes: p.sizeBytes,
          integrity: p.integrity,
          iconDataUrl: loadIconDataUrl(p.stagingDir, p.manifest),
        };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    },

    async installCommit(token) {
      try {
        // The extension id is knowable pre-commit — it's on the
        // PendingInstall — via installer.peek(). Locking on it BEFORE
        // installer.commit() touches disk means the running host's `data/`
        // dir gets closed (deactivate) before commit renames/rmSyncs that
        // same dir (EPERM/EBUSY risk on Windows otherwise), and the whole
        // [deactivate existing → commit → consent/state → activate new
        // Entry] sequence runs as one atomic op keyed on the extension id —
        // it can never interleave with a concurrent setEnabled/uninstall
        // for the same id. activate()/deactivate() stay unlocked internally
        // (no nested runExclusive call for the same id).
        const id = installer.peek(token);
        return await runExclusive(id, async () => {
          // Re-peek inside the lock: a concurrent commit of the SAME token
          // queued behind us would otherwise deactivate the entry we just
          // activated, only to have installer.commit() throw unknown-token.
          installer.peek(token);
          const existing = entries.get(id);
          if (existing?.origin === 'bundled')
            return { ok: false, error: bundledRefusal(id) };
          // The guards run BEFORE the running extension is stopped, so a
          // refused install leaves it running (spec §3).
          try {
            installer.check(token);
          } catch (e) {
            installer.discard(token);
            return {
              ok: false,
              error: e instanceof Error ? e.message : String(e),
            };
          }
          if (existing) await deactivate(existing);
          const { manifest, dir } = await installer.commit(token);
          const consent: ConsentRecord = {
            extensionId: manifest.id as ExtensionId,
            caps: manifest.caps as Cap[],
            manifestVersion: manifest.version,
            grantedAt: new Date().toISOString(),
            fileRoots: consentedFileRoots(manifest.fileRoots),
            pages: uiContributions(manifest).length > 0,
          };
          await deps.store.consents.record(consent);
          const state = readEnabledState(deps.extDir);
          state[manifest.id] = { enabled: true };
          writeEnabledState(deps.extDir, state);
          const e = await loadEntry(dir);
          if (!e) throw new Error('committed extension failed re-discovery');
          changed();
          try {
            await rearmPlugin(e);
            await activate(e);
            clearRecoveryMarker(deps.extDir, e.manifest.id);
          } catch (error) {
            const recoveryError = recoveryRequiredError(e.manifest.id, error);
            writeRecoveryMarker(deps.extDir, e.manifest.id, recoveryError);
            throw recoveryError;
          }
          // activate() never throws on a failed activation — it records
          // the failure on the entry via setStatus() instead (directly, or
          // through onStatus when host.start() fails). Without this check
          // the commit above already succeeded (files on disk, consent
          // recorded), so the caller would be told the install worked while
          // the extension never came up.
          if (e.status === 'errored')
            return {
              ok: false,
              error: `installed, but activation failed: ${e.error ?? 'unknown error'}`,
            };
          return { ok: true, id: manifest.id };
        });
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    },

    async uninstall(id) {
      return runExclusive(id, async () => {
        const e = entries.get(id);
        if (!e) return { ok: false, error: `no such extension: ${id}` };
        if (e.origin === 'bundled')
          return {
            ok: false,
            error:
              'bundled extensions are part of the app and cannot be uninstalled',
          };
        const sourceIds = sourceContributions(e.manifest).map((s) => s.id);
        const accounts = await deps.store.read.accounts();
        if (accounts.some((a) => sourceIds.includes(a.source))) {
          return {
            ok: false,
            error: "Remove this connector's sources before uninstalling it.",
          };
        }
        const wasEnabled = e.enabled;
        const restorePriorState = async () => {
          e.enabled = wasEnabled;
          if (wasEnabled) await activate(e);
        };
        const restoreAfterFailure = async (
          cause: unknown,
        ): Promise<unknown> => {
          let reported = cause;
          try {
            await rearmPlugin(e);
            clearRecoveryMarker(deps.extDir, e.manifest.id);
          } catch (error) {
            reported = recoveryRequiredError(e.manifest.id, error);
            writeRecoveryMarker(deps.extDir, e.manifest.id, reported);
          }
          try {
            await restorePriorState();
          } catch (error) {
            if (
              (reported as { code?: string }).code !==
              'PLUGIN_RECOVERY_REQUIRED'
            )
              reported = error;
            writeRecoveryMarker(deps.extDir, e.manifest.id, reported);
          }
          return reported;
        };
        // Validation is complete. Only now may an in-flight activation be
        // cancelled; rejected uninstalls must leave the previous host and
        // registrations untouched.
        e.activation?.abort();
        await deactivate(e);
        try {
          await resetPluginStorage(e, false);
        } catch (error) {
          // Restore the prior enabled/active state before reporting the
          // rejection. resetPluginStorage has already written a tombstone, so
          // clear that tombstone before activation tries to reopen the plugin.
          const reported = await restoreAfterFailure(error);
          return {
            ok: false,
            error:
              reported instanceof Error ? reported.message : String(reported),
          };
        }
        // The validation above is intentionally complete before changing the
        // in-memory state. A rejected uninstall must leave the entry enabled
        // and its active host represented accurately in snapshots.
        let retained:
          | { legacy: string; retained: string; suffixes: string[] }
          | undefined;
        try {
          e.enabled = false;
          retained = retainLegacySource(e);
          writeInstalled(
            deps.extDir,
            readInstalled(deps.extDir).filter((r) => r.id !== id),
          );
          const state = readEnabledState(deps.extDir);
          delete state[id];
          writeEnabledState(deps.extDir, state);
          // Keep e.dir available until every recoverable state write above
          // succeeds; restoreAfterFailure can then reactivate the old entry
          // without recreating a deleted extension directory.
          fs.rmSync(e.dir, { recursive: true, force: true });
        } catch (error) {
          if (retained) {
            for (const suffix of retained.suffixes)
              if (
                fs.existsSync(
                  path.join(retained.retained, `private.db${suffix}`),
                )
              )
                fs.renameSync(
                  path.join(retained.retained, `private.db${suffix}`),
                  `${retained.legacy}${suffix}`,
                );
          }
          const reported = await restoreAfterFailure(error);
          return {
            ok: false,
            error:
              reported instanceof Error ? reported.message : String(reported),
          };
        }
        entries.delete(id);
        changed();
        return { ok: true };
      });
    },

    async setEnabled(id, enabled) {
      // Wrapped so a disable racing an in-flight enable (or vice versa) for
      // the same extension can never interleave: the later call always
      // runs after the earlier one's activate()/deactivate() has fully
      // settled, acting on the entry's genuinely-current state instead of
      // clobbering a host reference the other call is still setting up.
      if (!enabled) entries.get(id)?.activation?.abort();
      return runExclusive(id, async () => {
        const e = entries.get(id);
        if (!e) return { ok: false, error: `no such extension: ${id}` };
        e.enabled = enabled;
        const state = readEnabledState(deps.extDir);
        state[id] = { enabled };
        writeEnabledState(deps.extDir, state);
        if (enabled) await activate(e);
        else {
          await deactivate(e);
          setStatus(e, 'disabled');
        }
        changed();
        return { ok: true };
      });
    },

    async uiSource(extensionId, contributionId) {
      const e = entries.get(extensionId);
      if (!e) throw new Error(`no such extension: ${extensionId}`);
      if (!e.enabled) throw new Error(`extension ${extensionId} is disabled`);
      if (!uiContributions(e.manifest).some((c) => c.id === contributionId))
        throw new Error(
          `extension ${extensionId} does not declare page ${contributionId}`,
        );
      const rel = `dist/ui/${contributionId}.js`;
      const file = containedRealPath(
        e.dir,
        pageEntryPath(e.dir, contributionId),
        rel,
      );
      const st = await fs.promises.stat(file);
      if (!st.isFile() || st.size > MAX_PAGE_BYTES)
        throw new Error(`page bundle unavailable: ${rel}`);
      return { source: await fs.promises.readFile(file, 'utf8') };
    },

    async grantConsent(id) {
      return runExclusive(id, async () => {
        const e = entries.get(id);
        if (!e) return { ok: false, error: `no such extension: ${id}` };
        const consent: ConsentRecord = {
          extensionId: e.manifest.id as ExtensionId,
          caps: e.manifest.caps as Cap[],
          manifestVersion: e.manifest.version,
          grantedAt: new Date().toISOString(),
          fileRoots: consentedFileRoots(e.manifest.fileRoots),
          pages: uiContributions(e.manifest).length > 0,
        };
        await deps.store.consents.record(consent);
        if (e.enabled) await activate(e);
        changed();
        return { ok: true };
      });
    },

    refreshLane(wake) {
      laneGate.check(wake === true);
    },

    async callUi(extensionId, name, payload, opts?: { timeoutMs?: number }) {
      const e = entries.get(extensionId);
      if (!e || !e.host)
        return {
          ok: false,
          code: 'EXT_UNKNOWN_DESTINATION',
          message: `extension '${extensionId}' is not running`,
        };
      const reg = uiRegistry.resolve(extensionId, name);
      if (!reg)
        return {
          ok: false,
          code: 'EXT_UNKNOWN_DESTINATION',
          message: `extension '${extensionId}' has no ui handler '${name}'`,
        };
      // Defense in depth: host-surfaces.ts already denies registration for
      // an external-tier extension, so this should be unreachable through
      // the front door — but `callUi` is the actual dispatch boundary, and
      // a second, independent check here means a registration-time gate
      // that somehow slipped (a future refactor, a test double) still
      // can't reach a denied capability at call time.
      if (reg.tier === 'external')
        return {
          ok: false,
          code: 'EXT_TIER_DENIED',
          message: `extension '${extensionId}' is external-tier and cannot serve ui.handle calls`,
        };
      // Multi-device sync (step 3): the role is read now, per call. A write the
      // manifest names goes to the leader from a follower; an owner's result
      // waits in the durable queue; everything else runs here.
      const rule = e.manifest.sync;
      if (rule && deps.sync?.readOnly()) {
        if (rule.forward?.includes(name)) {
          const sent = await deps.sync.forward({
            kind: 'ui',
            extensionId,
            name,
            payload,
          });
          if (sent.ok) return { ok: true, value: sent.value };
          return sent.code === 'no-master'
            ? {
                ok: false,
                code: 'EXT_SYNC_NO_MASTER',
                message: NO_MASTER_MESSAGE,
              }
            : { ok: false, code: 'EXT_HANDLER_FAILED', message: sent.message };
        }
        if (rule.deliver?.includes(name)) {
          await deps.sync.enqueue({ kind: 'ui', extensionId, name, payload });
          return { ok: true, value: { queued: true } };
        }
      }
      try {
        // Bounded: a hung handler must still resolve an envelope rather
        // than leave `ext:invoke` (and the renderer awaiting it) hanging
        // forever. `endpoint.call`'s own deadline machinery raises
        // RPC_DEADLINE_EXCEEDED, a real WireErrorCode, which flows through
        // the `wireErrorCode(error)` branch below unchanged.
        const value = await e.host.callUi(name, payload, {
          timeoutMs: opts?.timeoutMs ?? EXT_INVOKE_TIMEOUT_MS,
        });
        return { ok: true, value };
      } catch (error) {
        return {
          ok: false,
          code: wireErrorCode(error) ?? 'EXT_HANDLER_FAILED',
          message: error instanceof Error ? error.message : String(error),
        };
      }
    },
    onUiBroadcast(cb) {
      return uiRegistry.onBroadcast(cb);
    },
  } satisfies Omit<
    ExtensionPlatform,
    | 'installFromRef'
    | 'reconcileExtensions'
    | 'seedExtensionSet'
    | 'failedExtensions'
    | 'hasPendingExtensionRecords'
    | 'offerExtensions'
    | 'unionExtensions'
  >;
  // The members below wrap the ones above, so they are added after.
  const full = api as ExtensionPlatform;

  // ---- the user's extension set (spec 7.9 rules 7-9) ----
  const rawSetEnabled = api.setEnabled.bind(api);
  const rawUninstall = api.uninstall.bind(api);
  const rawInstallCommit = api.installCommit.bind(api);
  const rawInstallFromRef: ExtensionPlatform['installFromRef'] = async (
    ref,
    opts,
  ) => {
    const p = await api.installPreview(ref);
    if (!('token' in p) || !p.token)
      return {
        ok: false,
        error: 'error' in p && p.error ? p.error : 'preview failed',
      };
    // Only the bytes the user approved (spec §5): a release asset replaced
    // since then is refused, never installed with the old consent.
    if (opts?.integrity && p.integrity !== opts.integrity) {
      installer.discard(p.token);
      return {
        ok: false,
        error:
          opts.context === 'reconcile'
            ? RELEASE_CHANGED_RECONCILE
            : RELEASE_CHANGED_FORWARD,
      };
    }
    // installCommit records the manifest's consent itself, so no prompt.
    return rawInstallCommit(p.token);
  };
  const localExtensions = (): LocalExtension[] => {
    const state = readEnabledState(deps.extDir);
    const records = new Map(readInstalled(deps.extDir).map((r) => [r.id, r]));
    return [...entries.values()].map((e) => ({
      id: e.manifest.id,
      origin: e.origin,
      enabled: e.enabled,
      ref:
        e.origin === 'marketplace'
          ? records.get(e.manifest.id)?.ref
          : undefined,
      ...(e.origin === 'marketplace' && records.get(e.manifest.id)?.integrity
        ? { integrity: records.get(e.manifest.id)!.integrity! }
        : {}),
      explicit: e.manifest.id in state,
    }));
  };
  const noStore: ExtensionSetStore = {
    get: () => undefined,
    canWrite: () => false,
    update: async () => {},
  };
  const setSync = createExtensionSync({
    store: deps.extensionSet ?? noStore,
    ops: {
      list: localExtensions,
      setEnabled: rawSetEnabled,
      installFromRef: rawInstallFromRef,
      uninstall: rawUninstall,
    },
    log: (message) => deps.logSink.log('extensions', 'warn', message),
  });
  const recorded = (id: string): PendingRecord => {
    const r = readInstalled(deps.extDir).find((x) => x.id === id);
    return r?.origin === 'marketplace'
      ? {
          kind: 'installed',
          id,
          ref: r.ref,
          ...(r.integrity ? { integrity: r.integrity } : {}),
        }
      : { kind: 'installed', id, ref: undefined };
  };

  // Each action and its recording into the set run on the one queue that
  // reconcile uses; a failed recording rejects (and is retried later).
  full.setEnabled = (id, enabled) => {
    if (enabled && deps.extensionSet?.get()?.[id]?.removed)
      return Promise.resolve({
        ok: false,
        error:
          'This connector was removed on another device. Reinstall it first.',
      });
    return setSync.act(
      () => rawSetEnabled(id, enabled),
      () => ({ kind: 'enabled', id, enabled }),
    );
  };
  full.uninstall = (id) => {
    // Fail closed: an id with no entry is recorded as 'dev', which writes no
    // tombstone, never as a marketplace connector.
    let origin: 'marketplace' | 'dev' | 'bundled' = 'dev';
    return setSync.act(
      () => {
        origin = entries.get(id)?.origin ?? origin;
        return rawUninstall(id);
      },
      () => ({ kind: 'uninstalled', id, origin }),
    );
  };
  full.installCommit = async (token) => {
    let staged:
      | { ref: string; origin: 'marketplace' | 'dev'; integrity: string | null }
      | undefined;
    try {
      staged = installer.peekRef(token);
    } catch {
      staged = undefined; // the raw commit reports the unknown token
    }
    // A follower never installs a marketplace connector on its own: the
    // leader installs the pinned ref and writes the set, and this device
    // follows by reconcile. A local (dev) install is this machine's own.
    if (staged?.origin === 'marketplace' && deps.sync?.readOnly()) {
      installer.discard(token);
      try {
        return (await forwardCore(deps.sync, 'extension:install', {
          ref: staged.ref,
          integrity: staged.integrity,
        })) as {
          ok: boolean;
          id?: string;
          error?: string;
        };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    }
    return setSync.act(
      () => rawInstallCommit(token),
      (r) => (r.id ? recorded(r.id) : undefined),
    );
  };
  full.installFromRef = async (ref, opts) => {
    return setSync.act(
      () => rawInstallFromRef(ref, opts),
      (r) => (r.id ? recorded(r.id) : undefined),
    );
  };
  // Before discovery the platform knows of no extension: a seed would write an
  // empty set and a reconcile would install what is already on disk.
  full.reconcileExtensions = async (set) =>
    !loaded
      ? { installed: [], failed: [] }
      : set
        ? setSync.reconcile(set)
        : setSync.runFromStore();
  full.seedExtensionSet = async () => {
    if (loaded)
      await setSync
        .seed()
        .catch((error) =>
          deps.logSink.log(
            'extensions',
            'warn',
            `could not seed the extension set: ${String(error)}`,
          ),
        );
  };
  full.hasPendingExtensionRecords = () => setSync.hasPending();
  full.offerExtensions = () => setSync.offer();
  full.unionExtensions = async (offered) => {
    // Before discovery the platform knows of no extension: the base would be empty.
    if (!loaded) throw new Error('extensions are not loaded yet');
    return setSync.union(offered);
  };
  full.failedExtensions = () =>
    setSync.failed().map((f) => ({
      ...f,
      name: entries.get(f.id)?.manifest.name ?? f.id,
    }));
  return full;
}

/** The main-side DraftMirror of an extension's sender: every op resolves
 *  the account's credentials (by `ref.accountId` / `intent.accountId`) and
 *  crosses the 'draft' RPC namespace. */
function extensionDraftMirror(
  call: (
    op: DraftMirrorOp,
    accountId: string,
    args: unknown[],
  ) => Promise<unknown>,
): DraftMirror {
  return {
    create: (intent) =>
      call('create', intent.accountId, [intent]) as Promise<DraftRef>,
    update: (ref, patch) =>
      call('update', ref.accountId, [ref, patch]) as Promise<DraftRef>,
    read: (ref) =>
      call('read', ref.accountId, [ref]) as Promise<DraftReadResult>,
    remove: (ref) => call('remove', ref.accountId, [ref]) as Promise<void>,
    send: (ref) => call('send', ref.accountId, [ref]) as Promise<SendResult>,
  };
}
