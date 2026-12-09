import { Worker } from 'node:worker_threads';
import Database from 'better-sqlite3';
import type { AppDb } from './app-db';
import { createDbClient, type DbClient } from './bridge';
import type { PluginDbRequest } from './plugin-operations';

/** Bounded crash-loop protection: give up after this many respawns inside a
 *  rolling window rather than retrying forever against, say, a corrupt DB
 *  file. Each *attempt* (including a respawn whose handshake itself fails
 *  before reaching 'ready') consumes one slot. */
const MAX_RESTARTS = 3;
const RESTART_WINDOW_MS = 60_000;
/** Small delay between attempts so a rapid crash-loop doesn't hot-spin. */
const RESTART_BACKOFF_MS = 250;

/** Caller can retry — the worker is being respawned after a crash. Since
 *  guard() now PARKS new requests during a respawn instead of rejecting them,
 *  this code no longer reaches callers; it is kept for compatibility and
 *  classified as transient below. */
export const DB_WORKER_RESTARTING = 'DB_WORKER_RESTARTING';
/** Caller can retry — this request was in flight when the worker crashed.
 *  SQLite transactions are atomic, so nothing was half-committed; a retry
 *  after the respawn window re-runs it cleanly. */
export const DB_WORKER_CRASHED = 'DB_WORKER_CRASHED';
/** Terminal — crash-loop protection gave up; this AppDb is dead forever. */
export const DB_WORKER_DEAD = 'DB_WORKER_DEAD';

/** True for store errors an infinite consumer (feed tail, projection, pull
 *  loop) should treat as "the DB worker hiccuped — back off and resume from
 *  the durable cursor" rather than as a reason to die. DB_WORKER_DEAD is
 *  deliberately NOT transient. */
export function isDbWorkerTransientError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return code === DB_WORKER_CRASHED || code === DB_WORKER_RESTARTING;
}

