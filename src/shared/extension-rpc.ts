/**
 * Wire protocol between the main process and an extension host child
 * (utilityProcess in prod, child_process.fork in tests). Shared by both
 * sides; contracts.ts stays type-only, so the runtime version constant
 * lives here.
 *
 * Direction of `call`: host-surface calls originate child→main (ns = a Cap,
 * 'base', or the 'auth'/'session' callback namespaces); source/tool/send/
 * draft/ui invocations originate main→child (ns 'source' | 'tool' | 'send' |
 * 'draft' | 'ui' | 'lookout'). 'lookout' (2.26.0): `method` is the block name,
 * args[0] the poll input (plain JSON), the reply the poll answer.
 * 'draft' (2.15.0): `method` is the source id, args[0] the
 * DraftMirror op, the rest its arguments with the SenderContext last.
 * 'calendar' (2.16.0) has the same shape for a CalendarWriter: `method` is
 * the source id, args[0] the op ('listCalendars' | 'createEvent' |
 * 'updateEvent' (2.21.0)), the rest
 * its arguments with the SenderContext last.
 * Replies mirror the call's id. Everything else is a one-way notification.
 *
 * 'ui' (B1, host-owned renderer eventing) mirrors 'tool': `method` is the
 * NAME a child previously registered via `host.ui.handle(name, fn)`, args[0]
 * is the renderer's payload, and the reply is `fn`'s return value — exactly
 * `callTool`'s shape, just dispatched against a dynamically-registered
 * handler map instead of the static `Contributions.tools` list.
 */
import type {
  Cap,
  DocumentInput,
  EventMeta,
  ExternalRef,
  PullPhase,
  SourceDescriptor,
} from './contracts';
import type { FileChange } from './plugin-files';
import type { WireErrorCode } from './source-errors';
import type { LookoutBlockDecl, LookoutRecipeDecl } from './lookout-blocks';

export const PLATFORM_API_VERSION = '2.26.0';

/** One upstream item after mapping in the child. Keep document families
 *  together and keep a slot even for filtered or malformed items. */
export type WireItem =
  | DocumentInput
  | DocumentInput[]
  | null
  | 'mapping-failed';

/** The generic source item type never crosses the wire. */
export interface WireBatch {
  phase: PullPhase;
  items: WireItem[];
  deletions?: ExternalRef[];
  cursor: unknown;
  estimateTotal?: number;
  recount?: true;
}

export interface ToolDescriptor {
  name: string;
  description: string;
  inputSchema: unknown;
  tier?: 'standard' | 'powerful';
  overview?: boolean;
}

/** Serializable summary of what activate() returned; the callable objects
 *  stay in the child, main registers proxies. */
export interface Contributions {
  sources: Array<{
    descriptor: SourceDescriptor;
    hasFetchBytes: boolean;
    hasReconcile: boolean;
    /** A4: `source-proxy.makeSource` attaches optional methods ONLY behind
     *  these flags (`source-proxy.ts:261` fetchBytes, `:282` reconcile), so a
     *  capability absent here can never be true on a proxied source no matter
     *  what the connector implements.
     *
     *  NOT the same field as `SourceDescriptor.hasReauthenticate` (C-9),
     *  which is optional, renderer-facing, and stamped by Task 7 in
     *  `src/main/core/boot.ts:118`. This one is required and rides the
     *  extension-RPC wire only. */
    hasManageFolders: boolean;
    hasReauthenticate: boolean;
    /** Owner-channel listing (platform 2.7.0). Optional on the wire: a
     *  child built against an older host never sends it. */
    hasListAddressedTo?: boolean;
    /** Owner-mail attachment bytes (platform 2.14.0). Optional on the wire
     *  for the same reason as hasListAddressedTo. */
    hasFetchAddressedAttachment?: boolean;
    /** Multi-device sync: the connector moves a login into the vault before
     *  it is copied (platform 2.18.0). Optional on the wire like the two above. */
    hasPrepareExport?: boolean;
  }>;
  tools: ToolDescriptor[];
  /** Source ids this extension provides a Sender for (declared AND returned
   *  from activate) — [] when none. */
  senders: string[];
  /** Of those, the ones whose Sender keeps provider drafts (2.15.0).
   *  Optional on the wire: an older child never sends it. */
  drafts?: string[];
  /** Source ids this extension provides a CalendarWriter for (2.16.0).
   *  Optional on the wire: an older child never sends it. */
  calendarWriters?: string[];
  /** Lookout source blocks by name, with the description each declared
   *  (platform 2.26.0). The poll functions stay in the child. Optional on
   *  the wire: an older child never sends it. */
  lookoutBlocks?: Array<{ name: string; decl: Omit<LookoutBlockDecl, 'id'> }>;
  lookoutRecipes?: Array<{
    name: string;
    decl: Omit<LookoutRecipeDecl, 'id'>;
  }>;
  /** Lookout blocks and recipes the child left out because they were
   *  malformed, with the reason; the platform warns for each. */
  lookoutSkipped?: Array<{
    kind: 'block' | 'recipe';
    name: string;
    reason: string;
  }>;
  /** How many more were skipped beyond the 100 listed in `lookoutSkipped`. */
  lookoutSkippedMore?: number;
}

