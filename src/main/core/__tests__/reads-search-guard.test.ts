/**
 * @jest-environment node
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';

import type { AccountId } from '@shared/contracts';

import type { AppDb } from '../../db/app-db';
import { openDbInWorker } from '../../db/worker-client';
import {
  createWorkerEnv,
  WORKER_ENTRY,
} from '../../db/__tests__/worker-test-env';
import { openReads, type Reads } from '../reads';
import {
  createPipeBlocker,
  itPipe,
} from '../../db/__tests__/fixtures/named-pipe-gate';
import { openStore, type CoreStore } from '../store/store';

jest.setTimeout(90_000);

// A really damaged search index, read through the production read worker, the
// production read proxy and the search guard, with the real store's repair.
const deps = {
  encrypt: (s: string) => Buffer.from(s, 'utf8'),
  decrypt: (b: Buffer) => b.toString('utf8'),
  detectLanguages: () => ['eng'],
};

const REPAIRING =
  'the search index is being repaired; text search will work again when it finishes (about 20 minutes on a large library). Listing without search words still works';
const CORRUPT_CODES = ['SQLITE_CORRUPT', 'SQLITE_CORRUPT_VTAB'];

describe('read plane search guard on a really damaged index', () => {
  const env = createWorkerEnv('reads-search-guard');
  let dir: string;
  let dbPath: string;
  let writerDb: AppDb;
  let store: CoreStore;
  let plane: Reads | undefined;
  let readRaw: AppDb | undefined;
  let repairCalls: number;
  let gate: Promise<void>;
  let openGate: () => void;
  const logs: string[] = [];

  /** Overwrites every segment page of the FTS5 table with 0xFF bytes (random
   *  bytes sometimes parse as an empty page and nothing is reported): the
   *  structure record (id 10) and the averages row (id 1) stay, so the table
   *  still opens and a MATCH fails when it reads a page. */
  function damage(table: 'documents_fts' | 'documents_tri'): void {
    const c = new Database(dbPath);
    c.unsafeMode(true); // shadow tables are read-only in defensive mode
    try {
      const rows = c
        .prepare(
          `SELECT id, length(block) AS n FROM ${table}_data WHERE id > 10`,
        )
        .all() as Array<{ id: number; n: number }>;
      const put = c.prepare(`UPDATE ${table}_data SET block = ? WHERE id = ?`);
      for (const r of rows) put.run(Buffer.alloc(r.n, 0xff), r.id);
    } finally {
      c.close();
    }
  }

  async function openPlane(workerFile = WORKER_ENTRY): Promise<Reads> {
    plane = await openReads({
      dbPath,
      workerFile,
      execArgv: env.execArgv,
      writer: store.read,
      weak: false,
      log: (_level, msg) => logs.push(msg),
      repair: async () => {
        repairCalls += 1;
        await gate;
        return store.repairSyncSearchIndex();
      },
      repairState: () => store.searchIndexRepairState(),
    });
    return plane;
  }

  async function waitFor(cond: () => Promise<boolean>): Promise<void> {
    const end = Date.now() + 30_000;
    while (!(await cond())) {
      if (Date.now() > end) throw new Error('timed out waiting for condition');
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  beforeEach(async () => {
    logs.length = 0;
    repairCalls = 0;
    gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiagent-reads-guard-'));
    dbPath = path.join(dir, 'kiagent.db');
    writerDb = await openDbInWorker(dbPath, WORKER_ENTRY, {
      execArgv: env.execArgv,
    });
    store = openStore(writerDb, deps);
    const accountId = (
      await store.createAccount({ source: 'test', identifier: 'me@x' })
    ).id as AccountId;
    const documents = Array.from({ length: 300 }, (_, i) => ({
      externalId: `d${i}`,
      type: 'note',
      title: `Note ${i}`,
      markdown: `invoice number ${i} from the supplier. xylophonecase ${i}. ${'lorem ipsum dolor sit amet '.repeat(40)}`,
      metadata: {},
      createdAt: '2026-01-01T00:00:00Z',
    }));
    await store.commit({ account: accountId, cursor: null, documents });
  });

  afterEach(async () => {
    openGate();
    await plane?.close();
    plane = undefined;
    await readRaw?.close();
    readRaw = undefined;
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  afterAll(() => env.cleanup());

  const corruptReadOf = async (table: 'documents_fts' | 'documents_tri') => {
    damage(table);
    readRaw = await openDbInWorker(dbPath, WORKER_ENTRY, {
      role: 'read',
      execArgv: env.execArgv,
    });
    const text = table === 'documents_fts' ? 'invoice' : 'ylophon';
    return readRaw.proc!('read', { method: 'search', args: [{ text }] });
  };

  it('fixture: a MATCH on a damaged documents_fts rejects with a corrupt code in the production read worker', async () => {
    const err = await corruptReadOf('documents_fts').catch((e) => e);
    expect(CORRUPT_CODES).toContain((err as { code?: string }).code);
  });

  it('fixture: a fuzzy pass over a damaged documents_tri rejects with a corrupt code in the production read worker', async () => {
    const err = await corruptReadOf('documents_tri').catch((e) => e);
    expect(CORRUPT_CODES).toContain((err as { code?: string }).code);
  });

  it('a text search on a damaged index rejects search-index, the index is rebuilt once, and the same search then returns hits', async () => {
    damage('documents_fts');
    const p = await openPlane();
    expect(p.mode()).toBe('reader');
    await expect(p.reads.search({ text: 'invoice' })).rejects.toMatchObject({
      code: 'search-index',
      message: REPAIRING,
    });
    expect(repairCalls).toBe(1);
    openGate();
    await waitFor(async () => {
      try {
        await p.reads.search({ text: 'invoice' });
        return true;
      } catch {
        return false;
      }
    });
    const hits = await p.readsFor('mcp').search({ text: 'invoice', limit: 5 });
    expect(hits).toHaveLength(5);
    expect(repairCalls).toBe(1);
    expect(store.searchIndexRepairState().lastRepairedAt).not.toBeNull();
  });

  it('a text search during the rebuild is refused SEARCH_UNAVAILABLE and a listing without text answers', async () => {
    damage('documents_fts');
    const p = await openPlane();
    await expect(p.reads.search({ text: 'invoice' })).rejects.toMatchObject({
      code: 'search-index',
    });
    // the rebuild is held at its gate: searches are refused, listing works
    await expect(p.reads.search({ text: 'invoice' })).rejects.toMatchObject({
      code: 'SEARCH_UNAVAILABLE',
      message: REPAIRING,
    });
    expect(await p.readsFor('mcp').search({ limit: 3 })).toHaveLength(3);
    expect(repairCalls).toBe(1);
  });

  it('a damaged trigram index reached through the fuzzy pass is repaired the same way', async () => {
    damage('documents_tri');
    const p = await openPlane();
    await expect(p.reads.search({ text: 'ylophon' })).rejects.toMatchObject({
      code: 'search-index',
    });
    expect(repairCalls).toBe(1);
    openGate();
    await waitFor(async () => {
      try {
        await p.reads.search({ text: 'ylophon' });
        return true;
      } catch {
        return false;
      }
    });
    const hits = await p.reads.search({ text: 'ylophon', limit: 5 });
    expect(hits.length).toBeGreaterThan(0);
    expect(repairCalls).toBe(1);
  });

  it('a non-corrupt SQLite error starts no repair', async () => {
    const c = new Database(dbPath);
    c.unsafeMode(true);
    c.exec('DROP TABLE documents_tri');
    c.close();
    const p = await openPlane();
    await expect(p.reads.search({ text: 'ylophon' })).rejects.toMatchObject({
      code: 'SQLITE_ERROR',
    });
    expect(repairCalls).toBe(0);
    expect(store.searchIndexRepairState().running).toBe(false);
  });

  it('with no reader (writer mode) a corrupt text search starts the repair', async () => {
    damage('documents_fts');
    const p = await openPlane(path.join(dir, 'no-such-worker.js'));
    expect(p.mode()).toBe('writer');
    await expect(p.reads.search({ text: 'invoice' })).rejects.toMatchObject({
      code: 'search-index',
    });
    expect(repairCalls).toBe(1);
    await expect(p.reads.search({ text: 'invoice' })).rejects.toMatchObject({
      code: 'SEARCH_UNAVAILABLE',
    });
    expect(await p.reads.search({ limit: 2 })).toHaveLength(2);
    openGate();
    await waitFor(async () => {
      try {
        await p.reads.search({ text: 'invoice' });
        return true;
      } catch {
        return false;
      }
    });
  });
});

describe('read plane: one search queue for every caller', () => {
  const env = createWorkerEnv('reads-shared-queue');
  const blockingEntry = require.resolve(
    '../../db/__tests__/fixtures/blocking-worker-entry.ts',
  );
  let dir: string;
  let plane: Reads | undefined;
  const blockers: Array<ReturnType<typeof createPipeBlocker>> = [];

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiagent-reads-queue-'));
  });
  afterEach(async () => {
    for (const b of blockers) b.release();
    await plane?.close();
    plane = undefined;
    await new Promise<void>((r) => setTimeout(r, 50));
    for (const b of blockers.splice(0)) b.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  afterAll(() => env.cleanup());

  itPipe(
    '(posix: named pipe) readsFor mcp and readsFor renderer share one text search queue',
    async () => {
      const timers: Array<{ ms: number; fire(): void }> = [];
      plane = await openReads({
        dbPath: path.join(dir, 'kiagent.db'),
        workerFile: blockingEntry,
        execArgv: env.execArgv,
        writer: {} as never,
        weak: false,
        log: () => {},
        searchTimer: (fn, ms) => {
          timers.push({ ms, fire: fn });
          return () => {};
        },
      });
      const first = createPipeBlocker({ text: 'blocks the queue' });
      blockers.push(first);
      const running = plane.readsFor('mcp').search(first.marker as never);
      running.catch(() => undefined);
      const end = Date.now() + 20_000;
      while (!first.started()) {
        if (Date.now() > end) throw new Error('first search never started');
        // eslint-disable-next-line no-await-in-loop
        await new Promise((r) => setTimeout(r, 10));
      }
      const second = plane
        .readsFor('renderer')
        .search({ text: 'from the other caller' });
      const outcome = second.then(
        () => null,
        (e: unknown) => e,
      );
      // The second search is still waiting in the shared queue, not in the
      // worker: its waiting limit (the last timer armed) rejects it as busy. On
      // its own queue it would have been dispatched and would only time out.
      timers[timers.length - 1].fire();
      expect(await outcome).toMatchObject({
        code: 'SEARCH_UNAVAILABLE',
        message: 'search is busy; try again in a minute',
      });
    },
  );
});
