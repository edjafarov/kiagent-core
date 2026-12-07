/**
 * Per-extension process supervisor: fork → handshake → activate → register
 * proxies; on crash, clean teardown + restart behind a 3-in-60s breaker
 * (spec §3.3). Everything is written against HostTransport so jest drives
 * it over the in-memory pair with the real child runtime in-process.
 *
 * Incarnation ownership (race-condition fix): each spawn() call is one
 * "incarnation" of the extension process. Exactly one thing settles an
 * incarnation's outcome — either its transport.onExit handler (crash
 * restart, breaker give-up, or stop-completion) or its own handshake
 * try/catch (a genuine, non-crash failure) — never both. The `exited` flag
 * (local to each spawn() closure) is the arbiter: once the exit handler has
 * run for an incarnation, that incarnation's catch block becomes a no-op
 * for shared state and status emission — it can never null out a newer
 * `current` or fire a stale `errored` after that incarnation has already
 * been superseded. A pending handshake wait (waitNotify) is force-rejected
 * the instant its incarnation exits via a registered abort callback, so it
 * never dangles until its own timeout (and its timer is always cleared).
 * start() itself is decoupled from any single spawn() call's promise: a
 * first-settle-wins resolver pair lets ANY incarnation (initial or
 * crash-respawned) resolve it by activating, so an early crash can never
 * fail start() out from under a respawn that goes on to activate.
 *
 * Handshake timeouts (no 'ready' or no 'activated' in time) are not crashes
 * and not the extension's own error: a child starved of CPU — every
 * extension boots at once, on a slow machine — misses them while healthy.
 * Such an incarnation is killed and respawned after a backoff (10s, 30s,
 * 90s, … capped at 30min — see handshakeRetryDelayMs), staying 'activating'
 * meanwhile. start() settles as soon as the retry is scheduled, so boot never
 * waits out a backoff. An error the child reports is never retried.
 */
import type {
  Cap,
  CalendarWriterOp,
  DraftMirrorOp,
  EventMeta,
  ExtensionStatus,
  SendIntent,
  SendResult,
  SenderContext,
  Source,
  SyncRoleWire,
} from '@shared/contracts';
import { LONE_ROLE } from '@shared/contracts';
import type { Contributions, MainToChild } from '@shared/extension-rpc';
import type { FileChange } from '@shared/plugin-files';
import type { LogSink } from '@main/core/engine/engine';
import type { DbOwner } from '@main/db/coordinator';
import { randomUUID } from 'node:crypto';

import { createHostRouter } from './host-router';
import type { Surfaces } from './host-surfaces';
import { createSourceProxySet } from './source-proxy';
import {
  createRpcEndpoint,
  type HostTransport,
  type RpcCallOptions,
} from './transport';

const CRASH_LOOP_MAX = 3;
const CRASH_LOOP_WINDOW_MS = 60_000;
// Covers process start AND loading the extension's bundle, contended with
// every other extension booting in parallel.
const READY_TIMEOUT_MS = 30_000;
const HANDSHAKE_RETRY_FIRST_MS = 10_000;
const HANDSHAKE_RETRY_FACTOR = 3;
const HANDSHAKE_RETRY_MAX_MS = 30 * 60_000;

/** #137: a wake gives up (callers get 'extension is not running') after this. */
const WAKE_TIMEOUT_MS = 60_000;
/** #137: child→main calls that pin the incarnation (it must keep running). */
const PIN_CALLS: ReadonlySet<string> = new Set(['events.on', 'files.watch']);

/** Order-insensitive deep compare of two wire Contributions payloads (plain
 *  JSON data: descriptors, flags, tool schemas, sender ids). */
export function sameContributions(a: Contributions, b: Contributions): boolean {
  const stable = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(stable)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v as Record<string, unknown>)
              .sort()
              .map((k) => [k, stable((v as Record<string, unknown>)[k])]),
          )
        : v;
  return JSON.stringify(stable(a)) === JSON.stringify(stable(b));
}

/** Delay before respawn attempt `attempt` (1-based) after a handshake
 *  timeout: 10s, 30s, 90s, … tripling, capped at 30 minutes. */