export interface ExtensionBootstrap {
  kind: 'bootstrap';
  v: 1;
  extensionId: string;
  entryAbsPath: string;
  dataDir: string;
  caps: Cap[];
  /** The power rule holds as the host starts (`host.jobs`). */
  parked?: boolean;
}

export type MainToChild =
  | ExtensionBootstrap
  | {
      kind: 'call';
      id: number;
      ns: 'source' | 'tool' | 'send' | 'draft' | 'calendar' | 'ui' | 'lookout';
      method: string;
      args: unknown[];
      deadline?: number;
      transactionId?: string;
      transactionBoundary?: boolean;
    }
  | { kind: 'cancel'; id: number }
  | {
      kind: 'reply';
      id: number;
      ok: boolean;
      value?: unknown;
      error?: string;
      /** Same taxonomy code the `src-error` notify carries (see below), on
       *  the call/reply leg — a rejected main-side handler (e.g. a
       *  session.credentials() whose refresher threw SourceAuthError) keeps
       *  its classification across the boundary. Both directions declare it:
       *  ONE endpoint implementation (transport.ts) serves both. */
      code?: WireErrorCode;
      /** The rejecting error's `Error.name` (e.g. 'LaneClosedError',
       *  'ModelChangedError') — class identity does not survive the fork,
       *  so a caller on the other side discriminates by `name`, never
       *  `instanceof` (see e.g. `ModelChangedError`'s own doc comment in
       *  contracts.ts). Only set when the rejection was a real `Error`. */
      errorName?: string;
      /** A small allow-listed set of the rejecting error's own enumerable
       *  fields (transport.ts's `ERROR_FIELD_ALLOWLIST`), reattached onto
       *  the reconstructed `Error` on the receiving end — e.g.
       *  `ModelChangedError`'s `{ expected, actual, modelId, source }`.
       *  `LaneClosedError` carries no extra fields, so this stays absent
       *  for it. Plain data only: no class instances, no functions. */
      errorFields?: Record<string, unknown>;
    }
  | { kind: 'event'; name: string; payload: unknown; meta: EventMeta }
  | { kind: 'file-change'; watchId: number; event: FileChange }
  | { kind: 'src-next'; pullId: number }
  | { kind: 'src-abort'; pullId: number }
  | { kind: 'deactivate' };

export type ChildToMain =
  | { kind: 'ready' }
  | { kind: 'activated'; contributions: Contributions }
  | { kind: 'errored'; error: string }
  | {
      kind: 'call';
      id: number;
      ns: string;
      method: string;
      args: unknown[];
      deadline?: number;
      transactionId?: string;
      transactionBoundary?: boolean;
    }
  | { kind: 'cancel'; id: number }
  | {
      kind: 'reply';
      id: number;
      ok: boolean;
      value?: unknown;
      error?: string;
      /** See MainToChild's reply variant — symmetric by construction. */
      code?: WireErrorCode;
      /** See MainToChild's reply variant — symmetric by construction. */
      errorName?: string;
      /** See MainToChild's reply variant — symmetric by construction. */
      errorFields?: Record<string, unknown>;
    }
  | { kind: 'src-batch'; pullId: number; batch: WireBatch }
  | { kind: 'src-refs'; pullId: number; refs: ExternalRef[] }
  | { kind: 'src-done'; pullId: number }
  /** Preserve source and capability failures across the process boundary.
   *  Main rehydrates a plain Error so proxied sources classify like bundled
   *  ones (e.g. 'auth' → status 'needsReauth', no retries). */
  | {
      kind: 'src-error';
      pullId: number;
      error: string;
      code?: WireErrorCode;
      name?: 'AbortError';
    };
