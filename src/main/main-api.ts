import type { App, MenuItemConstructorOptions } from 'electron';

import type {
  Account,
  AccountId,
  Credentials,
  FolderScopeUpdate,
  Identity,
  InferenceProvider,
  MessageEvidenceReadInput,
  MessageEvidenceReadResult,
} from '@shared/contracts';
import { coveringRoots, isUnder } from '@shared/folder-paths';

import type { AttentionItemWire } from '@shared/attention';
import type { AttentionService } from './attention/service';
import type { SharedFoldersApi } from './core/shared-folders';
import { createBusyRegistry, type BusyRegistry } from './core/busy';
import type { McpServerHandle } from './core/mcp/server';
import type { CoreStore } from './core/store/store';
import type { TrayMenuController } from './tray-menu';
import type {
  CalendarOutService,
  EventDraftView,
} from './calendar-out/service';
import type { OutboundService } from './outbound/service';
import type { OwnerMailApi } from './outbound/owner-mail';
import type { DocumentBytesApi } from './outbound/document-bytes';
import type { FileRootRegistry } from './platform/file-roots';
import {
  folderScopedConfig,
  partitionRemovedRoots,
  readFolderRoots,
  toFolderRoots,
  validateFolderRoots,
} from './sources/local-folder/folder-roots';
import {
  descriptor as localFolderDescriptor,
  MACHINE_IDENTIFIER,
} from './sources/local-folder/local-folder-source';

/**
 * The MainProcessApi contract handed to in-process bundled extensions
 * (`unsafe.mainProcess` cap) as `extras.mainProcess` — see
 * extension-host-entry.ts. Core deliberately types `ExtensionPlatformDeps
 * .mainApi` as `unknown`; this concrete shape is a product-build concern
 * (assembled here, in main.ts, and consumed by product-owned bundled
 * extensions) rather than a core-committed contract.
 */
export interface MainProcessApi {
  seedAccount(
    source: string,
    identifier: string,
    creds: Credentials,
  ): Promise<{ accountId: string }>;

