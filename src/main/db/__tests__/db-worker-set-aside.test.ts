/**
 * @jest-environment node
 */
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { openDbInWorker, DB_WORKER_DEAD } from '@main/db/worker-client';
import type { AppDb } from '@main/db/app-db';
import { createWorkerEnv, REPO_ROOT } from './worker-test-env';
import { itPipe } from './fixtures/named-pipe-gate';

// setAside() detaches a worker that may be stuck inside a statement and brings
// up a fresh one. Real worker threads; the "statement that does not return" is
// a native read on a named pipe inside fixtures/blocking-worker-entry.ts
// (Atomics.wait would not do: worker.terminate() can interrupt it, but not a
// native SQLite call). Needs mkfifo, so the blocking tests are POSIX only.
describe('DB worker set-aside (real spawn)', () => {
  let dbPath: string;
  let env: ReturnType<typeof createWorkerEnv>;
  let db: AppDb | undefined;
  const entry = require.resolve('./fixtures/blocking-worker-entry.ts');

  beforeEach(() => {
    dbPath = path.join(
      os.tmpdir(),
      `kiagent-set-aside-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite3`,
    );
    env = createWorkerEnv('set-aside');
  });

  afterEach(async () => {
    for (const release of releases) release();
    releases.length = 0;
    try {
      await db?.close();
    } catch {
      // already closed or dead
    }
    // let released workers finish their read before the pipe goes away
    await new Promise<void>((r) => setTimeout(r, 50));
    for (const c of cleanups) c();
    cleanups.length = 0;
    for (const p of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
      if (fs.existsSync(p)) fs.rmSync(p);
    }
    env.cleanup();
  });

  const releases: Array<() => void> = [];
  const cleanups: Array<() => void> = [];

  function blocker(extra: object = {}) {
    const fifo = path.join(
      os.tmpdir(),
      `kiagent-set-aside-fifo-${process.pid}-${Math.random().toString(36).slice(2)}`,
    );
    execFileSync('mkfifo', [fifo]);
    const started = `${fifo}.started`;
    const fd = fs.openSync(fifo, 'r+');
    const release = () => {
      try {
        fs.writeSync(fd, Buffer.from([1]));
      } catch {
        // already closed
      }
    };
    releases.push(release);
    cleanups.push(() => {
      try {
        fs.closeSync(fd);
      } catch {
        // already closed
      }
      fs.rmSync(fifo, { force: true });
      fs.rmSync(started, { force: true });
    });
    const waitStarted = async () => {
      const deadline = Date.now() + 15_000;
      while (!fs.existsSync(started)) {
        if (Date.now() > deadline)
          throw new Error('blocked call never started');
        await new Promise((r) => setTimeout(r, 10));
      }
    };
    return { marker: { fifo, started, ...extra }, release, waitStarted };
  }

  const read = (d: AppDb, arg?: unknown) =>
    d.proc!('read', {
      method: 'm',
      args: arg === undefined ? [] : [arg],
    }) as Promise<{
      value: { worker: number };
    }>;

  async function open(): Promise<AppDb> {
    db = await openDbInWorker(dbPath, entry, { execArgv: env.execArgv });
    return db;
  }

  it('a call made after setAside is answered by a fresh worker', async () => {
    const d = await open();
    const before = (await read(d)).value.worker;
    const handle = d.setAside!();
    expect(handle).not.toBeNull();
    const after = (await read(d)).value.worker;
    expect(after).not.toBe(before);
    handle!.retire();
    await handle!.exited;
  });

  itPipe(
    "(posix: named pipe) a request pending on the set-aside worker settles with that worker's own answer",
    async () => {
      const d = await open();
      const ok = blocker({ thenReturn: { late: 'answer' } });
      const pendingOk = read(d, ok.marker);
      await ok.waitStarted();
      const handle = d.setAside!()!;
      await read(d); // fresh worker is serving
      ok.release();
      await expect(pendingOk).resolves.toEqual({
        value: { late: 'answer' },
        execMs: 0,
      });
      handle.retire();
      await handle.exited;
    },
  );

  itPipe(
    "(posix: named pipe) a pending request on the set-aside worker rejects with that worker's own error code",
    async () => {
      const d = await open();
      const bad = blocker({
        thenThrow: {
          message: 'database disk image is malformed',
          code: 'SQLITE_CORRUPT_VTAB',
        },
      });
      const pending = read(d, bad.marker);
      await bad.waitStarted();
      const handle = d.setAside!()!;
      await read(d);
      bad.release();
      await expect(pending).rejects.toMatchObject({
        code: 'SQLITE_CORRUPT_VTAB',
      });
      handle.retire();
      await handle.exited;
    },
  );

  it('ten set-asides in a row never make the handle DB_WORKER_DEAD', async () => {
    const d = await open();
    const seen = new Set<number>();
    for (let i = 0; i < 10; i++) {
      const handle = d.setAside!();
      expect(handle).not.toBeNull();
      seen.add((await read(d)).value.worker);
      handle!.retire();
      await handle!.exited;
    }
    expect(seen.size).toBe(10);
    await expect(read(d)).resolves.toBeDefined();
    expect(d.isOpen()).toBe(true);
    await read(d).catch((e) => expect(e.code).not.toBe(DB_WORKER_DEAD));
  });

  itPipe(
    '(posix: named pipe) a set-aside worker that dies rejects only its own pending request and starts no respawn',
    async () => {
      const d = await open();
      const listener = jest.fn();
      d.onWorkerRespawn!(listener);
      const stuck = blocker();
      const pending = read(d, stuck.marker);
      await stuck.waitStarted();
      const handle = d.setAside!()!;
      const live = (await read(d)).value.worker;
      await new Promise<void>((r) => setTimeout(r, 0));
      listener.mockClear();
      handle.retire(); // terminate while it is blocked: it ends once released
      stuck.release();
      await handle.exited;
      await expect(pending).rejects.toBeDefined();
      expect((await read(d)).value.worker).toBe(live);
      expect(d.isOpen()).toBe(true);
      expect(listener).not.toHaveBeenCalled();
    },
  );

  it('setAside returns null during a respawn, after close, and when permanently dead', async () => {
    const d = await open();
    const first = d.setAside!();
    expect(first).not.toBeNull();
    // the respawn started by that set-aside is still in flight
    expect(d.setAside!()).toBeNull();
    await read(d);
    first!.retire();
    await first!.exited;
    await d.close();
    expect(d.setAside!()).toBeNull();

    // permanently dead: a worker file that always dies before ready after the first spawn
    const dead = await openDbInWorker(
      dbPath,
      require.resolve('./fixtures/crash-loop-worker-entry.ts'),
      { execArgv: env.execArgv },
    );
    void (dead.proc!('crash', {}) as Promise<unknown>).catch(() => undefined);
    await expect(
      (async () => {
        const deadline = Date.now() + 30_000;
        for (;;) {
          try {
            await dead.proc!('x', {});
          } catch (e) {
            if ((e as { code?: string }).code === DB_WORKER_DEAD) return 'dead';
          }
          if (Date.now() > deadline) return 'timeout';
          await new Promise((r) => setTimeout(r, 50));
        }
      })(),
    ).resolves.toBe('dead');
    expect(dead.setAside!()).toBeNull();
    await dead.close().catch(() => undefined);
  });

  itPipe(
    '(posix: named pipe) exited resolves only after the worker thread has ended',
    async () => {
      const d = await open();
      const stuck = blocker();
      void read(d, stuck.marker).catch(() => undefined);
      await stuck.waitStarted();
      const handle = d.setAside!()!;
      let exited = false;
      void handle.exited.then(() => {
        exited = true;
      });
      handle.retire();
      handle.retire(); // idempotent
      await read(d); // a round trip on the fresh worker; gives the old one time to (not) exit
      await new Promise<void>((r) => setTimeout(r, 100));
      expect(exited).toBe(false);
      stuck.release();
      await handle.exited;
      expect(exited).toBe(true);
    },
  );

  itPipe(
    '(posix: named pipe) close returns while a set-aside worker is still blocked',
    async () => {
      const d = await open();
      const stuck = blocker();
      void read(d, stuck.marker).catch(() => undefined);
      await stuck.waitStarted();
      const handle = d.setAside!()!;
      await read(d);
      await d.close();
      expect(d.isOpen()).toBe(false);
      let exited = false;
      void handle.exited.then(() => {
        exited = true;
      });
      await new Promise<void>((r) => setTimeout(r, 50));
      expect(exited).toBe(false);
      // afterEach releases the block so the thread can end
    },
  );

  itPipe(
    '(posix: named pipe) a process that sets a blocked worker aside and closes the handle has an empty event loop (the detached worker does not keep it alive)',
    async () => {
      const stuck = blocker();
      const script = require.resolve('./fixtures/set-aside-close-script.ts');
      const child = spawn(
        process.execPath,
        [
          ...env.execArgv,
          script,
          dbPath,
          entry,
          stuck.marker.fifo,
          stuck.marker.started,
        ],
        {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            WORKER_EXEC_ARGV: JSON.stringify(env.execArgv),
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );
      let out = '';
      const collect = (d: Buffer) => {
        out += d;
      };
      child.stdout.on('data', collect);
      child.stderr.on('data', collect);
      const exited = new Promise<number | null>((resolve) =>
        child.once('exit', (code) => resolve(code)),
      );
      try {
        const end = Date.now() + 30_000;
        while (!out.includes('closed')) {
          if (Date.now() > end) throw new Error(`child never closed: ${out}`);
          // eslint-disable-next-line no-await-in-loop
          await new Promise((r) => setTimeout(r, 20));
        }
        // The worker is still blocked now. Nothing may keep the event loop
        // alive for it: the process reaches `beforeExit` by itself.
        const idleBy = Date.now() + 10_000;
        while (!out.includes('idle')) {
          if (Date.now() > idleBy)
            throw new Error(`event loop never went idle: ${out}`);
          // eslint-disable-next-line no-await-in-loop
          await new Promise((r) => setTimeout(r, 20));
        }
      } finally {
        child.kill('SIGKILL');
        await exited;
      }
    },
    60_000,
  );
});
