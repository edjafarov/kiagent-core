/**
 * Extension host CHILD entry — the module utilityProcess forks (webpack
 * `extensionHost` entry; test forks run it via ts-node with
 * KIA_EXT_HOST_CHILD=1). Loads ONE extension bundle, hands it a remote-host
 * proxy whose every namespaced call crosses to main (where HostRouter — the
 * real gate — enforces caps), and runs its contributed sources/tools on
 * demand. Exports runExtensionHost for in-process tests; a bare import
 * starts nothing.
 */
import { createRequire } from 'module';

import {
  CALENDAR_WRITER_OPS,
  type CalendarWriter,
  DRAFT_MIRROR_OPS,
  type Batch,
  type DraftMirrorOp,
  type EventMeta,
  type ExternalRef,
  type ExtensionModule,
  type FolderNode,
  type FolderPickerSpec,
  type McpTool,
  type SendIntent,
  type Sender,
  type SenderContext,
  type Source,
} from '@shared/contracts';
import type { SourcePollInput, SourcePollResult } from '@shared/lookout-blocks';
import type { FileChange } from '@shared/plugin-files';
import type { PluginNetInit } from '@shared/plugin-net';
import type {
  ChildToMain,
  Contributions,
  ExtensionBootstrap,
  MainToChild,
  WireItem,
} from '@shared/extension-rpc';
import { wireErrorCode } from '@shared/source-errors';

import { isAbortError } from '@main/core/abort';

import {
  createRpcEndpoint,
  type RpcEndpoint,
  type WireChannel,
} from './transport';
import { createHostJobs } from './host-jobs';
import { NS_METHODS } from './host-table';
import { callHost, createPluginDbProxy } from './plugin-db-proxy';

export interface ChildDeps {
  requireModule?(p: string): unknown;
  exit?(code: number): void;
  /** In-process privileged tier only: delivered to activate() as
   *  extras.mainProcess when bootstrap caps include 'unsafe.mainProcess'.
   *  A forked child never receives this — the cap is inert out-of-process. */
  mainApi?: unknown;
}

type UiHandler = (payload: unknown) => unknown;

type UiRegistration = {
  fn: UiHandler;
  acknowledged: boolean;
  registration: Promise<void>;
  removal?: Promise<void>;
};

export { NS_METHODS };