  readonly apiVersion: 1;
  identity: {
    get(): Promise<Identity | null>;
    set(i: Identity): Promise<void>;
  };
  vault: {
    load(accountId: AccountId): Promise<Credentials | null>;
    save(accountId: AccountId, creds: Credentials): Promise<void>;
    delete(accountId: AccountId): Promise<void>;
  };
  localFolders: {
    roots(): Promise<Array<{ accountId: string; roots: string[] }>>;
    ensureRoot(
      path: string,
    ): Promise<{ status: 'covered' | 'added' | 'created'; accountId: string }>;
  };
  /** Shared folders (phone phase 3): the Incoming and Sorted folders that
   *  belong to the account. Core-owned; documents and remote-mcp use it. */
  sharedFolders: SharedFoldersApi;
  mcp: {
    /** The loopback port actually bound (null if the server never bound —
     *  should not happen once `startMcp` has resolved). */
    port: number | null;
    /** Passthrough to McpServerHandle.registerTool, so first registration
     *  wins: a name that is already registered is refused (the returned
     *  disposer is a no-op and a warning is logged), and the caller must
     *  dispose its own registrations. */
    registerTool: McpServerHandle['registerTool'];
    /** Returns a MULTIPLEXING request handler bound to the LIVE shared
     *  ToolRegistry/resources/activity, for serving MCP over a product-owned
     *  transport (e.g. a remote HTTPS server) — owns its own session pool so it
     *  can serve many sessions + reconnects. See
     *  McpServerHandle.createMcpHandler in core/mcp/server.ts. */
    createMcpHandler: McpServerHandle['createMcpHandler'];
    /** Passthrough to McpServerHandle.callTool: one fenced tool call
     *  in-process, for a bundled agent that runs kia's tools itself. */
    callTool: McpServerHandle['callTool'];
  };
  paths: { userData: string; dataDir: string };
  /** Trusted root-grant channel for bundled extensions. Callers must supply
   *  their immutable plugin id; ordinary connector RPC never receives this
   *  object. The main process binds this API to the bundled caller before it
   *  is delivered. */
  files: {
    grantRoot(
      owner: string,
      rootPath: string,
      options: {
        name: string;
        writable: boolean;
        id?: string;
        identity?: { dev: string; ino: string };
      },
    ): Promise<import('@shared/plugin-files').FileRoot>;
    revokeRoot(owner: string, id: string): Promise<void>;
    roots(owner: string): Promise<import('@shared/plugin-files').FileRoot[]>;
  };
  app: { version: string; name: string };
  ui: {
    /** Splices items into the app tray's context menu — before the quit item
     *  by default, or before the whole base template with
     *  `{ position: 'top' }` (status-style rows). Returns a disposer that
     *  removes them and rebuilds. */
    addTrayMenuItems(
      items: MenuItemConstructorOptions[],
      opts?: { position?: 'top' | 'bottom' },
    ): () => void;
    /** Opens (or focuses) the main app window — the same behavior as the
     *  tray's "Open KIAgent". For extension escape hatches that need the
     *  user in the app (e.g. a stuck remote connection). */
    openWindow(): void;
  };
  /** Outbound confirm-over-tunnel seam (spec phase 4). */
  outbound: {
    /** Push the public device base URL (https://<device-subdomain>) when the
     *  remote HTTPS server comes up; null when it goes down. */
    setRemoteBaseUrl(url: string | null): void;
    /** Serve an /outbox/* request that arrived over the tunnel. Only
     *  confirm/cancel are handled; false = not ours, caller 404s. */
    handleRequest(
      req: import('http').IncomingMessage,
      res: import('http').ServerResponse,
    ): Promise<boolean>;
    draftMessage(a: {
      accountId: string;
      to: string[];
      subject: string;
      body: string;
    }): Promise<{ draft_id: string }>;
    /** A review link for an event draft's CURRENT revision (Email Kia
     *  appends it to the reply). Remote origin when the tunnel is up, else
     *  loopback; null when the draft is no longer a draft. Default TTL 24 h. */
    eventConfirmUrl(
      draftId: string,
      opts?: { ttlMs?: number },
    ): Promise<string | null>;
    /** Event drafts a transport created, revised or re-proposed since an
     *  instant — what an agent turn touched. */
    eventDraftsTouched(a: {
      since: string;
      via: 'mcp-agent';
    }): Promise<EventDraftView[]>;
  };
  messageEvidence?: {
    read(input: MessageEvidenceReadInput): Promise<MessageEvidenceReadResult>;
  };
  /** Owner-only mail: list mail addressed to a plus-variant of an account's
   *  own address, and send to the owner (recipient pinned by core). */
  ownerMail?: OwnerMailApi;
  /** Original bytes of an indexed document (50 MB cap), for staging a
   *  document the owner refers to into the assistant's files workspace. */
  documents?: DocumentBytesApi;
  /** Generation token for fencing work across model changes, plus the
   *  seam a trusted extension uses to add a provider and route its own
   *  tasks to it. */
  inference?: {
    generation(): number;
    registerProvider(p: InferenceProvider): () => void;
    setRoute(task: string, providerId: string | null): void;
  };
  /** Do-not-disturb state shared by every extension: an owner says it is
   *  busy and why (recording, presenting), anyone can read it. */
  busy: BusyRegistry;
  /** Open attention items, read-only: the same items, in the same order, as
   *  the `attention:list` channel. */
  attention: {
    list(): Promise<AttentionItemWire[]>;
  };
}

/** Email Kia's event links live a day (calendar spec §10). */
const EVENT_LINK_TTL_MS = 24 * 60 * 60_000;

export interface BuildMainApiDeps {
  patchAppState?(partial: { identity: Identity | null }): void;

