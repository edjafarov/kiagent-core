/**
 * Test-only worker entry for db-worker-set-aside.test.ts. Speaks the
 * production bridge protocol (like respawn-worker-entry.ts) and serves a
 * `read` procedure shaped like the read role's: `{ method, args }`.
 *
 * A call whose `args[0]` is `{ fifo: path, thenThrow?, thenReturn? }` blocks
 * the whole thread in a synchronous native `read(2)` on that named pipe (a
 * real stand-in for a SQLite statement that does not return) until the test
 * writes a byte to it; it then throws `thenThrow` or returns `thenReturn`.
 * A native read is used because `worker.terminate()` CAN interrupt
 * `Atomics.wait` but, like a native SQLite call, cannot interrupt this.
 * Needs mkfifo, so POSIX only. Every other call answers at once with the worker's thread id.
 * `die` exits the thread without replying; `thenExit` in the marker does the same
 * once the block is released.
 */
import fs from 'node:fs';
import { parentPort, threadId, workerData } from 'node:worker_threads';
import { openDb } from '../../app-db';
import { attachDbHost } from '../../bridge';

if (!parentPort) {
  throw new Error('blocking-worker-entry must run inside a worker thread');
}

const { dbPath } = workerData as { dbPath: string };

interface BlockMarker {
  fifo: string;
  /** Created just before blocking, so a test can wait until the thread is inside the call. */
  started?: string;
  thenThrow?: { message: string; code?: string };
  thenReturn?: unknown;
  /** Exit the thread once released instead of answering (a reader crash). */
  thenExit?: boolean;
}

(async () => {
  try {
    const db = await openDb(dbPath);
    attachDbHost(
      parentPort!,
      db,
      () => {
        process.exit(0);
      },
      {
        read: (raw) => {
          const { args } = raw as { method: string; args: unknown[] };
          const marker = args?.[0] as BlockMarker | undefined;
          if (typeof marker?.fifo === 'string') {
            if (marker.started) fs.writeFileSync(marker.started, '1');
            const fd = fs.openSync(marker.fifo, 'r+');
            try {
              fs.readSync(fd, Buffer.alloc(1), 0, 1, null);
            } finally {
              fs.closeSync(fd);
            }
            if (marker.thenExit) process.exit(1);
            if (marker.thenThrow) {
              throw Object.assign(new Error(marker.thenThrow.message), {
                code: marker.thenThrow.code,
              });
            }
            return {
              value: marker.thenReturn ?? { worker: threadId },
              execMs: 0,
            };
          }
          return { value: { worker: threadId }, execMs: 0 };
        },
        die: () => {
          process.exit(1);
        },
      },
    );
    parentPort!.postMessage({ t: 'ready' });
  } catch (e) {
    parentPort!.postMessage({
      t: 'open-error',
      message: (e as Error).message ?? String(e),
    });
  }
})();