function buildRemoteHost(
  endpoint: RpcEndpoint,
  boot: ExtensionBootstrap,
  eventCbs: Map<string, Set<(p: unknown, meta: EventMeta) => void>>,
  fileWatchCbs: Map<number, (event: FileChange) => void>,
  uiHandlers: Map<string, UiHandler>,
  uiRegistrations: Map<string, UiRegistration>,
  /** Filled with what must stop when the extension is deactivated. */
  stops: Array<() => Promise<void>>,
): Record<string, unknown> {
  const host: Record<string, unknown> = {
    self: { id: boot.extensionId, dataDir: boot.dataDir },
    log: (level: unknown, msg: unknown) => {
      void callHost(endpoint, 'base', 'log', [level, msg]).catch(() => {});
    },
    role: { get: () => callHost(endpoint, 'base', 'role', []) },
  };
  if (boot.caps.includes('db'))
    host.db = createPluginDbProxy(endpoint, boot.extensionId);
  let nextWatchId = 1;
  // One record reserves a name from the first handle call through the final
  // unhandle acknowledgement. This keeps a pending handle from being
  // overtaken by a second registration and gives each disposer a stable
  // identity even when the same callback function is reused.
  const unhandleUi = async (
    key: string,
    expected?: UiRegistration,
  ): Promise<void> => {
    let current = uiRegistrations.get(key);
    if (expected && current !== expected) return;
    if (!current) {
      // Reserve an unknown name too, so a concurrent handle cannot overtake
      // this explicit host removal.
      current = {
        fn: () => undefined,
        acknowledged: false,
        registration: Promise.resolve(),
      };
      uiRegistrations.set(key, current);
    }
    if (current.removal) {
      await current.removal;
      return;
    }

    const removal = (async (): Promise<void> => {
      // Local-first: dispatch stops immediately, while the host call waits
      // for a pending registration to settle below.
      uiHandlers.delete(key);
      await current.registration.catch(() => undefined);
      try {
        await callHost(endpoint, 'ui', 'unhandle', [key]);
        if (uiRegistrations.get(key) === current) uiRegistrations.delete(key);
      } catch (error: unknown) {
        if (uiRegistrations.get(key) === current) {
          if (current.acknowledged) uiHandlers.set(key, current.fn);
          else uiRegistrations.delete(key);
          current.removal = undefined;
        }
        throw error;
      }
    })();
    current.removal = removal;
    await removal;
  };
  for (const cap of boot.caps) {
    if (cap === 'events') {
      host.events = {
        on(event: string, cb: (p: unknown, meta: EventMeta) => void) {
          let set = eventCbs.get(event);
          if (!set) {
            set = new Set();
            eventCbs.set(event, set);
            void callHost(endpoint, 'events', 'on', [event]).catch(() => {});
          }
          set.add(cb);
          return () => {
            set!.delete(cb);
            if (set!.size === 0) {
              eventCbs.delete(event);
              void callHost(endpoint, 'events', 'off', [event]).catch(() => {});
            }
          };
        },
        emit(event: string, payload: unknown) {
          void callHost(endpoint, 'events', 'emit', [event, payload]).catch(
            () => {},
          );
        },
      };
      // `host.jobs` listens to the platform's events, so it comes with the
      // `events` capability.
      const hostJobs = createHostJobs({
        events: host.events as Parameters<typeof createHostJobs>[0]['events'],
        role: host.role as Parameters<typeof createHostJobs>[0]['role'],
        parked: boot.parked === true,
        log: (level, msg) =>
          (host.log as (l: string, m: string) => void)(level, msg),
      });
      host.jobs = hostJobs.jobs;
      stops.push(hostJobs.stopAll);
      continue;
    }
    if (cap === 'prefs') {
      const PREFS_EVENT = 'platform.prefs.change';
      host.prefs = {
        get: (name: unknown) => callHost(endpoint, cap, 'get', [name]),
        set: (name: unknown, value: unknown) =>
          callHost(endpoint, cap, 'set', [name, value]).then(() => undefined),
        onChange(cb: (name: string, value: unknown) => void) {
          let set = eventCbs.get(PREFS_EVENT);
          if (!set) {
            set = new Set();
            eventCbs.set(PREFS_EVENT, set);
            void callHost(endpoint, cap, 'watch', []).catch(() => {});
          }
          const wrapped = (p: unknown) => {
            const { name, value } = p as { name: string; value: unknown };
            cb(name, value);
          };
          set.add(wrapped);
          return () => {
            if (!set!.delete(wrapped)) return;
            if (set!.size === 0) {
              eventCbs.delete(PREFS_EVENT);
              void callHost(endpoint, cap, 'unwatch', []).catch(() => {});
            }
          };
        },
      };
      continue;
    }
    if (cap === 'secrets') {
      const SECRETS_EVENT = 'platform.secrets.change';
      host.secrets = {
        get: (name: unknown) => callHost(endpoint, cap, 'get', [name]),
        put: (name: unknown, value: unknown) =>
          callHost(endpoint, cap, 'put', [name, value]).then(() => undefined),
        onChange(cb: (name: string) => void) {
          let set = eventCbs.get(SECRETS_EVENT);
          if (!set) {
            set = new Set();
            eventCbs.set(SECRETS_EVENT, set);
            void callHost(endpoint, cap, 'watch', []).catch(() => {});
          }
          const wrapped = (p: unknown) => cb((p as { name: string }).name);
          set.add(wrapped);
          return () => {
            if (!set!.delete(wrapped)) return;
            if (set!.size === 0) {
              eventCbs.delete(SECRETS_EVENT);
              void callHost(endpoint, cap, 'unwatch', []).catch(() => {});
            }
          };
        },
      };
      continue;
    }
    const methods = NS_METHODS[cap];
    if (!methods) continue; // caps without an RPC namespace (unsafe.mainProcess)
    if (cap === 'db') continue;
    const nsObj: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
    for (const m of methods) {
      if (cap === 'files' && m === 'watch') {
        nsObj[m] = (ref: unknown, onChange: unknown) => {
          const watchId = nextWatchId++;
          if (onChange !== undefined)
            fileWatchCbs.set(watchId, onChange as (event: FileChange) => void);
          return callHost(endpoint, cap, m, [
            ref,
            { __remoteWatchId: watchId },
          ]).then(
            () => ({
              close: () => {
                fileWatchCbs.delete(watchId);
                return callHost(endpoint, cap, m, [
                  { __remoteWatchClose: watchId },
                ]).then(() => undefined);
              },
            }),
            (error) => {
              fileWatchCbs.delete(watchId);
              throw error;
            },
          );
        };
        continue;
      }
      if (cap === 'ui' && m === 'handle') {
        nsObj[m] = async (name: unknown, fn: unknown) => {
          const key = String(name);
          if (typeof fn !== 'function')
            throw new TypeError('host.ui.handle requires a function');
          // Local pre-check only — a fast rejection without a round trip.
          // The HOST's own registry (ui-registry.ts) is the authoritative
          // duplicate check: it also catches two DIFFERENT incarnations of
          // this same extension racing to register the same name, which
          // this child-local map cannot see.
          if (uiRegistrations.has(key))
            throw new Error(`ui handler '${key}' is already registered`);
          const handler = fn as UiHandler;
          const record: UiRegistration = {
            fn: handler,
            acknowledged: false,
            registration: Promise.resolve(),
          };
          uiRegistrations.set(key, record);
          record.registration = (async (): Promise<void> => {
            // NOT optimistic: the local dispatch map is written only once
            // the host has ACKNOWLEDGED the registration. A removal that
            // started first suppresses installation after that ACK.
            await callHost(endpoint, cap, m, [key]);
            record.acknowledged = true;
            if (
              uiRegistrations.get(key) === record &&
              record.removal === undefined
            ) {
              uiHandlers.set(key, handler);
            }
          })();
          void record.registration.catch(() => {
            if (
              uiRegistrations.get(key) === record &&
              record.removal === undefined
            ) {
              uiRegistrations.delete(key);
            }
          });
          await record.registration;
          return () => unhandleUi(key, record);
        };
        continue;
      }
      if (cap === 'ui' && m === 'unhandle') {
        nsObj[m] = (name: unknown) => unhandleUi(String(name));
        continue;
      }
      if (cap === 'net' && m === 'fetch') {
        nsObj[m] = (url: unknown, init?: unknown) => {
          const input = (init ?? {}) as PluginNetInit;
          const { signal, timeoutMs, ...wireInit } = input;
          // AbortSignal is SDK-local state. It must never be placed in the
          // structured-cloned argument list; RpcEndpoint carries it through
          // the cancel message and reconstructs the main-side signal.
          return callHost(endpoint, cap, m, [url, wireInit], undefined, {
            signal,
            timeoutMs,
          });
        };
      } else {
        nsObj[m] = (...args: unknown[]) => callHost(endpoint, cap, m, args);
      }
    }
    host[cap] = nsObj;
  }
  return host;
}

