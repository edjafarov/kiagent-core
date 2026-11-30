/**
 * Main-side Source proxies over a host RPC endpoint — what the engine
 * actually drives. The child maps items and sends one batch per src-next,
 * so the engine controls backpressure. Auth and session callbacks route
 * here by stream or connect id.
 */
import type {
  Account,
  AddressedMail,
  AddressedQuery,
  AuthChannel,
  Credentials,
  ExportContext,
  Document,
  ExternalRef,
  FolderCount,
  FolderNode,
  FolderPickerSpec,
  FolderScopeUpdate,
  FolderSelectionChannel,
  LogLevel,
  Session,
  Source,
} from '@shared/contracts';
import type {
  Contributions,
  MainToChild,
  WireBatch,
  WireItem,
} from '@shared/extension-rpc';
import { wireErrorCode } from '@shared/source-errors';

import type { RpcEndpoint } from './transport';

type Inbox =
  | { kind: 'batch'; batch: WireBatch }
  | { kind: 'refs'; refs: ExternalRef[] }
  | { kind: 'done' }
  | { kind: 'error'; error: string; code?: string; name?: string };

interface StreamState {
  inbox: Inbox[];
  wake: (() => void) | null;
}

// Explicit allowlist for the AuthChannel verbs the child may invoke — a
// bare bracket lookup on `auth` reaches the prototype chain (e.g. 'valueOf'
// resolves to Object.prototype.valueOf, which returns `auth` itself: not a
// promise, and unserializable back over the wire — an unhandled rejection
// in main instead of a clean error reply).
const AUTH_VERBS: ReadonlySet<string> = new Set([
  'oauth',
  'showQr',
  'prompt',
  'status',
  'pickFolders',
]);

/** The verbs a FolderSelectionChannel exposes. A manage-folders flow rides
 *  the SAME 'auth' namespace — already router-bypassed at
 *  host-process.ts:179-183 and already carrying 'status'/'pickFolders', so
 *  no new permission surface — but with this narrower allowlist. "Manage
 *  never authenticates" is enforced HERE, main-side, per flow entry; it is
 *  not left to the connector to honour. */
const FOLDER_VERBS: ReadonlySet<string> = new Set(['status', 'pickFolders']);

/** What the child sends for pickFolders — the spec's callbacks stay in the
 *  child; main re-synthesizes them as picker-* calls back into it. This is a
 *  HAND-WRITTEN subset: a FolderPickerSpec field not named here is dropped
 *  with no error, so every new data field must be added on both ends. */
interface WirePickerSpec {
  modes: Array<{ key: string; label: string }>;
  multiSelect: boolean;
  hasCount: boolean;
  /** The complete current covering set, pre-checked when the picker opens.
   *  Opaque ids — never parsed, never re-synthesized main-side. REQUIRED on
   *  the wire even though FolderPickerSpec keeps it optional: the child
   *  defaults it in toWirePickerSpec, so there is exactly ONE defaulting
   *  site, and both ends of this wire ship in the SAME core build — there is
   *  no old-child compatibility case to keep open. */
  selected: FolderNode[];
  /** Ancestor ids to open expanded, so `selected` is visible when the picker
   *  opens. Same wire convention as `selected`: REQUIRED here, defaulted once
   *  child-side. Opaque — main forwards them and the renderer only ever tests
   *  them for equality. A source that cannot walk its own parent chain sends
   *  `[]` and its picker opens collapsed. */
  expand: string[];
  purpose: 'connect' | 'manage';
  /** `FolderPickerSpec.note`, defaulted once child-side to `null`. */
  note: string | null;
}

/** #137: how a host-lifetime proxy set reaches whichever incarnation is live.
 *  `begin()` marks one operation in flight (the returned function ends it,
 *  idempotent); `ensureLive()` wakes a dormant host and resolves once it is
 *  activated; `endpoint()` is the current incarnation's endpoint. */
export interface ProxyBinding {
  ensureLive(): Promise<void>;
  endpoint(): RpcEndpoint;
  begin(): () => void;
}

