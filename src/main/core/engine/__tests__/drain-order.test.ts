import fs from 'fs';
import os from 'os';
import path from 'path';

import type { Change, DocumentInput, Worker } from '@shared/contracts';

import { openDb } from '../../../db/app-db';
import { openStore } from '../../store/store';
import type { CoreStore } from '../../store/store';
import { createEngine } from '../engine';

// The live tail and the re-drives write a change's ledger row and its output
// in opposite orders, on purpose. The tail has a cursor: the ledger row of
// each change is written as soon as its outcome is known and the batch commit
// (output and cursor together) comes last, so a crash in between replays the
// batch. A re-drive has no cursor: the ledger row is its only driver, so it
// is written only after the output is committed.

const doc = (externalId: string, markdown = ''): DocumentInput => ({
  externalId,
  type: 'note',
  title: externalId,
  markdown,
  metadata: {},
  createdAt: null,
});

const until = async (what: string, ok: () => Promise<boolean>) => {
  for (const end = Date.now() + 10_000; Date.now() < end; ) {
    // eslint-disable-next-line no-await-in-loop
    if (await ok()) return;
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => {
      setTimeout(r, 10);
    });
  }
  throw new Error(`timed out waiting for ${what}`);
};

describe('the order of a change’s ledger row and its output', () => {
  let dir: string;
  let store: CoreStore;
  let calls: string[];
  let spy: CoreStore;
  const consumer = 'worker:reader:v1';

  const reader: Worker = {
    name: 'reader',
    version: 1,
    schedule: { every: '30m' },
    matches: (c: Change) =>
      c.kind === 'document' && (c.document.markdown ?? '').length < 4,
    async work(c, session) {
      if (c.kind !== 'document') return 'skip';
      session.enrich({ documentId: c.document.id, markdown: 'read text' });
      return 'done';
    },
  };

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiagent-drain-'));
    store = openStore(await openDb(path.join(dir, 'test.db')), {
      encrypt: (s: string) => Buffer.from(s, 'utf8'),
      decrypt: (b: Buffer) => b.toString('utf8'),
      detectLanguages: () => [],
    });
    calls = [];
    spy = {
      ...store,
      commit: async (batch) => {
        // only this worker's writes; the test's own commits go to `store`
        if ('consumer' in batch && batch.consumer === consumer)
          calls.push(batch.cursor !== undefined ? 'commit+cursor' : 'commit');
        return store.commit(batch);
      },
      ledgerRecord: async (...args) => {
        calls.push('ledgerRecord');
        return store.ledgerRecord(...args);
      },
      ledgerRecordMany: async (...args) => {
        calls.push('ledgerRecordMany');
        return store.ledgerRecordMany(...args);
      },
    };
  });

  afterEach(async () => {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const engine = () =>
    createEngine({
      store: spy,
      sources: { get: () => undefined },
      inference: {
        complete: async () => 'c',
        see: async () => 's',
        read: async () => 'r',
        hear: async () => 'h',
      },
      convert: async (d: DocumentInput) => d,
      logs: { log: () => {} },
    });

  it('the live tail records each change before the commit that carries the output and the cursor', async () => {
    const account = await store.createAccount({
      source: 'test',
      identifier: 'tail',
    });
    const handle = engine().attach(reader);
    try {
      // the consumer is seeded (nothing to seed) and waits at the head
      await until('the consumer to reach the head', async () => {
        const head = await store.headSeq();
        return (await store.consumerCursor(consumer)) >= head;
      });
      calls.length = 0;
      await store.commit({
        account: account.id,
        documents: [doc('one'), doc('two')],
        cursor: 1,
      });
      await until('both documents to be read', async () => {
        const c = await store.ledgerCounts(consumer);
        return c.done === 2 && calls.includes('commit+cursor');
      });
    } finally {
      await handle.stop();
    }
    const first = calls.indexOf('commit+cursor');
    expect(calls.slice(0, first + 1)).toEqual([
      'ledgerRecord',
      'ledgerRecord',
      'commit+cursor',
    ]);
    const one = await store.read.byExternalId(account.id, 'one', 'note');
    expect(one?.markdown).toBe('read text');
  });

  it('a re-drive commits the output first and records the page in one write after it', async () => {
    const account = await store.createAccount({
      source: 'test',
      identifier: 'redrive',
    });
    await store.commit({
      account: account.id,
      documents: [doc('one'), doc('two')],
      cursor: 1,
    });
    for (const id of ['one', 'two']) {
      // eslint-disable-next-line no-await-in-loop
      const d = await store.read.byExternalId(account.id, id, 'note');
      // eslint-disable-next-line no-await-in-loop
      await store.ledgerRecord(consumer, d!.seq, 0, 'deferred');
    }
    await engine().rerunDeferred(reader);
    expect(calls).toEqual(['commit', 'ledgerRecordMany']);
    expect((await store.ledgerCounts(consumer)).done).toBe(2);
  });
});