/** The most skipped lookout contributions the child names to main. */
const MAX_SKIPPED_NAMED = 100;

export function runExtensionHost(
  channel: WireChannel,
  deps: ChildDeps = {},
): void {
  // A bare `require(p)` gets rewritten by webpack into a bundle-scoped
  // context module whose lookup can never hit an absolute on-disk path, so
  // the compiled child bundle would fail every extension load with "Cannot
  // find module". createRequire resolves against the real filesystem both
  // in the webpack artifact and un-bundled under jest/ts-node.
  const requireModule = deps.requireModule ?? createRequire(__filename);
  const exit = deps.exit ?? ((code: number) => process.exit(code));
  const endpoint = createRpcEndpoint(channel);

  let mod: ExtensionModule | null = null;
  const sources = new Map<string, Source>();
  const tools = new Map<string, McpTool>();
  // Keyed by SOURCE id, not by extension id — one source, one outbound
  // transport. Lives here (not in onBootstrap) so the onCall dispatcher,
  // registered once below, can reach it.
  const senders = new Map<string, Sender>();
  // Same keying for calendar writers (platform 2.16.0).
  const writers = new Map<string, CalendarWriter>();
  // Lookout blocks by NAME (platform 2.26.0): main asks one with ns 'lookout'.
  const lookoutPolls = new Map<
    string,
    (input: SourcePollInput) => Promise<SourcePollResult>
  >();
  const eventCbs = new Map<
    string,
    Set<(p: unknown, meta: EventMeta) => void>
  >();
  const fileWatchCbs = new Map<number, (event: FileChange) => void>();
  // B1: names this extension registered via host.ui.handle(). Main→child
  // 'ui' calls (see the onCall dispatcher below) look a name up here
  // exactly like 'tool' looks a name up in `tools`.
  const uiHandlers = new Map<string, UiHandler>();
  const uiRegistrations = new Map<string, UiRegistration>();
  // What the host itself started for the extension (its `host.jobs`).
  const hostStops: Array<() => Promise<void>> = [];
  // Task 8 fills these in: active pulls keyed by pullId.
  const pulls = new Map<
    number,
    {
      iterator: AsyncIterator<unknown>;
      abort: AbortController;
      source: Source;
      mode: 'batch' | 'refs';
    }
  >();
  // The open pickFolders spec per connect flow — its callbacks stay in the
  // child; main reads the tree back through picker-roots/-children/-count.
  const connectPickers = new Map<number, FolderPickerSpec>();
  // Same, for a manage-folders flow. A manage call has NO connectId: its
  // slot is keyed by the session id main allocated for the manage-folders
  // call. Kept as a second map rather than faking a connect flow so the
  // "already open" guard stays per-flow-kind and neither map's lifetime
  // depends on the other's.
  const managePickers = new Map<number, FolderPickerSpec>();
  const activeCalls = new Set<Promise<unknown>>();

  // Also log locally: the 'errored' post only reaches the supervisor as a
  // status, so an activation that dies before registering anything leaves a
  // healthy-looking app with silently missing IPC channels and no trace of
  // why. The stack is the only thing that points at the failing await.
  const fail = (e: unknown) => {
    void callHost(endpoint, 'base', 'log', [
      'error',
      `activation failed: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`,
    ]).catch(() => {});
    return endpoint.post({
      kind: 'errored',
      error: e instanceof Error ? e.message : String(e),
    } satisfies ChildToMain);
  };

  async function onBootstrap(boot: ExtensionBootstrap): Promise<void> {
    try {
      const loaded = requireModule(boot.entryAbsPath) as {
        default?: ExtensionModule;
      };
      mod = (loaded.default ?? loaded) as ExtensionModule;
      if (typeof mod.activate !== 'function')
        throw new Error('extension has no activate()');
      endpoint.post({ kind: 'ready' } satisfies ChildToMain);
      const host = buildRemoteHost(
        endpoint,
        boot,
        eventCbs,
        fileWatchCbs,
        uiHandlers,
        uiRegistrations,
        hostStops,
      );
      const extras =
        boot.caps.includes('unsafe.mainProcess') && deps.mainApi !== undefined
          ? { mainProcess: deps.mainApi }
          : undefined;
      const contrib = await mod.activate(host as never, extras);
      for (const s of contrib.sources ?? []) sources.set(s.descriptor.id, s);
      for (const t of contrib.tools ?? []) tools.set(t.name, t);
      for (const [sourceId, sender] of Object.entries(contrib.senders ?? {}))
        senders.set(sourceId, sender);
      for (const [sourceId, writer] of Object.entries(
        contrib.calendarWriters ?? {},
      ))
        writers.set(sourceId, writer);
      const lookoutBlocks: NonNullable<Contributions['lookoutBlocks']> = [];
      const lookoutRecipes: NonNullable<Contributions['lookoutRecipes']> = [];
      const lookoutSkipped: NonNullable<Contributions['lookoutSkipped']> = [];
      let lookoutSkippedMore = 0;
      const skip = (kind: 'block' | 'recipe', name: string, reason: string) => {
        // At most 100 are named; the rest are only counted.
        if (lookoutSkipped.length < MAX_SKIPPED_NAMED)
          lookoutSkipped.push({ kind, name, reason });
        else lookoutSkippedMore += 1;
      };
      for (const [name, block] of Object.entries(contrib.lookoutBlocks ?? {})) {
        // A malformed entry is left out here and named to main, never thrown:
        // one bad block must not fail the activation.
        const reason =
          typeof block?.decl !== 'object' ||
          block.decl === null ||
          Array.isArray(block.decl)
            ? 'its description is missing'
            : typeof block.poll !== 'function'
              ? 'it has no poll function'
              : null;
        if (reason) {
          skip('block', name, reason);
          continue;
        }
        lookoutPolls.set(name, (input) => block.poll(input));
        lookoutBlocks.push({ name, decl: block.decl });
      }
      for (const [name, decl] of Object.entries(contrib.lookoutRecipes ?? {})) {
        if (typeof decl === 'object' && decl !== null && !Array.isArray(decl))
          lookoutRecipes.push({ name, decl });
        else skip('recipe', name, 'it is not an object');
      }
      const contributions: Contributions = {
        sources: [...sources.values()].map((s) => ({
          descriptor: s.descriptor,
          hasFetchBytes: typeof s.fetchBytes === 'function',
          hasReconcile: typeof s.reconcile === 'function',
          hasManageFolders: typeof s.manageFolders === 'function',
          hasReauthenticate: typeof s.reauthenticate === 'function',
          hasListAddressedTo: typeof s.listAddressedTo === 'function',
          hasFetchAddressedAttachment:
            typeof s.fetchAddressedAttachment === 'function',
          hasPrepareExport: typeof s.prepareExport === 'function',
        })),
        tools: [...tools.values()].map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          tier: t.tier,
          overview: t.overview,
        })),
        senders: [...senders.keys()],
        drafts: [...senders.entries()]
          .filter(([, s]) => s.drafts && typeof s.drafts === 'object')
          .map(([id]) => id),
        calendarWriters: [...writers.keys()],
        lookoutBlocks,
        lookoutRecipes,
        lookoutSkipped,
        lookoutSkippedMore,
      };
      endpoint.post({ kind: 'activated', contributions } satisfies ChildToMain);
    } catch (e) {
      fail(e);
    }
  }

  endpoint.onCall((ns, method, args) => {
    const call = (async () => {
      if (ns === 'tool') {
        const tool = tools.get(method);
        if (!tool) throw new Error(`unknown tool ${method}`);
        return tool.call(args[0] as Record<string, unknown>);
      }
      if (ns === 'lookout') {
        // `method` is the block NAME; the input and the answer are plain JSON.
        const poll = lookoutPolls.get(method);
        if (!poll) throw new Error(`unknown lookout block ${method}`);
        return poll(args[0] as SourcePollInput);
      }
      if (ns === 'ui') {
        // `method` is the NAME a prior host.ui.handle() registered —
        // mirrors 'tool' exactly, just against the dynamic `uiHandlers`
        // map instead of the static `tools` map built at activation.
        const handler = uiHandlers.get(method);
        if (!handler) throw new Error(`unknown ui handler ${method}`);
        return handler(args[0]);
      }
      if (ns === 'source') {
        return handleSourceCall(method, args); // Task 8
      }
      if (ns === 'send') {
        // `method` is the SOURCE id. Credentials arrive in ctx because an
        // out-of-process sender has no vault access of its own; main resolves
        // them at send time, after the confirmation gate.
        const sender = senders.get(method);
        if (!sender) throw new Error(`unknown sender ${method}`);
        return sender.send(
          args[0] as SendIntent,
          args[1] as SenderContext | undefined,
        );
      }
      if (ns === 'draft') {
        // `method` is the SOURCE id, args[0] the op; the ctx (credentials)
        // is the last argument, as on the DraftMirror contract.
        const drafts = senders.get(method)?.drafts;
        if (!drafts) throw new Error(`no draft mirror for ${method}`);
        const [op, ...rest] = args as [string, ...unknown[]];
        if (!(DRAFT_MIRROR_OPS as readonly string[]).includes(op))
          throw new Error(`unknown draft op ${op}`);
        return (
          drafts[op as DraftMirrorOp] as (...a: unknown[]) => Promise<unknown>
        ).apply(drafts, rest);
      }
      if (ns === 'calendar') {
        // Same shape as 'draft': `method` is the SOURCE id, args[0] the op,
        // the ctx (credentials) last.
        const writer = writers.get(method);
        if (!writer) throw new Error(`no calendar writer for ${method}`);
        const [op, ...rest] = args as [string, ...unknown[]];
        if (!(CALENDAR_WRITER_OPS as readonly string[]).includes(op))
          throw new Error(`unknown calendar op ${op}`);
        // An op the contract names but this connector predates (2.21.0
        // updateEvent is optional): a marked error, never a raw TypeError.
        if (typeof writer[op as keyof CalendarWriter] !== 'function')
          throw new Error(`unsupported: calendar op ${op} for ${method}`);
        return (
          writer[op as keyof CalendarWriter] as (
            ...a: unknown[]
          ) => Promise<unknown>
        ).apply(writer, rest);
      }
      throw new Error(`unexpected main→child namespace ${ns}`);
    })();
    activeCalls.add(call);
    void call.then(
      () => activeCalls.delete(call),
      () => activeCalls.delete(call),
    );
    return call;
  });

  function makeSession(
    pullId: number,
    account: unknown,
    abort: AbortController,
  ) {
    return {
      account,
      signal: abort.signal,
      credentials: () => endpoint.call('session', 'credentials', [pullId]),
      saveCredentials: async (c: unknown) => {
        await endpoint.call('session', 'save', [pullId, c]);
      },
      log: (level: unknown, msg: unknown) => {
        void endpoint
          .call('session', 'log', [pullId, level, msg])
          .catch(() => {});
      },
    };
  }

  function toWireItems(source: Source, items: unknown[]): WireItem[] {
    const mapped: WireItem[] = [];
    for (const item of items) {
      try {
        mapped.push(source.toDocument(item) ?? null);
      } catch (err) {
        if (isAbortError(err) || wireErrorCode(err)) throw err;
        mapped.push('mapping-failed');
      }
    }
    return mapped;
  }

  /** The picker's DATA half, and the ONE place selected/purpose are
   *  defaulted. Callbacks stay child-side; anything not named here never
   *  reaches main (WirePickerSpec is a hand-written subset). */
  function toWirePickerSpec(spec: FolderPickerSpec) {
    return {
      modes: spec.modes,
      multiSelect: !!spec.multiSelect,
      hasCount: typeof spec.count === 'function',
      selected: spec.selected ?? [],
      expand: spec.expand ?? [],
      purpose: spec.purpose ?? ('connect' as const),
      note: spec.note ?? null,
    };
  }

  /** Parks the real spec in `slot` so main's picker-* tree reads find it,
   *  and sends only display data across. Shared by the connect-time
   *  AuthChannel and the manage-time FolderSelectionChannel. */
  function pickFoldersOver(slot: Map<number, FolderPickerSpec>, id: number) {
    return async (spec: FolderPickerSpec): Promise<FolderNode[]> => {
      if (slot.has(id)) {
        throw new Error(
          'a folder picker is already open for this connect flow',
        );
      }
      slot.set(id, spec);
      try {
        // Only display data crosses; the callbacks stay here and main
        // calls back in through the picker-* source verbs below.
        return (await endpoint.call('auth', 'pickFolders', [
          id,
          toWirePickerSpec(spec),
        ])) as FolderNode[];
      } finally {
        slot.delete(id);
      }
    };
  }

  /** The full connect-time AuthChannel. Built here (not inline) because
   *  `reauthenticate` needs exactly the same object. */
  function makeAuthChannel(connectId: number) {
    return {
      oauth: (scopes: string[]) =>
        endpoint.call('auth', 'oauth', [connectId, scopes]),
      showQr: (qr: string) => {
        void endpoint.call('auth', 'showQr', [connectId, qr]).catch(() => {});
      },
      prompt: (schema: unknown) =>
        endpoint.call('auth', 'prompt', [connectId, schema]),
      status: (msg: string) => {
        void endpoint.call('auth', 'status', [connectId, msg]).catch(() => {});
      },
      pickFolders: pickFoldersOver(connectPickers, connectId),
    };
  }

  async function handleSourceCall(
    method: string,
    args: unknown[],
  ): Promise<unknown> {
    if (method === 'connect') {
      const [connectId, sourceId] = args as [number, string];
      const source = sources.get(sourceId);
      if (!source) throw new Error(`unknown source ${sourceId}`);
      return source.connect(makeAuthChannel(connectId) as never);
    }
    if (method === 'picker-roots') {
      const [connectId, mode] = args as [number, string];
      return pickerSpec(connectId).roots(mode);
    }
    if (method === 'picker-children') {
      const [connectId, id] = args as [number, string];
      return pickerSpec(connectId).children(id);
    }
    if (method === 'picker-count') {
      const [connectId, id] = args as [number, string];
      const spec = pickerSpec(connectId);
      return spec.count ? spec.count(id) : null;
    }
    if (method === 'pull-open') {
      const [pullId, sourceId, account, cursor] = args as [
        number,
        string,
        unknown,
        unknown,
      ];
      const source = sources.get(sourceId);
      if (!source) throw new Error(`unknown source ${sourceId}`);
      const abort = new AbortController();
      const session = makeSession(pullId, account, abort);
      const iterator = source
        .pull(session as never, cursor)
        [Symbol.asyncIterator]();
      pulls.set(pullId, { iterator, abort, source, mode: 'batch' });
      return null;
    }
    if (method === 'reconcile-open') {
      const [pullId, sourceId, account] = args as [number, string, unknown];
      const source = sources.get(sourceId);
      if (!source?.reconcile)
        throw new Error(`source ${sourceId} has no reconcile`);
      const abort = new AbortController();
      const session = makeSession(pullId, account, abort);
      const iterator = source
        .reconcile(session as never)
        [Symbol.asyncIterator]();
      pulls.set(pullId, { iterator, abort, source, mode: 'refs' });
      return null;
    }
    if (method === 'fetch-bytes') {
      const [sessionId, sourceId, account, doc] = args as [
        number,
        string,
        unknown,
        unknown,
      ];
      const source = sources.get(sourceId);
      if (!source?.fetchBytes)
        throw new Error(`source ${sourceId} has no fetchBytes`);
      const abort = new AbortController();
      const session = makeSession(sessionId, account, abort);
      return (await source.fetchBytes(session as never, doc as never)) ?? null;
    }
    if (method === 'prepare-export') {
      const [sessionId, sourceId, account] = args as [number, string, unknown];
      const source = sources.get(sourceId);
      if (!source?.prepareExport)
        throw new Error(`source ${sourceId} has no prepareExport`);
      // The same three calls the in-process hook gets, over the session verbs.
      await source.prepareExport({
        account: account as never,
        credentials: () =>
          endpoint.call('session', 'credentials', [sessionId]) as never,
        save: async (c) => {
          await endpoint.call('session', 'save', [sessionId, c]);
        },
        log: (level, msg) => {
          void endpoint
            .call('session', 'log', [sessionId, level, msg])
            .catch(() => {});
        },
      });
      return null;
    }
    if (method === 'list-addressed-to') {
      const [sessionId, sourceId, account, q] = args as [
        number,
        string,
        unknown,
        unknown,
      ];
      const source = sources.get(sourceId);
      if (!source?.listAddressedTo)
        throw new Error(`source ${sourceId} has no listAddressedTo`);
      const abort = new AbortController();
      const session = makeSession(sessionId, account, abort);
      return source.listAddressedTo(session as never, q as never);
    }
    if (method === 'fetch-addressed-attachment') {
      const [sessionId, sourceId, account, providerId, attachmentId, opts] =
        args as [number, string, unknown, string, string, { maxBytes: number }];
      const source = sources.get(sourceId);
      if (!source?.fetchAddressedAttachment)
        throw new Error(`source ${sourceId} has no fetchAddressedAttachment`);
      const abort = new AbortController();
      const session = makeSession(sessionId, account, abort);
      return source.fetchAddressedAttachment(
        session as never,
        providerId,
        attachmentId,
        opts,
      );
    }
    if (method === 'manage-folders') {
      const [sessionId, sourceId, account] = args as [number, string, unknown];
      const source = sources.get(sourceId);
      if (!source?.manageFolders)
        throw new Error(`source ${sourceId} has no manageFolders`);
      const abort = new AbortController();
      const session = makeSession(sessionId, account, abort);
      // Narrower than AuthChannel BY CONSTRUCTION: there is no oauth /
      // prompt / showQr on this object to call, and main's FOLDER_VERBS
      // refuses them for this id anyway. "Manage never authenticates."
      const folderChannel = {
        status: (msg: string) => {
          void endpoint
            .call('auth', 'status', [sessionId, msg])
            .catch(() => {});
        },
        pickFolders: pickFoldersOver(managePickers, sessionId),
      };
      return source.manageFolders(session as never, folderChannel as never);
    }
    if (method === 'reauthenticate') {
      const [connectId, sourceId, account] = args as [number, string, unknown];
      const source = sources.get(sourceId);
      if (!source?.reauthenticate)
        throw new Error(`source ${sourceId} has no reauthenticate`);
      await source.reauthenticate(
        account as never,
        makeAuthChannel(connectId) as never,
      );
      return null; // Promise<void> — nothing to clone back
    }
    throw new Error(`unknown source method ${method}`);
  }

  function pickerSpec(id: number): FolderPickerSpec {
    // Ids come from ONE main-side counter (source-proxy's nextId), so a key
    // is unique across connect and manage flows and one lookup is safe.
    const spec = connectPickers.get(id) ?? managePickers.get(id);
    if (!spec) throw new Error('no active folder picker for this connect flow');
    return spec;
  }

  endpoint.onNotify((raw) => {
    const msg = raw as MainToChild;
    if (msg.kind === 'bootstrap') {
      void onBootstrap(msg);
      return;
    }
    if (msg.kind === 'event') {
      eventCbs.get(msg.name)?.forEach((cb) => cb(msg.payload, msg.meta));
      return;
    }
    if (msg.kind === 'file-change') {
      fileWatchCbs.get(msg.watchId)?.(msg.event);
      return;
    }
    if (msg.kind === 'src-next' || msg.kind === 'src-abort') {
      handleSourceNotify(msg); // Task 8
      return;
    }
    if (msg.kind === 'deactivate') {
      void (async () => {
        try {
          await mod?.deactivate?.();
        } catch {
          /* deactivate errors must not block exit */
        }
        // Jobs the extension left running: abort them and wait, bounded like
        // the calls below.
        await Promise.race([
          Promise.allSettled(hostStops.map((stop) => stop())),
          new Promise<void>((resolve) => setTimeout(resolve, 1000)),
        ]);
        pulls.forEach((p) => p.abort.abort());
        // Let abort-aware in-flight calls publish their cancellation replies
        // before the process exits. This is bounded so a non-cooperative
        // extension cannot hold shutdown indefinitely.
        await Promise.race([
          Promise.allSettled([...activeCalls]),
          new Promise<void>((resolve) => setTimeout(resolve, 1000)),
        ]);
        await new Promise<void>((resolve) => setImmediate(resolve));
        exit(0);
      })();
    }
  });

  function handleSourceNotify(msg: {
    kind: 'src-next' | 'src-abort';
    pullId: number;
  }): void {
    const pull = pulls.get(msg.pullId);
    if (!pull) return;
    if (msg.kind === 'src-abort') {
      pull.abort.abort();
      void pull.iterator.return?.(undefined).catch(() => {});
      pulls.delete(msg.pullId);
      return;
    }
    void (async () => {
      try {
        const r = await pull.iterator.next();
        if (pull.abort.signal.aborted) return;
        if (r.done) {
          pulls.delete(msg.pullId);
          endpoint.post({
            kind: 'src-done',
            pullId: msg.pullId,
          } satisfies ChildToMain);
          return;
        }
        if (pull.mode === 'refs') {
          endpoint.post({
            kind: 'src-refs',
            pullId: msg.pullId,
            // The iterator is typed AsyncIterator<unknown> (it drives both
            // modes) — `mode` is what says which of the two shapes yielded.
            refs: r.value as ExternalRef[],
          } satisfies ChildToMain);
          return;
        }
        const b = r.value as Batch<unknown, unknown>;
        endpoint.post({
          kind: 'src-batch',
          pullId: msg.pullId,
          batch: {
            phase: b.phase,
            items: toWireItems(pull.source, b.items),
            deletions: b.deletions,
            cursor: b.cursor,
            estimateTotal: b.estimateTotal,
            ...(b.recount === true ? { recount: true as const } : {}),
          },
        } satisfies ChildToMain);
      } catch (e) {
        pulls.delete(msg.pullId);
        if (pull.abort.signal.aborted) return;
        // A custom iterator may throw synchronously during cleanup.
        void Promise.resolve()
          .then(() => pull.iterator.return?.(undefined))
          .catch(() => {});
        const code = wireErrorCode(e);
        endpoint.post({
          kind: 'src-error',
          pullId: msg.pullId,
          error: e instanceof Error ? e.message : String(e),
          ...(code ? { code } : {}),
          ...(isAbortError(e) ? { name: 'AbortError' } : {}),
        } satisfies ChildToMain);
      }
    })();
  }
}