export interface SourceProxySet {
  handleCall(ns: string, method: string, args: unknown[]): Promise<unknown>;
  makeSource(entry: Contributions['sources'][number]): Source;
  abortAll(reason: string | Error): void;
  /** Attach to a new incarnation: fresh stream table, notify subscription. */
  bind(endpoint: RpcEndpoint): void;
  /** Detach from `endpoint` (no-op if another one is bound). */
  unbind(endpoint: RpcEndpoint): void;
  dispose(): void;
}

/** Attachment metadata of an addressed mail from a connector: absent, or an
 *  array of well-formed rows, and only on the owner's own sent mail. */
function validAttachments(r: AddressedMail): boolean {
  const a = (r as { attachments?: unknown }).attachments;
  if (a === undefined) return true;
  if (!Array.isArray(a) || (!r.sent && a.length > 0)) return false;
  return a.every(
    (x) =>
      !!x &&
      typeof x.id === 'string' &&
      x.id.length > 0 &&
      typeof x.filename === 'string' &&
      x.filename.length > 0 &&
      typeof x.mime === 'string' &&
      Number.isSafeInteger(x.size) &&
      x.size >= 0 &&
      typeof x.inline === 'boolean',
  );
}

export function createSourceProxySet(
  target: RpcEndpoint | ProxyBinding,
): SourceProxySet {
  // A bare endpoint (today's per-incarnation use, and the tests) is bound at
  // construction and never sleeps; a ProxyBinding (#137) follows the host.
  const fixedEndpoint: RpcEndpoint | null = 'call' in target ? target : null;
  const binding: ProxyBinding =
    'call' in target
      ? {
          ensureLive: async () => {},
          endpoint: () => target,
          begin: () => () => {},
        }
      : target;
  let nextId = 1;
  // One entry per live connect / reauthenticate / manage-folders flow. The
  // per-entry `verbs` set is what keeps a manage flow off oauth and prompt.
  const auths = new Map<
    number,
    {
      channel: AuthChannel | FolderSelectionChannel;
      verbs: ReadonlySet<string>;
    }
  >();
  const sessions = new Map<
    number,
    {
      credentials(): Promise<Credentials | null>;
      log(l: LogLevel, m: string): void;
      /** A pull or a prepareExport call carries one. */
      save?(c: Credentials): Promise<void>;
    }
  >();
  const streams = new Map<number, StreamState>();

  const push = (pullId: number, msg: Inbox) => {
    const s = streams.get(pullId);
    if (!s) return;
    s.inbox.push(msg);
    s.wake?.();
    s.wake = null;
  };

  const onNotify = (raw: { kind: string } & Record<string, unknown>) => {
    const m = raw as {
      kind: string;
      pullId?: number;
      batch?: WireBatch;
      refs?: ExternalRef[];
      error?: string;
      code?: unknown;
      name?: unknown;
    };
    if (m.kind === 'src-batch')
      push(m.pullId!, { kind: 'batch', batch: m.batch! });
    else if (m.kind === 'src-refs')
      push(m.pullId!, { kind: 'refs', refs: m.refs! });
    else if (m.kind === 'src-done') push(m.pullId!, { kind: 'done' });
    else if (m.kind === 'src-error')
      push(m.pullId!, {
        kind: 'error',
        error: m.error ?? 'source error',
        code: wireErrorCode({ code: m.code }),
        name: m.name === 'AbortError' ? m.name : undefined,
      });
  };
  let bound: RpcEndpoint | null = null;
  let offNotify: (() => void) | null = null;
  function unbind(endpoint: RpcEndpoint): void {
    if (endpoint !== bound) return;
    offNotify?.();
    offNotify = null;
    bound = null;
  }
  function bind(endpoint: RpcEndpoint): void {
    if (bound) unbind(bound);
    streams.clear();
    bound = endpoint;
    offNotify = endpoint.onNotify(onNotify);
  }
  /** One main→child operation: in flight from before the wake to the end.
   *  `fn` runs only once the host is live, so the auth/session map entry it
   *  registers can never be wiped by a soft stop's abortAll (#137). */
  async function live<T>(
    fn: (endpoint: RpcEndpoint) => Promise<T>,
  ): Promise<T> {
    const end = binding.begin();
    try {
      // A bare endpoint can never be dormant: skip the await so the flow's
      // map entry is registered synchronously, exactly as before #137.
      if (!fixedEndpoint) await binding.ensureLive();
      return await fn(binding.endpoint());
    } finally {
      end();
    }
  }

  /** Shared demand-driven stream loop for pull (batches) and reconcile (refs). */
  async function* stream(
    openMethod: 'pull-open' | 'reconcile-open',
    openArgs: unknown[],
    session: Session,
    pullId: number,
  ): AsyncGenerator<Inbox> {
    // In flight from open until the stream ends, errors or aborts (#137): a
    // live pull never ends, so its host never idles.
    const end = binding.begin();
    let endpoint: RpcEndpoint;
    try {
      await binding.ensureLive();
      endpoint = binding.endpoint();
    } catch (err) {
      end();
      throw err;
    }
    const state: StreamState = { inbox: [], wake: null };
    streams.set(pullId, state);
    sessions.set(pullId, {
      credentials: () => session.credentials(),
      save: (c) => session.saveCredentials(c),
      log: (l, m) => session.log(l, m),
    });
    const onAbort = () => {
      endpoint.post({ kind: 'src-abort', pullId } satisfies MainToChild);
      state.wake?.();
      state.wake = null;
      // If abort lands exactly when the consumer's for-await body checks
      // the signal in-body and stops pulling without ever calling
      // explicitly closing its iterator (a manual async-iterator consumer, not a
      // `for await` loop), the generator stays suspended at `yield`
      // forever and `finally` below never runs. Do the same cleanup here
      // too — a double-delete/double-removeEventListener in `finally` (when
      // it DOES run) is harmless.
      streams.delete(pullId);
      sessions.delete(pullId);
      session.signal.removeEventListener('abort', onAbort);
      end();
    };
    session.signal.addEventListener('abort', onAbort, { once: true });
    try {
      await endpoint.call('source', openMethod, [pullId, ...openArgs]);
      for (;;) {
        if (session.signal.aborted) return;
        endpoint.post({ kind: 'src-next', pullId } satisfies MainToChild);
        while (state.inbox.length === 0) {
          if (session.signal.aborted) return;
          // eslint-disable-next-line no-await-in-loop
          await new Promise<void>((r) => {
            state.wake = r;
          });
        }
        const msg = state.inbox.shift()!;
        if (msg.kind === 'done') return;
        if (msg.kind === 'error') {
          // Rehydrate with the wire-carried taxonomy code: the engine keys
          // off the `code` property, so a proxied source's auth failure
          // classifies exactly like a bundled one's SourceAuthError.
          const err = new Error(msg.error) as Error & {
            code?: string;
          };
          if (msg.code) err.code = msg.code;
          if (msg.name) err.name = msg.name;
          throw err;
        }
        yield msg;
      }
    } finally {
      streams.delete(pullId);
      sessions.delete(pullId);
      session.signal.removeEventListener('abort', onAbort);
      end();
    }
  }

  const set: SourceProxySet = {
    async handleCall(ns, method, args) {
      if (ns === 'auth') {
        const [id, ...rest] = args as [number, ...unknown[]];
        const entry = auths.get(id);
        if (!entry) throw new Error('no active connect flow for this call');
        if (!entry.verbs.has(method))
          throw new Error(`unknown auth verb ${method}`);
        const { channel } = entry;
        if (method === 'pickFolders') {
          // Not a plain forward: rebuild a real FolderPickerSpec whose tree
          // callbacks call BACK into the child (symmetric transport — these
          // main→child calls run while the child's connect()/manageFolders()
          // is suspended).
          const [wire] = rest as [WirePickerSpec];
          const treeCall = <T>(verb: string, a: unknown[]) =>
            binding.endpoint().call('source', verb, [id, ...a]) as Promise<T>;
          const spec: FolderPickerSpec = {
            modes: wire.modes,
            multiSelect: wire.multiSelect,
            // Data, not callbacks: passed through verbatim, never parsed.
            // No `??` default here — the child already defaulted them, and a
            // second default would hide a wire regression instead of failing
            // the picker test.
            selected: wire.selected,
            expand: wire.expand,
            purpose: wire.purpose,
            ...(wire.note !== null ? { note: wire.note } : {}),
            roots: (modeKey) =>
              treeCall<FolderNode[]>('picker-roots', [modeKey]),
            children: (nodeId) =>
              treeCall<FolderNode[]>('picker-children', [nodeId]),
          };
          if (wire.hasCount) {
            spec.count = (nodeId) =>
              treeCall<FolderCount | null>('picker-count', [nodeId]);
          }
          return channel.pickFolders(spec);
        }
        const verb = (
          channel as unknown as Record<string, (...a: unknown[]) => unknown>
        )[method];
        return verb.call(channel, ...rest);
      }
      if (ns === 'session') {
        const [id, ...rest] = args as [number, ...unknown[]];
        const session = sessions.get(id);
        if (!session) throw new Error('no active session for this call');
        if (method === 'credentials') return session.credentials();
        if (method === 'log') {
          session.log(rest[0] as LogLevel, String(rest[1]));
          return undefined;
        }
        if (method === 'save') {
          if (!session.save) throw new Error('this call cannot save a login');
          await session.save(rest[0] as Credentials);
          return undefined;
        }
        throw new Error(`unknown session verb ${method}`);
      }
      throw new Error(`unknown namespace ${ns}`);
    },

    makeSource(entry) {
      const { descriptor } = entry;
      const source: Source<unknown, WireItem> = {
        descriptor,
        async connect(auth) {
          const id = nextId;
          nextId += 1;
          try {
            return (await live((endpoint) => {
              auths.set(id, { channel: auth, verbs: AUTH_VERBS });
              return endpoint.call('source', 'connect', [id, descriptor.id]);
            })) as {
              identifier: string;
              config?: Record<string, unknown>;
            };
          } finally {
            auths.delete(id);
          }
        },
        async *pull(session, cursor) {
          const pullId = nextId;
          nextId += 1;
          for await (const msg of stream(
            'pull-open',
            [descriptor.id, session.account, cursor],
            session,
            pullId,
          )) {
            if (msg.kind === 'batch') yield msg.batch;
          }
        },
        toDocument(item) {
          if (item === 'mapping-failed') {
            // Route the child-side mapping failure through the engine's
            // regular skip accounting without carrying connector error text.
            throw new Error('source item mapping failed in extension host');
          }
          return item;
        },
      };
      if (entry.hasFetchBytes) {
        source.fetchBytes = async (session: Session, doc: Document) => {
          const id = nextId;
          nextId += 1;
          try {
            const v = await live((endpoint) => {
              sessions.set(id, {
                credentials: () => session.credentials(),
                log: (l, m) => session.log(l, m),
              });
              return endpoint.call('source', 'fetch-bytes', [
                id,
                descriptor.id,
                session.account,
                doc,
              ]);
            });
            if (v == null) return null;
            if (!(v instanceof Uint8Array))
              throw new Error('invalid bytes from connector');
            return v;
          } finally {
            sessions.delete(id);
          }
        };
      }
      if (entry.hasPrepareExport) {
        // Multi-device sync: the hook runs in the connector's host, and the
        // login it reads or saves goes through main's vault, never a file.
        source.prepareExport = async (ctx: ExportContext): Promise<void> => {
          const id = nextId;
          nextId += 1;
          try {
            await live((endpoint) => {
              sessions.set(id, {
                credentials: () => ctx.credentials(),
                save: (c) => ctx.save(c),
                log: (l, m) => ctx.log(l, m),
              });
              return endpoint.call('source', 'prepare-export', [
                id,
                descriptor.id,
                ctx.account,
              ]);
            });
          } finally {
            sessions.delete(id);
          }
        };
      }
      if (entry.hasListAddressedTo) {
        source.listAddressedTo = async (
          session: Session,
          q: AddressedQuery,
        ): Promise<AddressedMail[]> => {
          const id = nextId;
          nextId += 1;
          try {
            const rows = await live((endpoint) => {
              sessions.set(id, {
                credentials: () => session.credentials(),
                log: (l, m) => session.log(l, m),
              });
              return endpoint.call('source', 'list-addressed-to', [
                id,
                descriptor.id,
                session.account,
                q,
              ]);
            });
            // Untrusted connector output: the channel gates on `sent`, so a
            // row without a real boolean there must never pass through.
            if (
              !Array.isArray(rows) ||
              !rows.every(
                (r) =>
                  !!r &&
                  typeof (r as AddressedMail).providerId === 'string' &&
                  typeof (r as AddressedMail).sent === 'boolean' &&
                  validAttachments(r as AddressedMail),
              )
            )
              throw new Error('invalid addressed mail from connector');
            return rows as AddressedMail[];
          } finally {
            sessions.delete(id);
          }
        };
      }
      if (entry.hasFetchAddressedAttachment) {
        source.fetchAddressedAttachment = async (
          session: Session,
          providerId: string,
          attachmentId: string,
          opts: { maxBytes: number },
        ): Promise<Uint8Array> => {
          const id = nextId;
          nextId += 1;
          try {
            const v = await live((endpoint) => {
              sessions.set(id, {
                credentials: () => session.credentials(),
                log: (l, m) => session.log(l, m),
              });
              return endpoint.call('source', 'fetch-addressed-attachment', [
                id,
                descriptor.id,
                session.account,
                providerId,
                attachmentId,
                opts,
              ]);
            });
            // Untrusted connector output: bytes only, and never past the cap
            // the caller asked for.
            if (!(v instanceof Uint8Array))
              throw new Error('invalid attachment bytes from connector');
            if (v.byteLength > opts.maxBytes)
              throw new Error('attachment too large');
            return v;
          } finally {
            sessions.delete(id);
          }
        };
      }
      if (entry.hasReconcile) {
        source.reconcile = async function* reconcile(session: Session) {
          const pullId = nextId;
          nextId += 1;
          for await (const msg of stream(
            'reconcile-open',
            [descriptor.id, session.account],
            session,
            pullId,
          )) {
            if (msg.kind === 'refs') yield msg.refs;
          }
        };
      }
      if (entry.hasManageFolders) {
        source.manageFolders = async (
          session: Session,
          channel: FolderSelectionChannel,
        ): Promise<FolderScopeUpdate> => {
          const id = nextId;
          nextId += 1;
          // Modeled on fetchBytes, NOT on connect: the account the child
          // sees is the one main registered under a main-allocated id, so
          // the child can never redirect the scope write to another account
          // the way connect()'s child-chosen `identifier` can.
          try {
            // Forwarded whole and uninspected — including R8's
            // archiveScopeRootIds, which only the source can compute.
            return (await live((endpoint) => {
              auths.set(id, { channel, verbs: FOLDER_VERBS });
              sessions.set(id, {
                credentials: () => session.credentials(),
                log: (l, m) => session.log(l, m),
              });
              return endpoint.call('source', 'manage-folders', [
                id,
                descriptor.id,
                session.account,
              ]);
            })) as FolderScopeUpdate;
          } finally {
            auths.delete(id);
            sessions.delete(id);
          }
        };
      }
      if (entry.hasReauthenticate) {
        source.reauthenticate = async (account: Account, auth: AuthChannel) => {
          const id = nextId;
          nextId += 1;
          // Full AuthChannel: reconnect is exactly the flow that DOES
          // authenticate. It returns no config — reconnect never changes
          // scope — so nothing crosses back but the settle.
          try {
            await live((endpoint) => {
              auths.set(id, { channel: auth, verbs: AUTH_VERBS });
              return endpoint.call('source', 'reauthenticate', [
                id,
                descriptor.id,
                account,
              ]);
            });
          } finally {
            auths.delete(id);
          }
        };
      }
      return source as Source;
    },

    abortAll(reason) {
      const error = reason instanceof Error ? reason : new Error(reason);
      streams.forEach((_s, pullId) =>
        push(pullId, {
          kind: 'error',
          error: error.message,
          code: (error as Error & { code?: string }).code,
          name: error.name,
        }),
      );
      auths.clear();
    },

    bind,
    unbind,
    dispose() {
      if (bound) unbind(bound);
    },
  };
  if (fixedEndpoint) bind(fixedEndpoint);
  return set;
}
