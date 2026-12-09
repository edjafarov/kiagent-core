/**
 * Tests that block a worker thread in a native read use a named pipe made with
 * `mkfifo`, which Windows does not have. Define those cases with `itPipe` and
 * keep "(posix: named pipe)" in their names; every other case stays portable.
 * The platform check runs once, when the test file is defined.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const itPipe: jest.It = process.platform === 'win32' ? it.skip : it;

/** A call marker for fixtures/blocking-worker-entry.ts: the worker blocks on a
 *  named pipe until `release()`. Call `cleanup()` after the worker has ended. */
export function createPipeBlocker(extra: object = {}) {
  const fifo = path.join(
    os.tmpdir(),
    `kiagent-blocker-${process.pid}-${Math.random().toString(36).slice(2)}`,
  );
  execFileSync('mkfifo', [fifo]);
  const started = `${fifo}.started`;
  const fd = fs.openSync(fifo, 'r+');
  return {
    marker: { fifo, started, ...extra },
    started: () => fs.existsSync(started),
    release() {
      try {
        fs.writeSync(fd, Buffer.from([1]));
      } catch {
        // closed
      }
    },
    cleanup() {
      try {
        fs.closeSync(fd);
      } catch {
        // closed
      }
      fs.rmSync(fifo, { force: true });
      fs.rmSync(started, { force: true });
    },
  };
}