function taggedError(message: string, code: string): Error & { code: string } {
  const err = new Error(message) as Error & { code: string };
  err.code = code;
  return err;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface OpenDbInWorkerOptions {
  /** Extra execArgv passed to every `Worker` spawn (initial + respawns). The
   *  production bundle needs none — this exists so tests can run the TS
   *  worker entry (or a test fixture) under ts-node, mirroring the spawn in
   *  db-worker.test.ts. */
  execArgv?: string[];
  /** `'read'`: the worker opens a query-only connection and serves only the
   *  `read` procedure (worker-entry.ts); no migrations. Default `'write'`. */
  role?: 'write' | 'read' | 'sync';
  /** Page cache for the read role, in KiB. */
  cacheKiB?: number;
  /** Host-validated legacy sources keyed by immutable plugin id. This map is
   * worker startup data; plugin requests select an id only and cannot provide
   * filesystem paths. */
  pluginSources?: Readonly<Record<string, string>>;
}

/** Spawn `workerFile` and wait for its ready/open-error handshake. Used both
 *  for the initial open and every respawn attempt, so a fixture crashing
 *  before 'ready' is treated identically to a bundled worker failing to open
 *  the DB file. */
let sqliteHeld = false;
/** Keeps better-sqlite3's native library loaded for the life of the process.
 *  Call it on the thread that starts a DB worker, before the worker starts.
 *
 *  A worker thread that is the only one to have loaded the library unloads it
 *  when it exits. better-sqlite3 wraps databases and statements with
 *  node::ObjectWrap, and on Node 24 the wrappers still waiting to be
 *  collected are finalized during the thread's teardown, after the unload:
 *  the finalizer is code that is gone, and the whole process dies with
 *  SIGSEGV. One in-memory database opened and closed here loads the library
 *  on this thread as well, so a worker's exit never unloads it. */
export function holdSqliteLoaded(): void {
  if (sqliteHeld) return;
  sqliteHeld = true;
  try {
    new Database(':memory:').close();
  } catch {
    // nothing to hold on a host where it cannot load here; the worker says why
    sqliteHeld = false;
  }
}

function spawnWorker(
  dbPath: string,
  workerFile: string,
  opts: OpenDbInWorkerOptions,
): { worker: Worker; ready: Promise<void> } {
  holdSqliteLoaded();
  const worker = new Worker(workerFile, {
    workerData: {
      dbPath,
      pluginSources: opts.pluginSources,
      role: opts.role,
      cacheKiB: opts.cacheKiB,
    },
    execArgv: opts.execArgv,
  });

  const ready = new Promise<void>((resolve, reject) => {
    const onMessage = (m: unknown) => {
      const msg = m as { t?: string; message?: string };
      if (msg?.t === 'ready') {
        cleanup();
        resolve();
      } else if (msg?.t === 'open-error') {
        cleanup();
        reject(new Error(`db worker failed to open: ${msg.message}`));
        void worker.terminate();
      }
    };
    const onError = (e: Error) => {
      cleanup();
      reject(e);
    };
    const onExit = (code: number) => {
      cleanup();
      reject(new Error(`db worker exited before ready (code ${code})`));
    };
    function cleanup() {
      worker.off('message', onMessage);
      worker.off('error', onError);
      worker.off('exit', onExit);
    }
    worker.on('message', onMessage);
    worker.on('error', onError);
    worker.on('exit', onExit);
  });

  return { worker, ready };
}

/**
 * Open the corpus database inside a worker thread and return an AppDb whose
 * calls are RPCs to it. Every better-sqlite3 operation is synchronous; hosting
 * the connection off-thread is what keeps multi-ms statements (checkpoint,
 * VACUUM, cold queries, giant transactions) from freezing the UI event loop.
 *
 * `workerFile` is the bundled worker entry emitted next to the main bundle
 * (webpack entry `dbWorker`); migrations run inside the worker before `ready`.
 *
 * A worker that dies unexpectedly (crash, `error`, or a `messageerror` that
 * can't be mapped back to a pending request) is respawned in place: every
 * in-flight request is rejected (SQLite transactions are atomic, so a killed
 * worker can never have half-committed one), a fresh worker re-opens the same
 * `dbPath` and re-registers its host procedures (worker-entry builds those at
 * startup, so nothing on the main side needs replaying), and requests resume
 * being served through the SAME returned AppDb — callers never see a new
 * object. In-flight requests reject with a `DB_WORKER_CRASHED`-coded error so
 * callers can tell a retryable crash from a SQL error; requests that arrive
 * while the respawn is in flight are PARKED until it settles (then served by
 * the fresh worker, or rejected with `DB_WORKER_DEAD` if the supervisor gave
 * up) — so the respawn window is invisible to well-behaved callers instead of
 * a burst of rejections. A deliberate `close()` never respawns.
 * Repeated crashes (more than `MAX_RESTARTS` within `RESTART_WINDOW_MS`) give
 * up: the AppDb becomes permanently dead (`DB_WORKER_DEAD`), exactly like the
 * old unconditional `_markDead` behavior, and the failure is logged loudly.
 *
 * `close()` terminates and awaits the LIVE worker, so once it resolves that
 * worker has released its handles. Workers detached by `setAside()` are only
 * told to terminate, not awaited (and are unref'd, so they do not keep the event
 * loop alive): one that is inside a native SQLite statement releases its
 * connection only when that statement returns. At process exit Node still joins
 * a thread that is inside a native call, so exit waits for that statement
 * unless the host force-exits; that limit is the same as with the single reader
 * stuck in the same statement before set-aside existed. This is the one place
 * where "closed" does not mean "every handle released".
 */
export async function openDbInWorker(
  dbPath: string,
  workerFile: string,
  opts: OpenDbInWorkerOptions = {},
): Promise<AppDb> {
  const first = spawnWorker(dbPath, workerFile, opts);
  await first.ready;

  let { worker } = first;
  let client: DbClient = createDbClient(worker);
  const sourceRegistrations = new Map<
    string,
    {
      legacyPath: string;
      descriptor: import('@main/platform/database-descriptor').PluginDatabaseDescriptor;
    }
  >();
  const respawnListeners = new Set<() => void>();
  const deadListeners = new Set<() => void>();
  let intentionalClose = false;
  let closePromise: Promise<void> | undefined;
  let permanentlyDead: (Error & { code: string }) | null = null;
  let respawning = false;
  /** Timestamps (ms) of restart attempts still inside the rolling window. */
  const restarts: number[] = [];

  /** Workers detached by setAside(), with the client that still owns their
   *  pending requests. Their death marks only that client dead. */
  const detached = new Map<Worker, DbClient>();
  /** True from setAside() until the fresh worker's client is installed:
   *  `client` still points at the detached client, which close() must not
   *  talk to (its worker may be blocked inside a statement). */
  let clientDetached = false;

  function attachDeathHandlers(w: Worker): void {
    let handled = false;
    const onDeath = (err: Error) => {
      if (handled) return;
      handled = true;
      const detachedClient = detached.get(w);
      if (detachedClient) {
        // A set-aside worker: its death is its own business. Reject only its
        // pending requests; never respawn and never touch the live client.
        detached.delete(w);
        void w.terminate().catch(() => {});
        detachedClient._markDead(err);
        return;
      }
      // messageerror/error leave the worker alive (only `exit` guarantees
      // termination) — kill it explicitly so a respawn never leaves two
      // workers contending over the same WAL file.
      void w.terminate().catch(() => {});
      handleDeath(err);
    };
    w.on('error', (e) => onDeath(new Error(`db worker error: ${e.message}`)));
    w.on('messageerror', (e) =>
      onDeath(new Error(`db worker message error: ${String(e)}`)),
    );
    w.on('exit', (code) => {
      // Even the clean exit(0) of an intentional close() marks the client
      // dead (matching the pre-supervisor behavior): `request()` only
      // short-circuits on `dead`, so skipping _markDead here would let a
      // request racing the shutdown post into a terminated worker and hang
      // forever. handleDeath still never respawns once intentionalClose is
      // set — dead-without-respawn IS the correct closed terminal state.
      onDeath(new Error(`db worker exited (code ${code})`));
    });
  }

  function handleDeath(err: Error): void {
    // Always mark the dying client dead — even on an intentional close, this
    // is what makes any request racing the shutdown reject promptly instead
    // of hanging forever waiting on a worker that will never reply (the
    // bridge only short-circuits pending/future requests once `dead` is set;
    // `closed` alone does not stop `request()` from posting into the void).
    // A crash death is tagged DB_WORKER_CRASHED so in-flight callers can
    // classify it as retryable; a deliberate close stays untagged (retrying
    // into a closed AppDb is never useful).
    const isCrash = !intentionalClose && !permanentlyDead;
    client._markDead(
      isCrash ? taggedError(err.message, DB_WORKER_CRASHED) : err,
    );
    if (!isCrash) return; // no respawn
    void respawn();
  }

  async function respawn(free = false): Promise<void> {
    if (respawning || permanentlyDead || intentionalClose) return;
    respawning = true;
    let settle!: () => void;
    respawnSettled = new Promise<void>((resolve) => {
      settle = resolve;
    });
    try {
      // A deliberate set-aside is not a crash: its first attempt neither
      // counts toward the crash-loop window nor waits out the backoff.
      let freeAttempt = free;
      for (;;) {
        const isFree = freeAttempt;
        freeAttempt = false;
        const now = Date.now();
        while (restarts.length && now - restarts[0] > RESTART_WINDOW_MS) {
          restarts.shift();
        }
        if (!isFree && restarts.length >= MAX_RESTARTS) {
          permanentlyDead = taggedError(
            `db worker crash-looped (${MAX_RESTARTS} restarts within ${RESTART_WINDOW_MS}ms) — giving up, corpus DB is permanently unavailable`,
            DB_WORKER_DEAD,
          );
          // eslint-disable-next-line no-console
          console.error('[db worker]', permanentlyDead.message);
          for (const listener of [...deadListeners]) listener();
          return;
        }
        if (!isFree) restarts.push(now);

        if (!isFree && RESTART_BACKOFF_MS > 0) await sleep(RESTART_BACKOFF_MS);
        if (intentionalClose) return; // close() arrived while backing off

        try {
          const attempt = spawnWorker(dbPath, workerFile, opts);
          await attempt.ready;
          if (intentionalClose) {
            // close() arrived while the respawn was in flight — discard it.
            // AWAIT the terminate (not fire-and-forget) so close()'s
            // `await respawnSettled` guarantees this fresh worker — which has
            // already opened the DB and run migrations — has released its
            // SQLite/WAL handles before close() resolves. Otherwise a caller
            // that deletes the data dir right after close() (e.g. a test
            // afterEach) can race a live WAL handle (EBUSY/EPERM on Windows).
            await attempt.worker.terminate().catch(() => {});
            return;
          }
          const nextClient = createDbClient(attempt.worker);
          for (const [pluginId, registration] of sourceRegistrations) {
            await nextClient.plugin?.({
              op: 'register-source',
              pluginId,
              legacyPath: registration.legacyPath,
              descriptor: registration.descriptor,
            });
          }
          worker = attempt.worker;
          client = nextClient;
          clientDetached = false;
          attachDeathHandlers(worker);
          queueMicrotask(() => {
            if (!intentionalClose && !permanentlyDead)
              for (const listener of respawnListeners) listener();
          });
          return; // respawn succeeded — back in service
        } catch (e) {
          // eslint-disable-next-line no-console
          console.error(
            '[db worker] respawn attempt failed, retrying',
            e instanceof Error ? e.message : e,
          );
          // loop: another attempt, still bounded by the rolling window above
        }
      }
    } finally {
      respawning = false;
      settle();
    }
  }

  attachDeathHandlers(worker);

  function setAside(): { retire(): void; exited: Promise<void> } | null {
    if (respawning || permanentlyDead || intentionalClose) return null;
    const old = worker;
    const oldClient = client;
    if (!oldClient.isOpen()) return null;
    const exited = new Promise<void>((resolve) => {
      old.once('exit', () => resolve());
    });
    detached.set(old, oldClient);
    clientDetached = true;
    // Do not keep the event loop alive for a thread that may sit inside a
    // native statement we cannot interrupt. (This does not make process exit
    // skip that thread: Node's teardown still joins it.)
    old.unref();
    let retired = false;
    // Starts synchronously: `respawning` is set before the first await, so
    // calls made from here on park until the fresh worker is ready.
    void respawn(true);
    return {
      retire() {
        if (retired) return;
        retired = true;
        void old.terminate().catch(() => {});
        // terminate() ref()s the worker's port again: unref after it.
        old.unref();
      },
      exited,
    };
  }

  /** Resolves when no respawn is in flight. Reassigned at every respawn()
   *  entry (synchronously — handleDeath → respawn() runs in one turn, so a
   *  caller can never observe the death without also seeing the pending
   *  promise) and resolved in its finally, win or lose. */
  let respawnSettled: Promise<void> = Promise.resolve();

  function guard<T>(
    fn: (c: DbClient) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (permanentlyDead) return Promise.reject(permanentlyDead);
    // A close() that landed inside a crash-respawn window leaves the old
    // client marked dead with a transient DB_WORKER_CRASHED code (the respawn
    // abandons without ever re-marking it). Reject deliberately-closed
    // requests with a NON-transient error instead, so a retry-aware consumer
    // stops rather than spinning FEED_RETRY_MAX times against a closed AppDb.
    if (intentionalClose) return Promise.reject(new Error('db worker closed'));
    if (!respawning) return fn(client);
    // Park until the respawn settles: served by the fresh worker on success,
    // rejected DB_WORKER_DEAD if the crash-loop breaker gave up.
    if (signal?.aborted)
      return Promise.reject(
        taggedError('database operation cancelled', 'DB_OPERATION_CANCELLED'),
      );
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const cancel = () => {
        if (settled) return;
        settled = true;
        reject(
          taggedError('database operation cancelled', 'DB_OPERATION_CANCELLED'),
        );
      };
      signal?.addEventListener('abort', cancel, { once: true });
      respawnSettled.then(
        () => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener('abort', cancel);
          if (permanentlyDead) reject(permanentlyDead);
          else if (intentionalClose) reject(new Error('db worker closed'));
          else fn(client).then(resolve, reject);
        },
        (error) => {
          if (settled) return;
          settled = true;
          signal?.removeEventListener('abort', cancel);
          reject(error);
        },
      );
    });
  }

  return {
    exec: (sql) => guard((c) => c.exec(sql)),
    all: (sql, params) => guard((c) => c.all(sql, params)),
    run: (sql, params) => guard((c) => c.run(sql, params)),
    batch: (steps) => guard((c) => c.batch(steps)),
    proc: (name, args) => guard((c) => c.proc!(name, args)),
    plugin: (request: PluginDbRequest, options?: { signal?: AbortSignal }) =>
      guard((c) => c.plugin!(request, options), options?.signal),
    registerPluginSource: async (pluginId, legacyPath, descriptor) => {
      sourceRegistrations.set(pluginId, { legacyPath, descriptor });
      return guard((c) =>
        c.plugin!({
          op: 'register-source',
          pluginId,
          legacyPath,
          descriptor,
        }),
      );
    },
    backup: async (destination) => {
      await guard((c) => c.backup!(destination));
    },
    onWorkerRespawn(listener) {
      respawnListeners.add(listener);
      return () => respawnListeners.delete(listener);
    },
    isOpen: () => !permanentlyDead && !respawning && client.isOpen(),
    isDead: () => permanentlyDead !== null,
    onWorkerDead(listener) {
      deadListeners.add(listener);
      return () => deadListeners.delete(listener);
    },
    setAside,
    close: async () => {
      if (closePromise) return closePromise;
      closePromise = (async () => {
        intentionalClose = true;
        // Detached workers are terminated without waiting: one inside a
        // native statement ends when the statement returns, and must not hold
        // close() or the event loop; process exit itself still waits for it.
        for (const w of detached.keys()) {
          void w.terminate().catch(() => {});
          // terminate() ref()s the worker's port again: unref after it.
          w.unref();
        }
        try {
          if (!clientDetached) await client.close();
        } finally {
          if (!clientDetached) await worker.terminate();
          // A crash-respawn racing this close may have spawned a fresh worker
          // that opened the DB before it observed intentionalClose; that path
          // terminates it, but await the respawn so no worker still holds the
          // SQLite/WAL handles once close() resolves. Resolved (Promise.resolve)
          // on the common no-crash path, so this is free there.
          await respawnSettled;
        }
      })();
      return closePromise;
    },
  };
}
