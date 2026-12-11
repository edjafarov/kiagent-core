/** @jest-environment node */
// The date range covers the whole memory, not the newest few hundred
// documents: a mailbox of years reported its oldest item as last week's.
import fs from 'fs';
import os from 'os';
import path from 'path';

import type { DocumentInput } from '@shared/contracts';

import { openDb, type AppDb } from '../../../../db/app-db';
import { createCorpusQuery } from '../../../store/corpus-query';
import { openStore, type CoreStore } from '../../../store/store';
import { makeDigitalMemoryInfoTool } from '../digital-memory-info';

const deps = {
  encrypt: (s: string) => Buffer.from(s, 'utf8'),
  decrypt: (b: Buffer) => b.toString('utf8'),
  detectLanguages: () => ['eng'],
};

const mail = (n: number, createdAt: string): DocumentInput => ({
  externalId: `m${n}`,
  type: 'email.thread',
  title: `mail ${n}`,
  markdown: `mail ${n}`,
  metadata: {},
  createdAt,
});

describe('digital_memory_info date range', () => {
  let dir: string;
  let db: AppDb;
  let store: CoreStore;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiagent-dmi-range-'));
    db = await openDb(path.join(dir, 'test.db'));
    store = openStore(db, deps);
  });

  afterEach(async () => {
    await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('reports the oldest and newest document of a memory larger than the sample', async () => {
    const big = (
      await store.createAccount({ source: 'ms365', identifier: 'a@x' })
    ).id;
    const small = (
      await store.createAccount({ source: 'gmail', identifier: 'b@x' })
    ).id;
    const recent: DocumentInput[] = [];
    for (let i = 0; i < 600; i += 1) {
      const day = String(1 + (i % 28)).padStart(2, '0');
      recent.push(mail(i, `2026-11-${day}T10:00:00.000Z`));
    }
    await store.commit({
      account: big,
      cursor: null,
      documents: [...recent, mail(9000, '2019-03-04T08:00:00.000Z')],
    });
    await store.commit({
      account: small,
      cursor: null,
      documents: [mail(9001, '2027-01-15T09:00:00.000Z')],
    });

    const info = makeDigitalMemoryInfoTool(createCorpusQuery(db).query);
    expect((await info()).date_range).toEqual({
      oldest: '2019-03-04T08:00:00.000Z',
      newest: '2027-01-15T09:00:00.000Z',
    });
  });

  it('never reports a total below the count: a stored 20061 of 8954 reads as 20061 of 20061', async () => {
    const acc = (
      await store.createAccount({ source: 'ms365', identifier: 'a@x' })
    ).id;
    await store.commit({
      account: acc,
      cursor: 1,
      documents: [],
      status: 'live',
      progress: { done: 20061, totalEstimate: 8954, itemBased: true },
    });
    const info = makeDigitalMemoryInfoTool(createCorpusQuery(db).query);
    const [row] = (await info()).accounts;
    expect(row.backfill_done_count).toBe(20061);
    expect(row.backfill_total_estimate).toBe(20061);
  });

  it('has no range when the memory is empty', async () => {
    await store.createAccount({ source: 'gmail', identifier: 'b@x' });
    const info = makeDigitalMemoryInfoTool(createCorpusQuery(db).query);
    expect((await info()).date_range).toEqual({ oldest: null, newest: null });
  });
});
