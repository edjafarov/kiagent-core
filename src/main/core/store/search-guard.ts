/**
 * Search guard (spec 2026-12-08-search-index-self-heal-design.md, G1-G3, S1-S4,
 * L): a text search costs its caller a bounded wait, a search that does not
 * finish cannot block other reads, and a read that learns the search index is
 * damaged starts the store's one repair.
 *
 * ONE guard serves a whole read plane. Two layers share its state:
 *  - `guardReader` wraps the reader proxy (inside the writer fallback): the
 *    FIFO of text searches, the deadlines, the set-aside of a stuck reader.
 *  - `guardRoute` wraps the router's output (reader and writer routes alike):
 *    admission while a repair runs or failed, and the damage verdict of a
 *    search that ran on the writer.
 * Only `search` with non-blank `text` is special; every other read passes
 * through (and is re-sent to the fresh reader when the reader is set aside).
 */
import { AsyncLocalStorage } from 'node:async_hooks';

import type { Query } from '@shared/contracts';

import type { QueryMethod } from './corpus-query';
import { queryFromInvoker } from './read-proxy';

export const SEARCH_DEADLINE_MS = 60_000;
export const MAX_SET_ASIDE = 2;

export const SEARCH_UNAVAILABLE = 'SEARCH_UNAVAILABLE';
export const SEARCH_TIMEOUT = 'SEARCH_TIMEOUT';
export const SEARCH_INDEX = 'search-index';

const MSG_REPAIRING =
  'the search index is being repaired; text search will work again when it finishes (about 20 minutes on a large library). Listing without search words still works';
const MSG_DAMAGED =
  'the search index is damaged and could not be repaired yet; listing without search words still works';
const MSG_QUEUE_WAIT = 'search is busy; try again in a minute';
const MSG_TIMEOUT =
  'search exceeded its time limit (60 s); other reads continue';
const MSG_CAPACITY =
  'search is busy: earlier searches did not finish; try again in a few minutes';
const MSG_CLOSED = 'search is unavailable: the app is shutting down';

export interface SearchGuardDeps {
  /** The reader handle's slice the guard needs; null when no reader opened. */
  reader: {
    isOpen(): boolean;
    onWorkerRespawn(listener: () => void): () => void;
    setAside(): { retire(): void; exited: Promise<void> } | null;
    /** True once the handle is permanently dead (optional: older handles). */
    isDead?(): boolean;
    onWorkerDead?(listener: () => void): () => void;
  } | null;
  repair(): Promise<'repaired' | 'skipped'>;
  repairState(): { running: boolean; lastRepairedAt: number | null };
  log(level: 'info' | 'warn' | 'error', msg: string): void;
  now(): number;
  /** Returns the cancel function. */
  setTimer(fn: () => void, ms: number): () => void;
  deadlineMs?: number;
}

export interface SearchGuard {
  /** Inner layer: wraps the reader proxy (inside the writer fallback). */
  guardReader(proxy: Query): Query;
  /** Outer layer: wraps the router's output (reader and writer routes). */
  guardRoute(route: Query): Query;
  /** Wraps the writer Query that backs the fallback: stamps the time of the
   *  actual database call for the staleness check of G3. */
  guardWriter(writer: Query): Query;
  close(): void;
}

type Invokable = Record<QueryMethod, (...a: unknown[]) => Promise<unknown>>;

const coded = (message: string, code: string): Error =>
  Object.assign(new Error(message), { code });

const codeOf = (e: unknown): string | undefined =>
  e && typeof e === 'object' ? (e as { code?: string }).code : undefined;

const isCorrupt = (e: unknown): boolean => {
  const c = codeOf(e);
  return c === 'SQLITE_CORRUPT' || c === 'SQLITE_CORRUPT_VTAB';
};

const isTextSearch = (method: QueryMethod, args: unknown[]): boolean => {
  if (method !== 'search') return false;
  const text = (args[0] as { text?: unknown } | undefined)?.text;
  return typeof text === 'string' && text.trim() !== '';
};

const settled = <T>(
  call: () => Promise<T>,
  onOk: (v: T) => void,
  onErr: (e: unknown) => void,
): void => {
  let p: Promise<T>;
  try {
    p = call();
  } catch (e) {
    p = Promise.reject(e);
  }
  p.then(onOk, onErr);
};

/** Per call of the outer layer: when the database was actually invoked. */
interface DispatchStamp {
  at: number | null;
}