  store: CoreStore;
  mcp: McpServerHandle;
  /** Only the electron `App` members actually used — keeps this testable
   *  without an Electron runtime. */
  app: Pick<App, 'getPath' | 'getVersion' | 'getName'>;
  dataDir: string;
  fileRoots?: FileRootRegistry;
  /** The bundled plugin this trusted API instance is entitled to act for. */
  callerPluginId?: string;
  persistFileRoots?(): Promise<void>;
  tray: TrayMenuController;
  /** Window opener shared with the tray's "Open KIAgent" action —
   *  show/focus if a window exists, create it otherwise. */
  ui: { openWindow: () => void };
  outbound: {
    service: OutboundService;
    calendar?: CalendarOutService;
    routes: {
      handleRemote(
        req: import('http').IncomingMessage,
        res: import('http').ServerResponse,
      ): Promise<boolean>;
    };
  };
  readMessageEvidence?: (
    input: MessageEvidenceReadInput,
  ) => Promise<MessageEvidenceReadResult>;
  ownerMail?: OwnerMailApi;
  documents?: DocumentBytesApi;
  inference?: {
    generation(): number;
    register(p: InferenceProvider): () => void;
    setRoute(task: string, providerId: string | null): void;
  };
  /** One registry for the app run, shared across every extension's API. A
   *  private one is made when absent (tests, single-extension hosts). */
  busy?: BusyRegistry;
  /** The attention service; absent in hosts that have none (nothing is open). */
  attention?: Pick<AttentionService, 'list'>;
  /** The shared-folders service; absent in hosts that have none. */
  sharedFolders?: SharedFoldersApi;
  /** Starts the loop for an account created by localFolders.ensureRoot. */
  runAccount?(account: Account): void;
  /** Narrow bridge to the engine's folder-scope transaction. */
  applyFolderScope?(
    accountId: AccountId,
    update: FolderScopeUpdate,
    configAtOpen: string,
  ): Promise<void>;
}

/** What `sharedFolders` is in a host without the service: nothing is shared. */
const unavailableSharedFolders = (): SharedFoldersApi => {
  const no = (): never => {
    throw new Error('shared folders are unavailable in this host');
  };
  return {
    setRoots: no,
    roots: () => ({ incoming: null, sorted: null }),
    enabled: () => false,
    setTransport: no,
    kick: () => {},
    resolve: async () => null,
    pathOf: async () => null,
    parked: async () => false,
    onChange: () => () => {},
    usable: () => false,
    rootStatus: () => 'unset',
    reattach: no,
    reportUnparsed: async () => {},
    listForSorting: async () => [],
    listPresent: async () => [],
    moved: async () => {},
    registerCapture: no,
    noteCapture: async () => false,
    fileOfCapture: async () => null,
    serve: { open: no, stagingFile: no, offer: no, remove: no },
  };
};

