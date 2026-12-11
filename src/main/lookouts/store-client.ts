/**
 * The async face of the lookout store for main-process code (the service and
 * the runner). The connection lives in the DB worker, so each call is the one
 * procedure `lookouts.store` with `{ method, args }`; where the connection is
 * in this process (tests, the stdio server) the same methods run directly.
 * Same shape as `pass-client.ts`: errors cross the worker boundary as
 * `{ ok: false, error: { name, message } }`, and a `SyncReadOnly` is rebuilt on
 * this side so callers can recognise it.
 *
 * Only the methods named in `METHODS` can be called, whatever the caller sends.
 */
import type { AppDb } from '../db/app-db';
import { SyncReadOnly } from '../core/sync/role';
import { createLookoutStore, type LookoutStore } from './store';

const METHODS = [
  'saveDraft',
  'activateDraft',
  'manage',
  'overview',
  'detail',
  'items',
  'counts',
  'versions',
  'firingAttentionIds',
  'due',
  'activeSources',
  'earliestDue',
  'markDue',
  'expireEnded',
  'recordRun',
  'prune',
] as const;

export type LookoutStoreMethod = (typeof METHODS)[number];

export type LookoutStoreClient = {
  [K in LookoutStoreMethod]: (
    ...args: Parameters<LookoutStore[K]>
  ) => Promise<ReturnType<LookoutStore[K]>>;
};

export type StoreEnvelope =
  | { ok: true; value: unknown }
  | { ok: false; error: { name: string; message: string } };

const isMethod = (m: unknown): m is LookoutStoreMethod =>
  typeof m === 'string' && (METHODS as readonly string[]).includes(m);

const failure = (e: unknown): StoreEnvelope => ({
  ok: false,
  error: {
    name: e instanceof Error ? e.name : 'Error',
    message: e instanceof Error ? e.message : String(e),
  },
});

/** Runs one allowed method; a failure travels as data. */
function call(store: LookoutStore, request: unknown): StoreEnvelope {
  try {
    const r = request as { method?: unknown; args?: unknown } | null;
    if (!isMethod(r?.method)) {
      throw new Error(`lookouts.store: no such method: ${String(r?.method)}`);
    }
    const args = Array.isArray(r?.args) ? (r?.args as unknown[]) : [];
    const run = store[r.method] as (...a: unknown[]) => unknown;
    return { ok: true, value: run.apply(store, args) };
  } catch (e) {
    return failure(e);
  }
}

/** The procedure the DB worker registers. */
export function lookoutStoreProcs(
  store: LookoutStore,
): Record<string, (args: unknown) => StoreEnvelope> {
  return { 'lookouts.store': (args) => call(store, args) };
}

function rebuild(error: { name: string; message: string }): Error {
  if (error.name === 'SyncReadOnly') {
    const e = new SyncReadOnly('lookouts');
    e.message = error.message;
    return e;
  }
  const e = new Error(error.message);
  e.name = error.name;
  return e;
}

export function createLookoutStoreClient(
  db: Pick<AppDb, '_conn' | 'proc'>,
  opts: { readOnly?(): boolean; now?(): number } = {},
): LookoutStoreClient {
  const local = db._conn
    ? createLookoutStore(db._conn, {
        readOnly: opts.readOnly ?? (() => false),
        now: opts.now ?? Date.now,
      })
    : null;
  const invoke = async (method: LookoutStoreMethod, args: unknown[]) => {
    const reply = local
      ? call(local, { method, args })
      : ((await db.proc!('lookouts.store', { method, args })) as StoreEnvelope);
    if (!reply.ok) throw rebuild(reply.error);
    return reply.value;
  };
  const client = {} as Record<string, unknown>;
  for (const m of METHODS) {
    client[m] = (...args: unknown[]) => invoke(m, args);
  }
  return client as LookoutStoreClient;
}