export function handshakeRetryDelayMs(attempt: number): number {
  return Math.min(
    HANDSHAKE_RETRY_FIRST_MS * HANDSHAKE_RETRY_FACTOR ** (attempt - 1),
    HANDSHAKE_RETRY_MAX_MS,
  );
}

class HandshakeTimeout extends Error {}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** `code` on the errors that say the extension's process is gone: it exited,
 *  was stopped, or is not running. A call that fails with one never reached
 *  the extension's own code (or never got its answer). */
export const EXTENSION_GONE = 'EXTENSION_GONE';

export function isHostGone(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === EXTENSION_GONE || code === 'RPC_ABORTED';
}

function stopError(): Error & { code: string } {
  return Object.assign(new Error('operation aborted'), {
    name: 'AbortError',
    code: 'RPC_ABORTED',
  });
}

export interface HostDeps {
  extensionId: string;
  entryAbsPath: string;
  dataDir: string;
  caps: Cap[];
  transportFactory(): HostTransport;
  makeSurfaces(
    deliverEvent: (name: string, payload: unknown, meta: EventMeta) => void,
    context?: { owner: DbOwner; signal: AbortSignal },
    deliverFileChange?: (watchId: number, event: FileChange) => void,
  ):
    | {
        surfaces: Surfaces;
        close(): void | Promise<void>;
      }
    | Promise<{
        surfaces: Surfaces;
        close(): void | Promise<void>;
      }>;
  logSink: LogSink;
  /** The current leader fact for `host.role.get()`; absent = lone leader. */
  role?: () => SyncRoleWire;
  /** The power rule at the moment the host starts, for `host.jobs`; later
   *  changes arrive as the platform event `power.parked`. */
  power?: () => { parked: boolean };
  onStatus(status: ExtensionStatus, error?: string): void;
  registerContributions(
    c: Contributions,
    makeSource: (e: Contributions['sources'][number]) => Source,
  ): () => void;
  now?(): number;
  killAfterMs?: number;
  readyTimeoutMs?: number;
  activateTimeoutMs?: number;
  handshakeRetryDelayMs?(attempt: number): number;
  /** #137: idle soft stop. Absent → the host never goes dormant. */
  dormancy?: { idleMs: number; wakeTimeoutMs?: number };
  /** #137: true after a soft stop; false on wake or hard stop of a dormant host. */
  onDormant?(dormant: boolean): void;
}

interface Incarnation {
  endpoint: ReturnType<typeof createRpcEndpoint>;
  transport: HostTransport;
  cleanup(): Promise<void>;
  cleanupDone?: Promise<void>;
  owner: DbOwner;
}