export function buildMainApi(deps: BuildMainApiDeps): MainProcessApi {
  const pluginIdPattern = /^[a-z0-9-]+\.[a-z0-9-]+$/;
  const ownerForCaller = (owner: string): string => {
    const normalizedOwner =
      typeof owner === 'string' ? owner.trim() : String(owner);
    if (
      typeof owner !== 'string' ||
      normalizedOwner !== owner ||
      !pluginIdPattern.test(normalizedOwner) ||
      normalizedOwner !== deps.callerPluginId
    )
      throw new Error(
        'trusted file root owner must be the calling bundled plugin id',
      );
    return normalizedOwner;
  };
  const rootMutations = new Map<string, Promise<unknown>>();
  const serializeRootMutation = <T>(
    caller: string,
    work: () => Promise<T>,
  ): Promise<T> => {
    const prior = rootMutations.get(caller) ?? Promise.resolve();
    const next = prior.catch(() => undefined).then(work);
    rootMutations.set(caller, next);
    return next.finally(() => {
      if (rootMutations.get(caller) === next) rootMutations.delete(caller);
    });
  };
  const localFolderAccounts = async (): Promise<Account[]> =>
    (await deps.store.read.accounts()).filter(
      (account) => account.source === 'local-folder',
    );
  return {
    apiVersion: 1,
    async seedAccount(source, identifier, creds) {
      const account = await deps.store.createAccount({
        source,
        identifier,
        config: {},
        status: 'connecting',
      });
      await deps.store.vault.save(account.id, creds);
      deps.runAccount?.(account);
      return { accountId: account.id };
    },
    identity: {
      get: () => deps.store.identity.get(),
      set: async (i) => {
        await deps.store.identity.set(i);
        deps.patchAppState?.({ identity: i });
      },
    },
    vault: {
      load: (accountId) => deps.store.vault.load(accountId),
      save: (accountId, creds) => deps.store.vault.save(accountId, creds),
      delete: (accountId) => deps.store.vault.delete(accountId),
    },
    sharedFolders: deps.sharedFolders ?? unavailableSharedFolders(),
    localFolders: {
      roots: async () => {
        const result: Array<{ accountId: string; roots: string[] }> = [];
        for (const account of await localFolderAccounts()) {
          try {
            result.push({
              accountId: account.id,
              roots: readFolderRoots(account).map((root) => root.id),
            });
          } catch {
            // A malformed local-folder config must not hide other accounts.
          }
        }
        return result;
      },
      ensureRoot: (path) =>
        serializeRootMutation('local-folders', async () => {
          const [newRoot] = await validateFolderRoots([path]);
          const accounts = await localFolderAccounts();
          const withRoots = accounts.map((account) => ({
            account,
            roots: readFolderRoots(account),
          }));
          const covered = withRoots.find(({ roots }) =>
            roots.some((root) => isUnder(newRoot.id, root.id)),
          );
          if (covered)
            return {
              status: 'covered' as const,
              accountId: covered.account.id,
            };

          if (withRoots.length === 0) {
            const account = await deps.store.createAccount({
              source: 'local-folder',
              identifier: MACHINE_IDENTIFIER,
              config: folderScopedConfig({}, [newRoot]),
              status: 'connecting',
              cadence: localFolderDescriptor.cadence,
            });
            if (!deps.runAccount)
              throw new Error('local-folder account startup is unavailable');
            deps.runAccount(account);
            return { status: 'created' as const, accountId: account.id };
          }

          if (!deps.applyFolderScope)
            throw new Error(
              'local-folder scope updates are unavailable in this main-process API',
            );
          const { account, roots } = withRoots[0];
          const mergedRoots = toFolderRoots([
            ...coveringRoots([...roots.map((root) => root.id), newRoot.id]),
          ]);
          // A root the new one absorbs leaves the config, so its rows must be
          // re-attributed to the new root (C-46/D5) — never archived here.
          const removed = partitionRemovedRoots(roots, mergedRoots);
          if (removed.archive.length > 0)
            throw new Error('ensureRoot must never drop a root from scope');
          const update: FolderScopeUpdate = {
            config: folderScopedConfig(account.config ?? {}, mergedRoots),
            cursor: account.cursor,
            archiveScopeRootIds: [],
            reattributeScopeRoots: removed.reattribute,
          };
          await deps.applyFolderScope(
            account.id,
            update,
            JSON.stringify(account.config),
          );
          return { status: 'added' as const, accountId: account.id };
        }),
    },
    busy: deps.busy ?? createBusyRegistry(),
    attention: { list: async () => (await deps.attention?.list()) ?? [] },
    mcp: {
      port: deps.mcp.port,
      registerTool: (tool) => deps.mcp.registerTool(tool),
      createMcpHandler: (opts) => deps.mcp.createMcpHandler(opts),
      callTool: (name, args, opts) => deps.mcp.callTool(name, args, opts),
    },
    paths: {
      userData: deps.app.getPath('userData'),
      dataDir: deps.dataDir,
    },
    files: {
      grantRoot: async (owner, rootPath, options) => {
        if (!deps.fileRoots)
          throw new Error('trusted file-root service is unavailable');
        const caller = ownerForCaller(owner);
        return serializeRootMutation(caller, async () => {
          const prior = options.id
            ? await deps
                .fileRoots!.resolve(caller, options.id)
                .catch(() => undefined)
            : undefined;
          const result = await deps.fileRoots!.grant(caller, rootPath, options);
          try {
            await deps.persistFileRoots?.();
            return result;
          } catch (error) {
            // revoke() closes active watchers and their subscriptions. The
            // compensating grant restores the root record, not those prior
            // subscriptions; scoped-files emits a rescan/close notification
            // so the plugin can re-subscribe after this rollback.
            await deps
              .fileRoots!.revoke(caller, result.id)
              .catch(() => undefined);
            if (prior)
              await deps
                .fileRoots!.grant(caller, prior.path, {
                  id: prior.id,
                  name: prior.name,
                  writable: prior.writable,
                  identity: { dev: prior.dev, ino: prior.ino },
                })
                .catch(() => undefined);
            throw error;
          }
        });
      },
      revokeRoot: async (owner, id) => {
        if (!deps.fileRoots)
          throw new Error('trusted file-root service is unavailable');
        const caller = ownerForCaller(owner);
        return serializeRootMutation(caller, async () => {
          const prior = await deps.fileRoots!.resolve(caller, id);
          await deps.fileRoots!.revoke(caller, id);
          try {
            await deps.persistFileRoots?.();
          } catch (error) {
            // The rollback grant restores the root only. Any watcher closed
            // by revoke() must be recreated by the plugin after its rescan
            // notification; prior subscriptions are not resurrected here.
            await deps
              .fileRoots!.grant(caller, prior.path, {
                id: prior.id,
                name: prior.name,
                writable: prior.writable,
                identity: { dev: prior.dev, ino: prior.ino },
              })
              .catch(() => undefined);
            throw error;
          }
        });
      },
      roots: (owner) =>
        deps.fileRoots?.roots(ownerForCaller(owner)) ??
        Promise.reject(new Error('trusted file-root service is unavailable')),
    },
    app: {
      version: deps.app.getVersion(),
      name: deps.app.getName(),
    },
    ui: {
      addTrayMenuItems: (items, opts) => deps.tray.addItems(items, opts),
      openWindow: () => deps.ui.openWindow(),
    },
    outbound: {
      setRemoteBaseUrl: (url) => deps.outbound.service.setRemoteBaseUrl(url),
      handleRequest: (req, res) => deps.outbound.routes.handleRemote(req, res),
      draftMessage: (a) => deps.outbound.service.draftMessage(a),
      eventConfirmUrl: async (draftId, opts) => {
        const cal = deps.outbound.calendar;
        if (!cal) return null;
        const ttlMs = opts?.ttlMs ?? EVENT_LINK_TTL_MS;
        return (
          (await cal.confirmUrl(draftId, { ttlMs, remote: true })) ??
          (await cal.confirmUrl(draftId, { ttlMs }))
        );
      },
      eventDraftsTouched: async ({ since, via }) =>
        deps.outbound.calendar
          ? deps.outbound.calendar.touchedSince(since, via)
          : [],
    },
    ...(deps.readMessageEvidence
      ? { messageEvidence: { read: deps.readMessageEvidence } }
      : {}),
    ...(deps.ownerMail ? { ownerMail: deps.ownerMail } : {}),
    ...(deps.documents ? { documents: deps.documents } : {}),
    ...(deps.inference
      ? {
          inference: {
            generation: () => deps.inference!.generation(),
            registerProvider: (p: InferenceProvider) =>
              deps.inference!.register(p),
            setRoute: (task: string, id: string | null) =>
              deps.inference!.setRoute(task, id),
          },
        }
      : {}),
  };
}