/** utilityProcess (parentPort) vs node fork (process.send) adapter. */
export function connectParentChannel(): WireChannel {
  const pp = (
    process as unknown as {
      parentPort?: {
        postMessage(m: unknown): void;
        on(ev: 'message', h: (e: { data: unknown }) => void): void;
        off(ev: 'message', h: (e: { data: unknown }) => void): void;
      };
    }
  ).parentPort;
  if (pp) {
    return {
      send: (m) => pp.postMessage(m),
      onMessage: (cb) => {
        const h = (e: { data: unknown }) => cb(e.data);
        pp.on('message', h);
        return () => pp.off('message', h);
      },
      close: () => {},
    };
  }
  return {
    send: (m) => process.send?.(m),
    onMessage: (cb) => {
      const h = (m: unknown) => cb(m);
      process.on('message', h);
      return () => {
        process.off('message', h);
      };
    },
    close: () => {},
  };
}

const isUtilityChild = Boolean(
  (process as unknown as { parentPort?: unknown }).parentPort,
);
if (isUtilityChild || process.env.KIA_EXT_HOST_CHILD === '1') {
  // Under stdio-less utilityProcess, console must not throw; reroute to stderr
  // like mcp/stdio-entry.ts does.
  // eslint-disable-next-line no-console
  console.log = console.error.bind(console);
  process.on('uncaughtException', (e) => {
    process.stderr.write(`[ext-host] uncaught: ${e.stack ?? e.message}\n`);
    process.exit(1);
  });
  process.on('unhandledRejection', (e) => {
    const detail = e instanceof Error ? (e.stack ?? e.message) : String(e);
    process.stderr.write(`[ext-host] unhandled: ${detail}\n`);
    process.exit(1);
  });
  runExtensionHost(connectParentChannel());
}