export function createExtensionHost(deps: HostDeps): {
  start(): Promise<void>;
  stop(): Promise<void>;
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
  /** B1: invokes a name the extension registered via `host.ui.handle()`.
   *  Mirrors `callTool` exactly — same `current`-not-null guard, same
   *  single-argument call shape — just over the 'ui' namespace instead of
   *  'tool'. The caller (extension-platform.ts's `callUi`) is responsible
   *  for checking the ui-registry BEFORE calling this, so a name this
   *  incarnation never registered surfaces as the child's own "unknown ui
   *  handler" rejection, not a platform-level unknown-destination case. */
  callUi(
    name: string,
    payload: unknown,
    options?: Pick<RpcCallOptions, 'timeoutMs'>,
  ): Promise<unknown>;
  callSender(
    sourceId: string,
    intent: SendIntent,
    ctx: SenderContext,
  ): Promise<SendResult>;
  /** Asks one of the extension's lookout source blocks (2.26.0). `timeoutMs`
   *  rides as the call's deadline: past it the call is cancelled in the child
   *  and a late answer is dropped by the endpoint. */
  callLookoutBlock(
    name: string,
    input: unknown,
    options: { timeoutMs: number },
  ): Promise<unknown>;
  /** A DraftMirror op on the child's sender for `sourceId` (2.15.0); the
   *  ctx rides last, as on the contract. */
  callDraft(
    sourceId: string,
    op: DraftMirrorOp,
    args: unknown[],
    ctx: SenderContext,
  ): Promise<unknown>;
  /** A CalendarWriter op on the child's writer for `sourceId` (2.16.0);
   *  the ctx rides last, as on the contract. */
  callCalendar(
    sourceId: string,
    op: CalendarWriterOp,
    args: unknown[],
    ctx: SenderContext,
  ): Promise<unknown>;
  /** #137: resolves once the host is live, waking a dormant one; rejects
   *  'extension is not running' when stopped or after the wake bound. */
  ensureLive(): Promise<void>;
} {
  const now = deps.now ?? Date.now;
  const killAfterMs = deps.killAfterMs ?? 2000;
  const scope = `extension:${deps.extensionId}`;
  let stopping = false;
  let stopped = true;
  let current: Incarnation | null = null;
  const crashes: number[] = [];
  let pendingSpawn: Promise<void> | null = null;
  let pendingSpawnAbort: (() => void) | null = null;
  // Consecutive handshake timeouts since the last activation, and the
  // pending backoff respawn they scheduled.
  let handshakeTimeouts = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  // #137 dormancy. `phase` is only about dormancy: a stopped or crashed host
  // is 'live' with `current` null.
  type Phase = 'live' | 'sleeping' | 'dormant' | 'waking';
  let phase: Phase = 'live';
  let inFlight = 0;
  let pinned = false;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  /** The live registrations, kept across a soft stop and a wake. */
  let registration: {
    contributions: Contributions;
    dispose: () => void;
  } | null = null;
  const wakeWaiters = new Set<{
    resolve(): void;
    reject(e: Error): void;
    timer: ReturnType<typeof setTimeout>;
  }>();
  const notRunning = () =>
    Object.assign(new Error('extension is not running'), {
      code: EXTENSION_GONE,
    });

  function disposeRegistration(): void {
    const r = registration;
    registration = null;
    r?.dispose();
  }

  function clearIdle(): void {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
  }

  function armIdle(): void {
    clearIdle();
    if (!deps.dormancy || pinned || phase !== 'live' || inFlight > 0) return;
    if (!current || stopping || stopped) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      void sleep();
    }, deps.dormancy.idleMs);
    idleTimer.unref?.();
  }

  /** Marks one operation in flight; the returned function ends it. */
  function begin(): () => void {
    inFlight += 1;
    clearIdle();
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      inFlight -= 1;
      if (inFlight === 0) armIdle();
    };
  }

  function pin(reason: string): void {
    if (pinned) return;
    pinned = true;
    clearIdle();
    if (deps.dormancy)
      deps.logSink.log(scope, 'info', 'extension host pinned (stays running)', {
        reason,
      });
  }

  function settleWake(error: Error | null): void {
    for (const w of wakeWaiters) {
      clearTimeout(w.timer);
      if (error) w.reject(error);
      else w.resolve();
    }
    wakeWaiters.clear();
  }

  /** A wake that will not complete (error, crash loop): back to plain state. */
  function failWake(): void {
    if (phase === 'waking') {
      phase = 'live';
      deps.onDormant?.(false);
    }
    settleWake(notRunning());
  }

  /** Soft stop: the child goes, every registration stays. */
  async function sleep(): Promise<void> {
    const inc = current;
    if (!deps.dormancy || !inc || phase !== 'live' || pinned || inFlight > 0)
      return;
    if (stopping || stopped) return;
    phase = 'sleeping';
    const exited = new Promise<void>((resolve) => {
      inc.transport.onExit(() => resolve());
    });
    inc.endpoint.post({ kind: 'deactivate' } satisfies MainToChild);
    const timer = setTimeout(() => {
      deps.logSink.log(scope, 'warn', 'deactivate-overran-kill-backstop', {
        killAfterMs,
      });
      inc.transport.kill();
    }, killAfterMs);
    await exited;
    await inc.cleanupDone;
    clearTimeout(timer);
    if (phase !== 'sleeping') return; // stop() took over
    phase = 'dormant';
    deps.logSink.log(scope, 'info', 'extension host is dormant');
    deps.onDormant?.(true);
    // A call that arrived mid-teardown is waiting: wake straight away.
    if (wakeWaiters.size > 0) beginWake();
  }

  // ONE proxy set for the host's lifetime (#137): sources registered by an
  // earlier incarnation keep working across a soft stop and a wake.
  const proxySet = createSourceProxySet({
    ensureLive: () => ensureLive(),
    endpoint: () => {
      if (!current) throw notRunning();
      return current.endpoint;
    },
    begin,
  });

  function beginWake(): void {
    phase = 'waking';
    stopping = false;
    stopped = false;
    crashes.length = 0;
    handshakeTimeouts = 0;
    deps.logSink.log(scope, 'info', 'waking dormant extension host');
    launchSpawn();
  }

  /** #137: live → now; dormant → spawn and wait for 'activated' (shared,
   *  bounded); sleeping → after the stop finishes; stopped → reject. */
  function ensureLive(): Promise<void> {
    if (phase === 'live')
      return current ? Promise.resolve() : Promise.reject(notRunning());
    return new Promise<void>((resolve, reject) => {
      const w = {
        resolve,
        reject,
        timer: setTimeout(() => {
          wakeWaiters.delete(w);
          reject(notRunning());
        }, deps.dormancy?.wakeTimeoutMs ?? WAKE_TIMEOUT_MS),
      };
      w.timer.unref?.();
      wakeWaiters.add(w);
      if (phase === 'dormant') beginWake();
      // 'sleeping': sleep() wakes on its way out; 'waking': joins this spawn.
    });
  }

  async function callLive<T>(fn: (inc: Incarnation) => Promise<T>): Promise<T> {
    const end = begin();
    try {
      await ensureLive();
      const inc = current;
      if (!inc) throw notRunning();
      return await fn(inc);
    } finally {
      end();
    }
  }

  // First-settle-wins gate for the in-flight start() call. ANY incarnation
  // (initial or crash-respawned) resolves it by activating. Breaker
  // give-up, a live (non-exited) incarnation's genuine handshake failure,
  // or stop() arriving before activation reject it. Whichever fires first
  // wins — both refs are cleared together so later calls are no-ops.
  let startResolve: (() => void) | null = null;
  let startReject: ((e: Error) => void) | null = null;
  const resolveStart = () => {
    const r = startResolve;
    startResolve = null;
    startReject = null;
    r?.();
  };
  const rejectStart = (e: Error) => {
    const r = startReject;
    startResolve = null;
    startReject = null;
    r?.(e);
  };

  function waitNotify(
    endpoint: Incarnation['endpoint'],
    kinds: string[],
    timeoutMs: number,
    what: string,
    setAbort: (fn: ((e: Error) => void) | null) => void,
  ): Promise<{ kind: string } & Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        off();
        setAbort(null);
        reject(new HandshakeTimeout(`timed out waiting for ${what}`));
      }, timeoutMs);
      const off = endpoint.onNotify((m) => {
        if (!kinds.includes(m.kind)) return;
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        off();
        setAbort(null);
        resolve(m);
      });
      // Registered last so the exit handler can force this wait to settle
      // the instant this incarnation exits, instead of dangling until
      // `timer` fires (possibly long after a respawn has already won).
      setAbort((e) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        off();
        reject(e);
      });
    });
  }

  async function spawn(): Promise<void> {
    // A wake keeps the snapshot 'activated' + dormant until live again (#137).
    if (phase !== 'waking') deps.onStatus('activating');
    pinned = false;
    // Hoisted so the catch block (and the crash-handler closure below) can
    // reach them with appropriate null-safety even if setup itself threw
    // before some/all of them were assigned — see the try/catch note above:
    // the WHOLE body must be covered so a setup throw can never become an
    // unhandled rejection (spawn() must never reject).
    let transport: HostTransport | undefined;
    let endpoint: ReturnType<typeof createRpcEndpoint> | undefined;
    let offExit: (() => void) | null = null;
    let surfacesHandle: {
      surfaces: Surfaces;
      close(): void | Promise<void>;
    } | null = null;
    let exited = false;
    let abortPending: ((e: Error) => void) | null = null;
    let cleanup: (() => Promise<void>) | null = null;
    let incarnation: Incarnation | null = null;
    const lifecycle = new AbortController();
    const abortSpawn = () => {
      lifecycle.abort();
      transport?.kill();
    };
    pendingSpawnAbort = abortSpawn;
    const owner: DbOwner = {
      kind: 'plugin',
      extensionId: deps.extensionId,
      handle: `${deps.extensionId}:${randomUUID()}`,
      incarnation: Date.now(),
    };

    try {
      transport = deps.transportFactory();
      endpoint = createRpcEndpoint(transport);
      proxySet.bind(endpoint);
      let cleanupPromise: Promise<void> | undefined;
      cleanup = () => {
        cleanupPromise ??= (async () => {
          const teardownError = stopping
            ? stopError()
            : Object.assign(new Error('extension process exited'), {
                code: EXTENSION_GONE,
              });
          lifecycle.abort();
          proxySet.abortAll(teardownError);
          if (endpoint) proxySet.unbind(endpoint);
          // Unregister BEFORE the first await, so it runs synchronously
          // inside the exit handler, ahead of the crash respawn it launches.
          // Left behind a slow surfaces close, it would run after the
          // respawn registered: the first-registration-wins tool registry
          // would already have refused the respawn's tools, and this
          // disposer's by-id source/sender unregisters would delete the
          // respawn's re-registrations, leaving the extension 'activated'
          // with nothing registered. The disposer touches only the
          // source/sender/OAuth/tool registries and the bus (which isolates
          // subscriber throws); the surfaces close below depends on none of
          // them.
          // #137: kept across a soft stop and across a wake's handshake
          // retries — only a live incarnation's exit disposes.
          if (phase === 'live') disposeRegistration();
          await surfacesHandle?.close();
          endpoint?.dispose(teardownError);
          offExit?.();
          offExit = null;
        })();
        return cleanupPromise;
      };
      const onExit = (code: number | null) => {
        if (exited) return;
        exited = true;
        lifecycle.abort();
        abortPending?.(
          stopping ? stopError() : new Error('extension process exited'),
        );
        abortPending = null;
        const disposed = cleanup?.() ?? Promise.resolve();
        if (incarnation) incarnation.cleanupDone = disposed;
        if (current === incarnation) current = null;
        if (stopping || stopped || phase === 'sleeping') return;
        crashes.push(now());
        while (crashes.length > 0 && now() - crashes[0] > CRASH_LOOP_WINDOW_MS)
          crashes.shift();
        deps.logSink.log(
          scope,
          'warn',
          'extension process exited unexpectedly',
          { code },
        );
        if (crashes.length >= CRASH_LOOP_MAX) {
          stopped = true;
          const msg = `crash loop: ${CRASH_LOOP_MAX} crashes in ${CRASH_LOOP_WINDOW_MS / 1000}s`;
          deps.onStatus('errored', msg);
          rejectStart(new Error(msg));
          failWake();
          disposeRegistration();
          return;
        }
        launchSpawn();
      };
      offExit = transport.onExit(onExit);
      const preparedSurfaces = deps.makeSurfaces(
        (name, payload, meta) =>
          endpoint!.post({
            kind: 'event',
            name,
            payload,
            meta,
          } satisfies MainToChild),
        { owner, signal: lifecycle.signal },
        (watchId, event) =>
          endpoint!.post({ kind: 'file-change', watchId, event }),
      );
      surfacesHandle =
        preparedSurfaces instanceof Promise
          ? await preparedSurfaces
          : preparedSurfaces;
      if (exited) {
        await surfacesHandle.close();
        return;
      }
      const router = createHostRouter({
        extensionId: deps.extensionId,
        granted: new Set(deps.caps),
        surfaces: surfacesHandle!.surfaces,
        logSink: deps.logSink,
        role: deps.role ?? (() => LONE_ROLE),
      });
      endpoint.onCall((ns, method, args, context) => {
        // #137 runtime pins: a host that subscribes to events, publishes
        // attention or watches files must keep running.
        if (ns === 'attention' || PIN_CALLS.has(`${ns}.${method}`))
          pin(`${ns}.${method}`);
        return ns === 'auth' || ns === 'session'
          ? proxySet.handleCall(ns, method, args)
          : router.dispatch(ns, method, args, context);
      });

      incarnation = { endpoint, transport, cleanup, owner };
      current = incarnation;

      const readyOrError = waitNotify(
        endpoint,
        ['ready', 'errored'],
        deps.readyTimeoutMs ?? READY_TIMEOUT_MS,
        'ready',
        (fn) => {
          abortPending = fn;
        },
      );
      endpoint.post({
        kind: 'bootstrap',
        v: 1,
        extensionId: deps.extensionId,
        entryAbsPath: deps.entryAbsPath,
        dataDir: deps.dataDir,
        caps: deps.caps,
        parked: deps.power?.().parked ?? false,
      } satisfies MainToChild);
      const first = await readyOrError;
      if (first.kind === 'errored') throw new Error(String(first.error));
      const outcome = await waitNotify(
        endpoint,
        ['activated', 'errored'],
        deps.activateTimeoutMs ?? 30_000,
        'activation',
        (fn) => {
          abortPending = fn;
        },
      );
      if (outcome.kind === 'errored') throw new Error(String(outcome.error));
      if (stopping || stopped || exited) {
        // stop() landed mid-handshake and already owns this incarnation's
        // outcome (it rejected start() and will kill/await-exit this child
        // itself) — or this incarnation's own exit handler already ran.
        // Do NOT register contributions, emit 'activated', or resolve the
        // start gate; that would resurrect an outcome stop() already
        // settled. Just return — the transport's own exit/kill path (via
        // stop() or the exit handler above) performs cleanup.
        return;
      }
      const contributions = outcome.contributions as Contributions;
      if (
        !registration ||
        !sameContributions(registration.contributions, contributions)
      ) {
        disposeRegistration();
        registration = {
          contributions,
          dispose: deps.registerContributions(
            contributions,
            proxySet.makeSource,
          ),
        };
      }
      handshakeTimeouts = 0;
      if (phase === 'waking') {
        phase = 'live';
        deps.logSink.log(scope, 'info', 'dormant extension host is live again');
        deps.onDormant?.(false);
        settleWake(null);
      } else {
        deps.onStatus('activated');
      }
      resolveStart();
      armIdle();
    } catch (e) {
      if (exited) {
        // transport.onExit already fired for this incarnation and owns its
        // outcome (restart, breaker give-up, or stop-completion). This
        // catch only ran because the aborted wait rejected — it must not
        // touch shared state or emit a stale status.
        return;
      }
      // Genuine failure while this incarnation is still alive (it never
      // crashed) — either a handshake failure, or setup itself threw
      // (synchronously, before any transport/endpoint may even exist) — we
      // are the one killing/tearing down whatever got created, and this is
      // the sole path that settles this incarnation's outcome.
      exited = true;
      lifecycle.abort();
      abortPending = null;
      await cleanup?.();
      transport?.kill();
      if (incarnation && current === incarnation) current = null;
      if (stopping) {
        // stop() already owns this outcome and will emit 'disabled' once
        // its own exit listener observes the teardown — no stale errored.
        return;
      }
      if (e instanceof HandshakeTimeout) {
        handshakeTimeouts += 1;
        const delay = (deps.handshakeRetryDelayMs ?? handshakeRetryDelayMs)(
          handshakeTimeouts,
        );
        deps.logSink.log(scope, 'warn', 'extension handshake timed out', {
          error: e.message,
          attempt: handshakeTimeouts,
          retryInMs: delay,
        });
        if (phase !== 'waking')
          deps.onStatus(
            'activating',
            `${e.message}; retrying in ${Math.round(delay / 1000)}s`,
          );
        retryTimer = setTimeout(() => {
          retryTimer = null;
          if (!stopped && !stopping) launchSpawn();
        }, delay);
        resolveStart();
        return;
      }
      stopped = true;
      deps.onStatus('errored', errMsg(e));
      failWake();
      disposeRegistration();
      rejectStart(e instanceof Error ? e : new Error(errMsg(e)));
    } finally {
      if (pendingSpawnAbort === abortSpawn) pendingSpawnAbort = null;
    }
  }

  function launchSpawn(): void {
    const run = spawn();
    pendingSpawn = run;
    void run.finally(() => {
      if (pendingSpawn === run) pendingSpawn = null;
    });
  }

  return {
    async start() {
      stopping = false;
      stopped = false;
      crashes.length = 0;
      handshakeTimeouts = 0;
      return new Promise<void>((resolve, reject) => {
        startResolve = resolve;
        startReject = reject;
        launchSpawn();
      });
    },
    async stop() {
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      clearIdle();
      const wasAsleep = phase !== 'live';
      // stop() owns the outcome from here: a sleep in progress must not
      // finish into 'dormant', a wake must not finish into 'live'.
      phase = 'live';
      settleWake(notRunning());
      if (wasAsleep) deps.onDormant?.(false);
      if (stopped && !current) {
        stopping = false;
        disposeRegistration();
        deps.onStatus('disabled');
        return;
      }
      stopping = true;
      stopped = true;
      rejectStart(new Error('extension host stopped before activation'));
      pendingSpawnAbort?.();
      const inc = current;
      if (inc) {
        const exited = new Promise<void>((resolve) => {
          inc.transport.onExit(() => resolve());
        });
        inc.endpoint.post({ kind: 'deactivate' } satisfies MainToChild);
        // The BACKSTOP, not the stop path. `await exited` below is normally
        // resolved by the child's own exit(0), posted after its deactivate()
        // returns — so a well-behaved extension is fully awaited. This timer
        // exists only for one that never gets there.
        //
        // It is not free: firing it resolves `exited` and lets stop() return,
        // after which the platform may activate a successor while the
        // predecessor's teardown is STILL RUNNING. For a forked child that is
        // an acceptable trade (kill() really does reclaim the process). For
        // the in-process tier kill() is simulateExit() and reclaims nothing,
        // so firing early buys no resources and only creates that race —
        // which is why the in-process tier is given a far more generous
        // budget (see extension-platform.ts's transportFactory).
        //
        // Either way, an overrun is a real event and must not be silent.
        const timer = setTimeout(() => {
          deps.logSink.log(scope, 'warn', 'deactivate-overran-kill-backstop', {
            killAfterMs,
          });
          inc.transport.kill();
        }, killAfterMs);
        await exited;
        await inc.cleanupDone;
        clearTimeout(timer);
      }
      const pending = pendingSpawn;
      if (pending) await pending;
      disposeRegistration();
      stopping = false;
      deps.onStatus('disabled');
    },
    callTool(name, args) {
      return callLive((inc) => inc.endpoint.call('tool', name, [args]));
    },
    callUi(name, payload, options) {
      return callLive((inc) =>
        inc.endpoint.call('ui', name, [payload], options),
      );
    },
    callLookoutBlock(name, input, options) {
      return callLive((inc) =>
        inc.endpoint.call('lookout', name, [input], {
          timeoutMs: options.timeoutMs,
        }),
      );
    },
    // Reachable only from the send pipeline, i.e. only past a confirmation
    // gate. A child that has no sender for `sourceId` — including a pre-1.2
    // child with no 'send' namespace at all — rejects cleanly; callers must
    // read that as "no sender", never crash on it.
    callSender(sourceId, intent, ctx) {
      return callLive(
        (inc) =>
          inc.endpoint.call('send', sourceId, [
            intent,
            ctx,
          ]) as Promise<SendResult>,
      );
    },
    callDraft(sourceId, op, args, ctx) {
      return callLive((inc) =>
        inc.endpoint.call('draft', sourceId, [op, ...args, ctx]),
      );
    },
    callCalendar(sourceId, op, args, ctx) {
      return callLive((inc) =>
        inc.endpoint.call('calendar', sourceId, [op, ...args, ctx]),
      );
    },
    ensureLive,
  };
}
