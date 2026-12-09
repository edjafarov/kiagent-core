/**
 * Run as its own node process by db-worker-set-aside.test.ts. Opens a DB worker
 * on the blocking fixture, blocks it inside a native read, sets that worker
 * aside, closes the handle, prints `closed` and then does nothing. When
 * nothing but the detached, still blocked worker thread is left, the event loop
 * empties and `beforeExit` fires: the script prints `idle`. (A worker that is
 * ref'd keeps the loop alive, so `idle` never comes. Node's final teardown
 * still joins a thread stuck in a native call; that is outside this test.)
 *
 * argv: dbPath workerEntry fifo startedFile; env WORKER_EXEC_ARGV (JSON).
 */
import fs from 'node:fs';
import { openDbInWorker } from '../../worker-client';

const [dbPath, entry, fifo, started] = process.argv.slice(2);

process.once('beforeExit', () => console.log('idle'));

(async () => {
  const db = await openDbInWorker(dbPath, entry, {
    execArgv: JSON.parse(process.env.WORKER_EXEC_ARGV ?? '[]'),
  });
  void (
    db.proc!('read', {
      method: 'm',
      args: [{ fifo, started }],
    }) as Promise<unknown>
  ).catch(() => undefined);
  const end = Date.now() + 15_000;
  while (!fs.existsSync(started)) {
    if (Date.now() > end) throw new Error('blocked call never started');
    await new Promise((r) => setTimeout(r, 10));
  }
  if (!db.setAside!()) throw new Error('setAside returned null');
  await db.close();
  console.log('closed');
})().catch((e) => {
  console.error(e);
  process.exit(2);
});
