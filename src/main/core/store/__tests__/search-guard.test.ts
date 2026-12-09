/**
 * @jest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import type { Query } from '@shared/contracts';

import { openDbInWorker } from '../../../db/worker-client';
import type { AppDb } from '../../../db/app-db';
import { createWorkerEnv } from '../../../db/__tests__/worker-test-env';
import { itPipe } from '../../../db/__tests__/fixtures/named-pipe-gate';
import { QUERY_METHODS } from '../corpus-query';
import {
  createReadProxy,
  createReadStats,
  queryFromInvoker,
  withWriterFallback,
} from '../read-proxy';
import { createSearchGuard, type SearchGuard } from '../search-guard';

jest.setTimeout(60_000);

// The reader is a real worker thread running fixtures/blocking-worker-entry.ts
// behind the production read proxy and writer fallback. A "statement that does
// not return" is a native read on a named pipe (mkfifo), so the tests that
// block are POSIX only. Deadlines are manual timers; the clock is a number.
const REPAIRING_MSG =
  'the search index is being repaired; text search will work again when it finishes (about 20 minutes on a large library). Listing without search words still works';
const DAMAGED_MSG =
  'the search index is damaged and could not be repaired yet; listing without search words still works';

describe('search guard (real reader worker, real read proxy)', () => {
  const env = createWorkerEnv('search-guard');
  const entry = require.resolve(
    '../../../db/__tests__/fixtures/blocking-worker-entry.ts',
  );
  let dbPath: string;
  let readDb: AppDb;
  let guard: SearchGuard;
  let route: (caller?: 'mcp' | 'renderer') => Query;
  const releases: Array<() => void> = [];
  const cleanups: Array<() => void> = [];

  // test doubles the tests drive by hand
  const clock = { t: 1000 };
  const logs: string[] = [];
  let timers: Array<{
    ms: number;
    fire(): void;
    cancelled: boolean;
    fired: boolean;
  }> = [];
  let writerCalls: string[] = [];
  let writerSearch: () => Promise<unknown>;
  let procCalls: Array<{ method: string; open: boolean }> = [];
  let onLog: ((msg: string) => void) | null = null;
  let repairCalls = 0;
  let repairImpl: () => Promise<'repaired' | 'skipped'>;
  const repairState = {
    running: false,
    lastRepairedAt: null as number | null,
  };
  let repairDone: ((r: 'repaired' | 'skipped') => void) | null = null;

  const repair = (): Promise<'repaired' | 'skipped'> => {
    repairCalls += 1;
    repairState.running = true; // like the store: set synchronously
    return repairImpl().then(
      (r) => {
        repairState.running = false;
        if (r === 'repaired') repairState.lastRepairedAt = clock.t;
        return r;
      },
      (e) => {
        repairState.running = false;
        throw e;
      },
    );
  };
  const manualRepair = () => {
    repairImpl = () =>
      new Promise((resolve) => {
        repairDone = resolve;
      });
  };

  function blocker(extra: object = {}) {
    const fifo = path.join(
      os.tmpdir(),
      `kiagent-guard-fifo-${process.pid}-${Math.random().toString(36).slice(2)}`,
    );
    execFileSync('mkfifo', [fifo]);
    const started = `${fifo}.started`;
    const fd = fs.openSync(fifo, 'r+');
    const release = () => {
      try {
        fs.writeSync(fd, Buffer.from([1]));
      } catch {
        // closed
      }
    };
    releases.push(release);
    cleanups.push(() => {
      try {
        fs.closeSync(fd);
      } catch {
        // closed
      }
      fs.rmSync(fifo, { force: true });
      fs.rmSync(started, { force: true });
    });
    return {
      marker: { text: 'secret-query-words', fifo, started, ...extra },
      release,
      started: () => fs.existsSync(started),
      waitStarted: () =>
        waitFor(() => fs.existsSync(started), 'blocked call to start'),
    };
  }

  async function waitFor(
    cond: () => boolean,
    what = 'condition',
  ): Promise<void> {
    const end = Date.now() + 20_000;
    while (!cond()) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  const lastTimer = () => timers[timers.length - 1];
  const logged = (needle: string) => logs.some((l) => l.includes(needle));
  const readerOpen = () => waitFor(() => readDb.isOpen(), 'reader to be open');

  /** Search `marker`, wait until it is inside the worker, hit its running limit. */
  async function timeOutSearch(b: ReturnType<typeof blocker>) {
    const p = route().search(b.marker as never);
    const outcome = p.then(
      () => 'ok',
      (e: { code?: string }) => e.code,
    );
    await b.waitStarted();
    lastTimer().fire();
    await expect(outcome).resolves.toBe('SEARCH_TIMEOUT');
    await readerOpen();
  }

  function build(opts: { reader: boolean }) {
    const stats = createReadStats();
    const spyDb = {
      proc: (name: string, arg: { method: string }) => {
        procCalls.push({ method: arg.method, open: readDb.isOpen() });
        return readDb.proc!(name, arg);
      },
    } as unknown as AppDb;
    const writer = queryFromInvoker(async (method) => {
      writerCalls.push(method);
      if (method === 'search') return writerSearch();
      return { worker: 'writer' };
    });
    guard = createSearchGuard({
      reader: opts.reader
        ? {
            isOpen: () => readDb.isOpen(),
            onWorkerRespawn: (l) => readDb.onWorkerRespawn!(l),
            setAside: () => readDb.setAside!(),
            isDead: () => readDb.isDead!(),
            onWorkerDead: (l) => readDb.onWorkerDead!(l),
          }
        : null,
      repair,
      repairState: () => ({ ...repairState }),
      log: (_level, msg) => {
        onLog?.(msg);
        logs.push(msg);
      },
      now: () => clock.t,
      setTimer: (fn, ms) => {
        const t = {
          ms,
          cancelled: false,
          fired: false,
          fire() {
            if (t.cancelled || t.fired) return;
            t.fired = true;
            fn();
          },
        };
        timers.push(t);
        return () => {
          t.cancelled = true;
        };
      },
    });
    const router = withWriterFallback({
      proxy: opts.reader
        ? (caller) => guard.guardReader(createReadProxy(spyDb, stats, caller))
        : null,
      writer: guard.guardWriter(writer),
      stats,
      log: () => {},
    });
    route = (caller = 'mcp') => guard.guardRoute(router.for(caller));
  }

  beforeEach(async () => {
    dbPath = path.join(
      os.tmpdir(),
      `kiagent-guard-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite3`,
    );
    clock.t = 1000;
    logs.length = 0;
    timers = [];
    writerCalls = [];
    procCalls = [];
    repairCalls = 0;
    onLog = null;
    repairState.running = false;
    repairState.lastRepairedAt = null;
    repairDone = null;
    writerSearch = async () => [];
    repairImpl = async () => 'repaired';
    readDb = await openDbInWorker(dbPath, entry, { execArgv: env.execArgv });
    build({ reader: true });
  });

  afterEach(async () => {
    guard.close();
    for (const release of releases) release();
    releases.length = 0;
    try {
      await readDb.close();
    } catch {
      // already closed
    }
    await new Promise<void>((r) => setTimeout(r, 50));
    for (const c of cleanups) c();
    cleanups.length = 0;
    for (const p of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
      if (fs.existsSync(p)) fs.rmSync(p);
    }
  });
  afterAll(() => env.cleanup());

  const workerOf = (v: unknown) => (v as { worker: number }).worker;

  // ---- S1 -----------------------------------------------------------------

  itPipe(
    '(posix: named pipe) a second text search queued behind a slow one rejects SEARCH_UNAVAILABLE at the waiting limit and never reaches the reader',
    async () => {
      const a = blocker();
      const b = blocker();
      const pa = route().search(a.marker as never);
      await a.waitStarted();
      const pb = route().search(b.marker as never);
      const outcome = pb.then(
        () => null,
        (e: unknown) => e,
      );
      lastTimer().fire(); // B's waiting limit
      expect(await outcome).toMatchObject({
        code: 'SEARCH_UNAVAILABLE',
        message: 'search is busy; try again in a minute',
      });
      a.release();
      await pa;
      await expect(route().document('x' as never)).resolves.toBeDefined();
      expect(b.started()).toBe(false);
      expect(procCalls.filter((c) => c.method === 'search')).toHaveLength(1);
    },
  );

  it('a search that arrives while the reader is respawning is sent only when the reader is ready', async () => {
    const before = workerOf(await route().document('x' as never));
    const handle = readDb.setAside!()!;
    expect(readDb.isOpen()).toBe(false);
    const result = await route().search({ text: 'hello' } as never);
    expect(workerOf(result)).not.toBe(before);
    const sent = procCalls.filter((c) => c.method === 'search');
    expect(sent).toHaveLength(1);
    expect(sent[0].open).toBe(true);
    handle.retire();
    await handle.exited;
  });

  itPipe(
    '(posix: named pipe) a search whose waiting limit passes during a respawn is never sent',
    async () => {
      const b = blocker();
      const handle = readDb.setAside!()!;
      expect(readDb.isOpen()).toBe(false);
      const pb = route().search(b.marker as never);
      const outcome = pb.then(
        () => null,
        (e: unknown) => e,
      );
      lastTimer().fire();
      expect(await outcome).toMatchObject({
        code: 'SEARCH_UNAVAILABLE',
      });
      await readerOpen();
      await route().document('x' as never); // the fresh reader serves
      expect(b.started()).toBe(false);
      expect(procCalls.filter((c) => c.method === 'search')).toHaveLength(0);
      handle.retire();
      await handle.exited;
    },
  );

  itPipe(
    '(posix: named pipe) a search queued before a repair starts is refused at its turn, not dispatched',
    async () => {
      const a = blocker();
      const b = blocker();
      const pa = route().search(a.marker as never);
      await a.waitStarted();
      const pb = route().search(b.marker as never);
      repairState.running = true; // sync started a repair meanwhile
      a.release();
      await pa;
      await expect(pb).rejects.toMatchObject({
        code: 'SEARCH_UNAVAILABLE',
        message: REPAIRING_MSG,
      });
      expect(b.started()).toBe(false);
    },
  );

  itPipe(
    '(posix: named pipe) a search queued behind one whose verdict starts a repair is refused at its turn, and the repair runs once',
    async () => {
      manualRepair();
      const a = blocker({
        thenThrow: { message: 'malformed', code: 'SQLITE_CORRUPT_VTAB' },
      });
      const b = blocker();
      const pa = route().search(a.marker as never);
      await a.waitStarted();
      const pb = route().search(b.marker as never);
      const resultB = pb.then(
        () => 'ok',
        (e: { code?: string; message: string }) => `${e.code}|${e.message}`,
      );
      a.release();
      await expect(pa).rejects.toMatchObject({
        code: 'search-index',
        message: REPAIRING_MSG,
      });
      await expect(resultB).resolves.toBe(
        `SEARCH_UNAVAILABLE|${REPAIRING_MSG}`,
      );
      expect(b.started()).toBe(false);
      expect(repairCalls).toBe(1);
      repairDone!('repaired');
    },
  );

  itPipe(
    '(posix: named pipe) callers from readsFor mcp and renderer share one queue',
    async () => {
      const a = blocker();
      const pa = route('mcp').search(a.marker as never);
      await a.waitStarted();
      const pb = route('renderer').search({ text: 'other' } as never);
      await new Promise<void>((r) => setTimeout(r, 100));
      // only A has been sent; B waits in the guard, not in the worker
      expect(procCalls.filter((c) => c.method === 'search')).toHaveLength(1);
      a.release();
      await pa;
      await expect(pb).resolves.toBeDefined();
      expect(procCalls.filter((c) => c.method === 'search')).toHaveLength(2);
    },
  );

  // ---- S2 -----------------------------------------------------------------

  itPipe(
    '(posix: named pipe) a search blocked past the running limit rejects SEARCH_TIMEOUT',
    async () => {
      const a = blocker();
      const pa = route().search(a.marker as never);
      await a.waitStarted();
      const outcome = pa.then(
        () => null,
        (e: unknown) => e,
      );
      lastTimer().fire();
      expect(await outcome).toMatchObject({
        code: 'SEARCH_TIMEOUT',
        message: 'search exceeded its time limit (60 s); other reads continue',
      });
      expect(writerCalls).toEqual([]);
    },
  );

  itPipe(
    '(posix: named pipe) an ordinary read in flight when the limit hits is answered by the fresh reader and the writer is never called',
    async () => {
      const stuckWorker = workerOf(await route().document('probe' as never));
      const a = blocker();
      const pa = route().search(a.marker as never);
      pa.catch(() => undefined);
      await a.waitStarted();
      const before = route().document('queued-behind' as never); // waits behind A inside the worker
      lastTimer().fire();
      await readerOpen();
      const after = route().document('after-limit' as never);
      const [b, c] = await Promise.all([before, after]);
      expect(workerOf(b)).not.toBe(stuckWorker);
      expect(workerOf(c)).not.toBe(stuckWorker);
      expect(writerCalls).toEqual([]);
    },
  );

  // ---- S3 -----------------------------------------------------------------

  itPipe(
    '(posix: named pipe) with two workers set aside a text search is refused without reaching the reader, an operators-only search answers, and after one worker has exited text search is dispatched again',
    async () => {
      const a = blocker();
      const b = blocker();
      await timeOutSearch(a);
      await timeOutSearch(b);
      const sentBefore = procCalls.length;
      await expect(
        route().search({ text: 'third' } as never),
      ).rejects.toMatchObject({
        code: 'SEARCH_UNAVAILABLE',
        message:
          'search is busy: earlier searches did not finish; try again in a few minutes',
      });
      expect(procCalls.length).toBe(sentBefore);
      await expect(route().search({} as never)).resolves.toBeDefined();
      a.release();
      await waitFor(() => logged('exited (1 left)'), 'one worker to exit');
      await expect(
        route().search({ text: 'fourth' } as never),
      ).resolves.toBeDefined();
      expect(writerCalls).toEqual([]);
    },
  );

  itPipe(
    '(posix: named pipe) a set-aside worker whose search answered but whose next posted read is still blocked keeps counting',
    async () => {
      const a = blocker();
      const next = blocker();
      const b = blocker();
      const pa = route().search(a.marker as never);
      pa.catch(() => undefined);
      await a.waitStarted();
      // already posted to the same worker, behind A, straight to the handle
      const posted = readDb.proc!('read', {
        method: 'document',
        args: [next.marker],
      }) as Promise<unknown>;
      posted.catch(() => undefined);
      lastTimer().fire();
      await readerOpen();
      await timeOutSearch(b);
      // The guard retires the worker right after logging the verdict. Hold main
      // here until the worker is inside the posted read, so terminate cannot
      // overtake it (a terminate that wins that race ends the thread early).
      onLog = (msg) => {
        if (!msg.includes('set-aside reader finished')) return;
        const end = Date.now() + 5000;
        while (!next.started() && Date.now() < end) {
          /* spin */
        }
        const settle = Date.now() + 50;
        while (Date.now() < settle) {
          /* spin */
        }
      };
      a.release(); // A answers; the worker goes on into the posted read
      await next.waitStarted();
      await waitFor(() => logged('set-aside reader finished'), 'late verdict');
      await expect(
        route().search({ text: 'third' } as never),
      ).rejects.toMatchObject({ code: 'SEARCH_UNAVAILABLE' });
      next.release();
      await waitFor(() => logged('exited (1 left)'), 'the worker to exit');
      await expect(
        route().search({ text: 'fourth' } as never),
      ).resolves.toBeDefined();
    },
  );

  // ---- G2 / G3 ------------------------------------------------------------

  itPipe(
    '(posix: named pipe) a set-aside worker whose blocked call finally fails with a corrupt code starts the repair, and is retired',
    async () => {
      const a = blocker({
        thenThrow: { message: 'malformed', code: 'SQLITE_CORRUPT' },
      });
      await timeOutSearch(a);
      expect(repairCalls).toBe(0);
      a.release();
      await waitFor(() => repairCalls === 1, 'the repair to start');
      await waitFor(() => logged('exited (0 left)'), 'the worker to exit');
      expect(logged('finished after 0 s: damaged')).toBe(true);
    },
  );

  itPipe(
    '(posix: named pipe) a set-aside worker whose blocked call finally succeeds starts no repair, and is retired',
    async () => {
      const a = blocker({ thenReturn: { fine: true } });
      await timeOutSearch(a);
      a.release();
      await waitFor(() => logged('exited (0 left)'), 'the worker to exit');
      expect(logged('finished after 0 s: ok')).toBe(true);
      expect(repairCalls).toBe(0);
    },
  );

  itPipe(
    '(posix: named pipe) a corrupt search that ran inside the limit rejects search-index, repairs once, refuses during the repair and works after it',
    async () => {
      manualRepair();
      const a = blocker({
        thenThrow: { message: 'malformed', code: 'SQLITE_CORRUPT_VTAB' },
      });
      const pa = route().search(a.marker as never);
      await a.waitStarted();
      clock.t = 2000;
      a.release();
      await expect(pa).rejects.toMatchObject({ code: 'search-index' });
      expect(repairCalls).toBe(1);
      await expect(
        route().search({ text: 'again' } as never),
      ).rejects.toMatchObject({
        code: 'SEARCH_UNAVAILABLE',
        message: REPAIRING_MSG,
      });
      clock.t = 3000;
      repairDone!('repaired');
      await waitFor(() => !repairState.running);
      await waitFor(
        () => logged('accepted again'),
        'the acceptance to be logged',
      );
      await expect(
        route().search({ text: 'again' } as never),
      ).resolves.toBeDefined();
      expect(repairCalls).toBe(1);
    },
  );

  itPipe(
    '(posix: named pipe) a non-corrupt SQLite error passes through unchanged and starts no repair',
    async () => {
      const a = blocker({
        thenThrow: { message: 'database is locked', code: 'SQLITE_BUSY' },
      });
      const pa = route().search(a.marker as never);
      await a.waitStarted();
      a.release();
      await expect(pa).rejects.toMatchObject({
        code: 'SQLITE_BUSY',
        message: 'database is locked',
      });
      expect(repairCalls).toBe(0);
    },
  );

  itPipe(
    '(posix: named pipe) a repair that is skipped leaves text search refused as not repaired yet, and later searches do not call it again',
    async () => {
      repairImpl = async () => 'skipped';
      const a = blocker({
        thenThrow: { message: 'malformed', code: 'SQLITE_CORRUPT' },
      });
      const pa = route().search(a.marker as never);
      await a.waitStarted();
      a.release();
      await expect(pa).rejects.toMatchObject({ code: 'search-index' });
      await waitFor(() => !repairState.running && logged('skipped'));
      for (let i = 0; i < 2; i++) {
        // eslint-disable-next-line no-await-in-loop
        await expect(
          route().search({ text: 'x' } as never),
        ).rejects.toMatchObject({
          code: 'SEARCH_UNAVAILABLE',
          message: DAMAGED_MSG,
        });
      }
      expect(repairCalls).toBe(1);
    },
  );

  itPipe(
    '(posix: named pipe) a repair that throws leaves text search refused as not repaired yet, and later searches do not call it again',
    async () => {
      repairImpl = async () => {
        throw new Error('rebuild failed');
      };
      const a = blocker({
        thenThrow: { message: 'malformed', code: 'SQLITE_CORRUPT' },
      });
      const pa = route().search(a.marker as never);
      await a.waitStarted();
      a.release();
      await expect(pa).rejects.toMatchObject({ code: 'search-index' });
      await waitFor(() => !repairState.running && logged('failed'));
      await expect(
        route().search({ text: 'x' } as never),
      ).rejects.toMatchObject({
        code: 'SEARCH_UNAVAILABLE',
        message: DAMAGED_MSG,
      });
      expect(repairCalls).toBe(1);
    },
  );

  itPipe(
    '(posix: named pipe) a damage verdict from a search dispatched before a successful repair finished does not switch search off again',
    async () => {
      manualRepair();
      const a = blocker({
        thenThrow: { message: 'malformed', code: 'SQLITE_CORRUPT' },
      });
      const b = blocker({
        thenThrow: { message: 'malformed', code: 'SQLITE_CORRUPT' },
      });
      clock.t = 100;
      await timeOutSearch(a); // dispatched at 100
      clock.t = 200;
      await timeOutSearch(b); // dispatched at 200
      clock.t = 300;
      a.release(); // first verdict: starts the repair
      await waitFor(() => repairCalls === 1);
      repairDone!('repaired'); // finished at 300
      await waitFor(
        () => !repairState.running && repairState.lastRepairedAt === 300,
      );
      b.release(); // second verdict, dispatched at 200 <= 300
      await waitFor(() => logged('before the last repair'), 'stale verdict');
      expect(repairCalls).toBe(1);
      await expect(
        route().search({ text: 'fine' } as never),
      ).resolves.toBeDefined();
    },
  );

  it('a repair started by sync refuses text searches while it runs, and listing still answers', async () => {
    repairState.running = true;
    await expect(route().search({ text: 'x' } as never)).rejects.toMatchObject({
      code: 'SEARCH_UNAVAILABLE',
      message: REPAIRING_MSG,
    });
    await expect(route().search({} as never)).resolves.toBeDefined();
    repairState.running = false;
    await expect(route().search({ text: 'x' } as never)).resolves.toBeDefined();
  });

  // ---- permanently dead reader ----------------------------------------------

  describe('a permanently dead reader', () => {
    const crashLoop = require.resolve(
      '../../../db/__tests__/fixtures/crash-loop-worker-entry.ts',
    );
    const armedTimers = () => timers.filter((t) => !t.cancelled && !t.fired);

    async function reopenCrashLooping() {
      guard.close();
      await readDb.close();
      readDb = await openDbInWorker(dbPath, crashLoop, {
        execArgv: env.execArgv,
      });
      build({ reader: true });
      writerSearch = async () => ['from-writer'];
    }

    it('answers text searches from the writer, one queued during the respawn and every later one, none waiting for a deadline', async () => {
      await reopenCrashLooping();
      void (readDb.proc!('crash', {}) as Promise<unknown>).catch(
        () => undefined,
      );
      await waitFor(() => !readDb.isOpen(), 'the reader to be respawning');
      // arrives while respawning: parked in the guard until the reader is
      // ready, or, when it never is, answered by the writer
      let queued: unknown = null;
      void route()
        .search({ text: 'parked' } as never)
        .then((v) => {
          queued = v;
        });
      await waitFor(() => queued !== null, 'the parked search to be answered');
      expect(queued).toEqual(['from-writer']);
      expect(readDb.isDead!()).toBe(true);
      for (let i = 0; i < 3; i++) {
        // eslint-disable-next-line no-await-in-loop
        await expect(
          route().search({ text: `later ${i}` } as never),
        ).resolves.toEqual(['from-writer']);
      }
      expect(writerCalls.filter((c) => c === 'search')).toHaveLength(4);
      expect(armedTimers()).toEqual([]);
      expect(timers.every((t) => !t.fired)).toBe(true);
    });

    it('a search queued during the respawn is refused, not sent to the writer, when a repair starts before the reader dies for good', async () => {
      await reopenCrashLooping();
      void (readDb.proc!('crash', {}) as Promise<unknown>).catch(
        () => undefined,
      );
      await waitFor(() => !readDb.isOpen(), 'the reader to be respawning');
      const outcome = route()
        .search({ text: 'parked' } as never)
        .then(
          () => 'answered',
          (e: { code?: string; message: string }) => `${e.code}|${e.message}`,
        );
      repairState.running = true; // sync started a repair while it waited
      await waitFor(() => readDb.isDead!(), 'the reader to die for good');
      expect(await outcome).toBe(`SEARCH_UNAVAILABLE|${REPAIRING_MSG}`);
      expect(writerCalls).toEqual([]);
    });

    it('a queue-busy refusal is ended, once, by the next text search the writer answers', async () => {
      await reopenCrashLooping();
      void (readDb.proc!('crash', {}) as Promise<unknown>).catch(
        () => undefined,
      );
      await waitFor(() => !readDb.isOpen(), 'the reader to be respawning');
      const busy = route()
        .search({ text: 'parked' } as never)
        .then(
          () => null,
          (e: unknown) => e,
        );
      lastTimer().fire(); // its waiting limit
      expect(await busy).toMatchObject({ code: 'SEARCH_UNAVAILABLE' });
      await waitFor(() => readDb.isDead!(), 'the reader to die for good');
      expect(logs.filter((l) => l.includes('accepted again'))).toHaveLength(0);
      await expect(route().search({ text: 'after' } as never)).resolves.toEqual(
        ['from-writer'],
      );
      await expect(route().search({ text: 'again' } as never)).resolves.toEqual(
        ['from-writer'],
      );
      expect(
        logs.filter((l) => l.includes('text search refused: queue busy')),
      ).toHaveLength(1);
      expect(logs.filter((l) => l.includes('accepted again'))).toHaveLength(1);
    });
  });

  // ---- G3: which time counts ----------------------------------------------------

  itPipe(
    '(posix: named pipe) a search that entered before a repair, was dispatched after it, crashed the reader and found corruption on the writer starts the repair',
    async () => {
      clock.t = 100;
      const a = blocker({ thenReturn: { fine: true } });
      const pa = route().search(a.marker as never);
      await a.waitStarted();
      const b = blocker({ thenExit: true });
      b.release(); // B leaves the worker as soon as it is dispatched
      writerSearch = async () => {
        throw Object.assign(new Error('malformed'), {
          code: 'SQLITE_CORRUPT_VTAB',
        });
      };
      const pb = route().search(b.marker as never); // enters at 100, queued behind A
      const outcome = pb.then(
        () => 'ok',
        (e: { code?: string }) => e.code,
      );
      clock.t = 200;
      repairState.lastRepairedAt = 200; // a repair finished while B waited
      clock.t = 300;
      a.release();
      await pa;
      expect(await outcome).toBe('search-index');
      expect(writerCalls).toEqual(['search']);
      expect(repairCalls).toBe(1);
    },
  );

  // ---- writer mode ----------------------------------------------------------

  it('with no reader, a corrupt text search on the writer starts the repair and text searches are refused while it runs', async () => {
    guard.close();
    build({ reader: false });
    manualRepair();
    writerSearch = async () => {
      throw Object.assign(new Error('malformed'), {
        code: 'SQLITE_CORRUPT_VTAB',
      });
    };
    await expect(route().search({ text: 'x' } as never)).rejects.toMatchObject({
      code: 'search-index',
      message: REPAIRING_MSG,
    });
    expect(repairCalls).toBe(1);
    await expect(route().search({ text: 'x' } as never)).rejects.toMatchObject({
      code: 'SEARCH_UNAVAILABLE',
    });
    expect(writerCalls).toEqual(['search']);
    repairDone!('repaired');
  });

  it('with no reader, a SQLITE_CONSTRAINT_PRIMARYKEY from a text search passes through and starts no repair', async () => {
    guard.close();
    build({ reader: false });
    writerSearch = async () => {
      throw Object.assign(new Error('UNIQUE constraint failed'), {
        code: 'SQLITE_CONSTRAINT_PRIMARYKEY',
      });
    };
    await expect(route().search({ text: 'x' } as never)).rejects.toMatchObject({
      code: 'SQLITE_CONSTRAINT_PRIMARYKEY',
    });
    expect(repairCalls).toBe(0);
    expect(repairState.running).toBe(false);
    await expect(route().search({ text: 'x' } as never)).rejects.toMatchObject({
      code: 'SQLITE_CONSTRAINT_PRIMARYKEY',
    });
  });

  it('with no reader, only a repair newer than the noted damage clears the could-not-be-repaired refusal', async () => {
    guard.close();
    build({ reader: false });
    repairImpl = async () => 'skipped';
    writerSearch = async () => {
      throw Object.assign(new Error('malformed'), { code: 'SQLITE_CORRUPT' });
    };
    clock.t = 500;
    await expect(route().search({ text: 'x' } as never)).rejects.toMatchObject({
      code: 'search-index',
    });
    await waitFor(() => !repairState.running && logged('skipped'));
    writerSearch = async () => ['fine'];
    await expect(route().search({ text: 'x' } as never)).rejects.toMatchObject({
      message: DAMAGED_MSG,
    });
    repairState.lastRepairedAt = 400; // an older repair does not count
    await expect(route().search({ text: 'x' } as never)).rejects.toMatchObject({
      message: DAMAGED_MSG,
    });
    repairState.lastRepairedAt = 600; // a newer one does
    await expect(route().search({ text: 'x' } as never)).resolves.toEqual([
      'fine',
    ]);
    expect(repairCalls).toBe(1);
  });

  // ---- logging: transitions, not calls ------------------------------------------

  describe('refusal logging', () => {
    const begun = () => logs.filter((l) => l.includes('text search refused'));
    const ended = () => logs.filter((l) => l.includes('accepted again'));

    beforeEach(() => {
      guard.close();
      build({ reader: false });
      writerSearch = async () => {
        throw Object.assign(new Error('malformed'), { code: 'SQLITE_CORRUPT' });
      };
    });

    it('logs one line when the repair-running reason begins and one when text search is accepted again, however many calls were refused', async () => {
      manualRepair();
      await expect(
        route().search({ text: 'x' } as never),
      ).rejects.toMatchObject({ code: 'search-index' });
      for (let i = 0; i < 4; i++) {
        // eslint-disable-next-line no-await-in-loop
        await expect(
          route().search({ text: 'x' } as never),
        ).rejects.toMatchObject({ code: 'SEARCH_UNAVAILABLE' });
      }
      expect(begun()).toHaveLength(1);
      expect(begun()[0]).toContain('repair running');
      expect(ended()).toHaveLength(0);
      writerSearch = async () => ['fine'];
      repairDone!('repaired');
      await waitFor(() => ended().length === 1, 'acceptance to be logged');
      await route().search({ text: 'x' } as never);
      await route().search({ text: 'x' } as never);
      expect(begun()).toHaveLength(1);
      expect(ended()).toHaveLength(1);
    });

    it('a reason change ends the previous reason: repair running, then could not be repaired, then accepted', async () => {
      manualRepair();
      await expect(
        route().search({ text: 'x' } as never),
      ).rejects.toMatchObject({ code: 'search-index' });
      repairDone!('skipped');
      await waitFor(() => begun().length === 2, 'the second reason');
      for (let i = 0; i < 3; i++) {
        // eslint-disable-next-line no-await-in-loop
        await expect(
          route().search({ text: 'x' } as never),
        ).rejects.toMatchObject({ message: DAMAGED_MSG });
      }
      expect(begun()).toHaveLength(2);
      expect(begun()[0]).toContain('repair running');
      expect(begun()[1]).toContain('could not be repaired');
      expect(ended()).toHaveLength(0);
      writerSearch = async () => ['fine'];
      repairState.lastRepairedAt = clock.t + 1;
      await route().search({ text: 'x' } as never);
      expect(ended()).toHaveLength(1);
      expect(begun()).toHaveLength(2);
    });

    it('refusal log lines carry no query text', async () => {
      await expect(
        route().search({ text: 'secret-query-words' } as never),
      ).rejects.toBeDefined();
      expect(logs.length).toBeGreaterThan(0);
      expect(logs.filter((l) => l.includes('secret-query-words'))).toEqual([]);
    });
  });

  itPipe(
    '(posix: named pipe) the capacity reason and the queue-busy reason are each logged once and end when a search is dispatched again',
    async () => {
      const a = blocker();
      const b = blocker();
      await timeOutSearch(a);
      await timeOutSearch(b);
      for (let i = 0; i < 3; i++) {
        // eslint-disable-next-line no-await-in-loop
        await expect(
          route().search({ text: 'third' } as never),
        ).rejects.toMatchObject({ code: 'SEARCH_UNAVAILABLE' });
      }
      const begun = () => logs.filter((l) => l.includes('text search refused'));
      expect(begun().filter((l) => l.includes('capacity'))).toHaveLength(1);
      a.release();
      await waitFor(() => logged('exited (1 left)'), 'one worker to exit');
      await expect(
        route().search({ text: 'fourth' } as never),
      ).resolves.toBeDefined();
      expect(logs.filter((l) => l.includes('accepted again'))).toHaveLength(1);
    },
  );

  itPipe(
    '(posix: named pipe) a waiting-limit refusal logs the queue-busy reason once, and a later dispatch ends it',
    async () => {
      const a = blocker();
      const pa = route().search(a.marker as never);
      await a.waitStarted();
      for (let i = 0; i < 2; i++) {
        const pb = route().search({ text: `queued ${i}` } as never);
        const outcome = pb.then(
          () => null,
          (e: unknown) => e,
        );
        lastTimer().fire();
        // eslint-disable-next-line no-await-in-loop
        expect(await outcome).toMatchObject({ code: 'SEARCH_UNAVAILABLE' });
      }
      expect(
        logs.filter((l) => l.includes('text search refused: queue busy')),
      ).toHaveLength(1);
      a.release();
      await pa;
      await expect(
        route().search({ text: 'next' } as never),
      ).resolves.toBeDefined();
      expect(logs.filter((l) => l.includes('accepted again'))).toHaveLength(1);
    },
  );

  // ---- deadlines ----------------------------------------------------------------

  describe('deadlines', () => {
    itPipe(
      '(posix: named pipe) arms the waiting timer and the running timer with 60 s by default and cancels both once the search settles',
      async () => {
        const a = blocker({ thenReturn: { fine: true } });
        const pa = route().search(a.marker as never);
        await a.waitStarted();
        expect(timers.map((t) => t.ms)).toEqual([60_000, 60_000]);
        expect(timers.every((t) => !t.cancelled)).toBe(false); // waiting one: cancelled at dispatch
        a.release();
        await pa;
        expect(timers.every((t) => t.cancelled)).toBe(true);
      },
    );

    itPipe(
      '(posix: named pipe) cancels the waiting timer of a queued search and the running timer of the running one on close',
      async () => {
        const a = blocker();
        const pa = route().search(a.marker as never);
        pa.catch(() => undefined);
        await a.waitStarted();
        const queued = route()
          .search({ text: 'queued' } as never)
          .catch(() => undefined);
        expect(timers.map((t) => t.ms)).toEqual([60_000, 60_000, 60_000]);
        expect(timers.filter((t) => !t.cancelled)).toHaveLength(2);
        guard.close();
        await queued;
        expect(timers.every((t) => t.cancelled)).toBe(true);
      },
    );
  });

  // ---- S4 -----------------------------------------------------------------

  itPipe(
    '(posix: named pipe) after close, a late damaged verdict starts no repair, and a queued search is rejected',
    async () => {
      const a = blocker({
        thenThrow: { message: 'malformed', code: 'SQLITE_CORRUPT' },
      });
      await timeOutSearch(a);
      const d = blocker();
      const pd = route().search(d.marker as never);
      pd.catch(() => undefined);
      await d.waitStarted();
      const queued = route()
        .search({ text: 'queued' } as never)
        .then(
          () => null,
          (e: unknown) => e,
        );
      guard.close();
      expect(await queued).toMatchObject({ code: 'SEARCH_UNAVAILABLE' });
      a.release();
      await waitFor(() => logged('set-aside reader finished'), 'late verdict');
      expect(repairCalls).toBe(0);
    },
  );

  // ---- logging ----------------------------------------------------------------

  itPipe('(posix: named pipe) log lines carry no query text', async () => {
    manualRepair();
    const a = blocker({
      thenThrow: { message: 'malformed', code: 'SQLITE_CORRUPT' },
    });
    await timeOutSearch(a);
    a.release();
    await waitFor(() => repairCalls === 1);
    await expect(
      route().search({ text: 'secret-query-words' } as never),
    ).rejects.toBeDefined();
    repairDone!('repaired');
    await waitFor(() => logged('repair finished'));
    expect(logs.length).toBeGreaterThan(3);
    expect(logs.filter((l) => l.includes('secret-query-words'))).toEqual([]);
  });

  it('every query method is reachable through the guard', () => {
    for (const m of QUERY_METHODS) expect(typeof route()[m]).toBe('function');
  });
});