interface QueuedSearch {
  proxy: Invokable;
  args: unknown[];
  stamp: DispatchStamp | undefined;
  resolve(v: unknown): void;
  reject(e: unknown): void;
  cancelWait(): void;
}

interface RunningSearch {
  entry: QueuedSearch;
  startedAt: number;
  cancelTimer(): void;
  timedOut: boolean;
  handle: { retire(): void; exited: Promise<void> } | null;
}

interface OrdinaryRead {
  proxy: Invokable;
  method: QueryMethod;
  args: unknown[];
  resolve(v: unknown): void;
  reject(e: unknown): void;
  /** The promise whose answer counts; replaced when the read is re-sent. */
  current: Promise<unknown> | null;
}

export function createSearchGuard(deps: SearchGuardDeps): SearchGuard {
  const { reader, log } = deps;
  const deadline = deps.deadlineMs ?? SEARCH_DEADLINE_MS;
  let closed = false;
  /** A repair the guard started (set before the call: the store's own flag is
   *  only visible once the call has returned). */
  let repairing = false;
  /** When the guard last saw a repair skipped or failed; null = not damaged. */
  let damagedSince: number | null = null;
  let setAsideCount = 0;
  let running: RunningSearch | null = null;
  const queue: QueuedSearch[] = [];
  const inflight = new Set<OrdinaryRead>();
  let refusing: string | null = null;
  /** A search just hit its waiting limit; ends when one is dispatched again. */
  let queueBusy = false;
  /** Set by the outer layer per call; the inner layer and the writer wrapper
   *  write the time they invoke the database into it. */
  const stamps = new AsyncLocalStorage<DispatchStamp>();

  const unsubscribe = reader?.onWorkerRespawn(() => pump());
  const unsubscribeDead = reader?.onWorkerDead?.(() => pump());

  /** L: one line when a reason begins, one when text search is accepted again;
   *  a changed reason ends the previous one. Never one line per refused call. */
  function noteRefusal(reason: string | null): void {
    if (reason === refusing) return;
    if (reason) log('info', `[search] text search refused: ${reason}`);
    else log('info', '[search] text search accepted again');
    refusing = reason;
  }

  interface Refusal {
    kind: 'repair' | 'damaged' | 'capacity';
    reason: string;
    err: Error;
  }

  /** G1 / S3: why a text search is refused right now, or null. */
  function refusalNow(): Refusal | null {
    const st = deps.repairState();
    if (repairing || st.running) {
      return {
        kind: 'repair',
        reason: 'index repair running',
        err: coded(MSG_REPAIRING, SEARCH_UNAVAILABLE),
      };
    }
    if (damagedSince !== null) {
      // A repair that finished since (for instance one sync asked for) heals it.
      if (st.lastRepairedAt !== null && st.lastRepairedAt >= damagedSince) {
        damagedSince = null;
      } else {
        return {
          kind: 'damaged',
          reason: 'index damaged, could not be repaired yet',
          err: coded(MSG_DAMAGED, SEARCH_UNAVAILABLE),
        };
      }
    }
    if (setAsideCount >= MAX_SET_ASIDE) {
      return {
        kind: 'capacity',
        reason: 'capacity: earlier searches did not finish',
        err: coded(MSG_CAPACITY, SEARCH_UNAVAILABLE),
      };
    }
    return null;
  }

  /** Re-evaluates the reason and logs a transition. Called on every state
   *  change the guard sees and on every admission check. */
  function syncRefusal(): Refusal | null {
    const r = refusalNow();
    noteRefusal(r?.reason ?? (queueBusy ? 'queue busy' : null));
    return r;
  }

  /** G1 (outer layer): repair running or damaged. Capacity is not a reason to
   *  refuse a search the writer answers. */
  function admission(): Error | null {
    if (closed) return coded(MSG_CLOSED, SEARCH_UNAVAILABLE);
    const r = syncRefusal();
    return r && r.kind !== 'capacity' ? r.err : null;
  }

  /** G1 + S3 (inner layer, at the moment of dispatch). */
  function dispatchRefusal(): Error | null {
    if (closed) return coded(MSG_CLOSED, SEARCH_UNAVAILABLE);
    return syncRefusal()?.err ?? null;
  }

  const searchIndexError = (): Error => coded(MSG_REPAIRING, SEARCH_INDEX);

  /** G3: a damage verdict for a search dispatched at `dispatchedAt`. */
  function verdict(dispatchedAt: number): void {
    if (closed) return;
    const st = deps.repairState();
    if (repairing || st.running) {
      log(
        'info',
        '[search] damage verdict while a repair runs; nothing more to do',
      );
      return;
    }
    if (st.lastRepairedAt !== null && dispatchedAt <= st.lastRepairedAt) {
      log(
        'info',
        '[search] damage verdict from before the last repair; dropped',
      );
      return;
    }
    repairing = true;
    syncRefusal();
    const t0 = deps.now();
    log('warn', '[search] search index damaged; starting the repair');
    const done = (outcome: 'repaired' | 'skipped' | 'failed'): void => {
      repairing = false;
      const secs = Math.round((deps.now() - t0) / 1000);
      if (outcome === 'repaired') {
        damagedSince = null;
        log('info', `[search] repair finished after ${secs} s: repaired`);
      } else {
        damagedSince = deps.now();
        log(
          outcome === 'skipped' ? 'warn' : 'error',
          `[search] repair ${outcome === 'skipped' ? 'skipped' : 'failed'} after ${secs} s`,
        );
      }
      syncRefusal();
      pump();
    };
    settled(
      () => deps.repair(),
      (r) => done(r === 'repaired' ? 'repaired' : 'skipped'),
      () => done('failed'),
    );
  }

  /** S1: take searches from the queue, one at a time, only onto an open reader. */
  function pump(): void {
    if (!closed && reader?.isDead?.()) {
      // The reader is gone for good: hand every waiting search to the proxy,
      // which rejects DB_WORKER_DEAD, so the writer fallback answers it.
      for (const waiting of queue.splice(0)) {
        waiting.cancelWait();
        forwardDead(waiting);
      }
      return;
    }
    while (!closed && !running && queue.length > 0 && reader?.isOpen()) {
      const head = queue.shift()!;
      head.cancelWait();
      const refuse = dispatchRefusal();
      if (refuse) {
        head.reject(refuse);
        continue;
      }
      dispatch(head);
    }
  }

  /** A text search that finds the reader permanently dead goes to the reader
   *  proxy anyway: its DB_WORKER_DEAD rejection makes the writer fallback
   *  sticky and answer it. No queue, no deadline. */
  function forwardDead(entry: QueuedSearch): void {
    // G1 still holds on the way to the writer: a repair that began (or a
    // refusal left by a late verdict) while the search waited refuses it. S3
    // capacity belongs to the reader and is not applied here.
    const refuse = admission();
    if (refuse) {
      entry.reject(refuse);
      return;
    }
    settled(
      () => entry.proxy.search(...entry.args),
      entry.resolve,
      entry.reject,
    );
  }

  function dispatch(entry: QueuedSearch): void {
    queueBusy = false;
    syncRefusal();
    const rec: RunningSearch = {
      entry,
      startedAt: deps.now(),
      cancelTimer: () => {},
      timedOut: false,
      handle: null,
    };
    running = rec;
    if (entry.stamp) entry.stamp.at = rec.startedAt;
    rec.cancelTimer = deps.setTimer(() => onRunningLimit(rec), deadline);
    settled(
      () => entry.proxy.search(...entry.args),
      (v) => onSettled(rec, true, v),
      (e) => onSettled(rec, false, e),
    );
  }

  function onSettled(rec: RunningSearch, ok: boolean, value: unknown): void {
    rec.cancelTimer();
    if (rec.timedOut) {
      lateVerdict(rec, ok, value);
      return;
    }
    if (running === rec) running = null;
    // Fixed order: classify (G2) -> decide repair (G3) -> pump the queue.
    if (ok) rec.entry.resolve(value);
    else if (isCorrupt(value)) {
      verdict(rec.startedAt);
      rec.entry.reject(searchIndexError());
    } else rec.entry.reject(value);
    pump();
  }

  /** S2 */
  function onRunningLimit(rec: RunningSearch): void {
    if (running !== rec || rec.timedOut) return;
    rec.timedOut = true;
    running = null;
    rec.entry.reject(coded(MSG_TIMEOUT, SEARCH_TIMEOUT));
    const handle = closed ? null : (reader?.setAside() ?? null);
    if (handle) {
      rec.handle = handle;
      setAsideCount += 1;
      syncRefusal();
      log(
        'warn',
        `[search] a search hit its time limit; its reader was set aside (${setAsideCount} set aside)`,
      );
      void handle.exited.then(() => {
        setAsideCount -= 1;
        syncRefusal();
        log(
          'info',
          `[search] a set-aside reader exited (${setAsideCount} left)`,
        );
        pump();
      });
      // Ordinary reads that were waiting on the stuck reader go to the fresh one.
      for (const read of [...inflight]) startRead(read);
    } else {
      log(
        'warn',
        '[search] a search hit its time limit; no reader to set aside',
      );
    }
    pump();
  }

  /** G2 late path: the stuck reader finally answered. */
  function lateVerdict(rec: RunningSearch, ok: boolean, value: unknown): void {
    const secs = Math.round((deps.now() - rec.startedAt) / 1000);
    const damaged = !ok && isCorrupt(value);
    const outcome = ok
      ? 'ok'
      : damaged
        ? 'damaged'
        : `error ${codeOf(value) ?? 'none'}`;
    log(
      'info',
      `[search] set-aside reader finished after ${secs} s: ${outcome}`,
    );
    if (damaged) verdict(rec.startedAt);
    rec.handle?.retire();
    pump();
  }

  function enqueue(proxy: Invokable, args: unknown[]): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const entry: QueuedSearch = {
        proxy,
        args,
        stamp: stamps.getStore(),
        resolve,
        reject,
        cancelWait: () => {},
      };
      if (reader?.isDead?.()) {
        forwardDead(entry);
        return;
      }
      const refuse = dispatchRefusal();
      if (refuse) {
        reject(refuse);
        return;
      }
      entry.cancelWait = deps.setTimer(() => {
        const at = queue.indexOf(entry);
        if (at < 0) return;
        queue.splice(at, 1);
        queueBusy = true;
        syncRefusal();
        reject(coded(MSG_QUEUE_WAIT, SEARCH_UNAVAILABLE));
      }, deadline);
      queue.push(entry);
      pump();
    });
  }

  function startRead(read: OrdinaryRead): void {
    let p: Promise<unknown>;
    try {
      p = read.proxy[read.method](...read.args);
    } catch (e) {
      p = Promise.reject(e);
    }
    read.current = p;
    p.then(
      (v) => {
        if (read.current !== p) return;
        inflight.delete(read);
        read.resolve(v);
      },
      (e) => {
        if (read.current !== p) return;
        inflight.delete(read);
        read.reject(e);
      },
    );
  }

  function ordinary(
    proxy: Invokable,
    method: QueryMethod,
    args: unknown[],
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const read: OrdinaryRead = {
        proxy,
        method,
        args,
        resolve,
        reject,
        current: null,
      };
      inflight.add(read);
      startRead(read);
    });
  }

  return {
    guardReader(proxy) {
      if (!reader) return proxy;
      const inner = proxy as unknown as Invokable;
      return queryFromInvoker((method, args) =>
        isTextSearch(method, args)
          ? enqueue(inner, args)
          : ordinary(inner, method, args),
      );
    },
    guardRoute(route) {
      const inner = route as unknown as Invokable;
      return queryFromInvoker(async (method, args) => {
        if (!isTextSearch(method, args)) return inner[method](...args);
        const calledAt = deps.now();
        const refuse = admission();
        if (refuse) throw refuse;
        const stamp: DispatchStamp = { at: null };
        try {
          return await stamps.run(stamp, () => inner.search(...args));
        } catch (e) {
          // A reader-route verdict was handled (and converted) by the inner
          // layer; a raw corrupt code here came from the writer. The time
          // that counts is when the database was actually invoked on the
          // route that answered, not when the caller entered the guard.
          if (!isCorrupt(e)) throw e;
          verdict(stamp.at ?? calledAt);
          throw searchIndexError();
        }
      });
    },
    guardWriter(writer) {
      const inner = writer as unknown as Invokable;
      return queryFromInvoker((method, args) => {
        if (isTextSearch(method, args)) {
          // Immediately before the database call on the writer route: refuse
          // while a repair runs (it would queue behind the rebuild), and a
          // search admitted here ends a queue-busy refusal.
          const refuse = admission();
          if (refuse) return Promise.reject(refuse);
          queueBusy = false;
          syncRefusal();
          const stamp = stamps.getStore();
          if (stamp) stamp.at = deps.now();
        }
        return inner[method](...args);
      });
    },
    close() {
      if (closed) return;
      closed = true;
      unsubscribe?.();
      unsubscribeDead?.();
      running?.cancelTimer();
      for (const q of queue.splice(0)) {
        q.cancelWait();
        q.reject(coded(MSG_CLOSED, SEARCH_UNAVAILABLE));
      }
    },
  };
}
