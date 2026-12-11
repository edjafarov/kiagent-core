/** @jest-environment node */
// from:/to:/participant:/label: listings walk docs_recency_people in date
// order and stop at the page, instead of reading every document's metadata
// (15-18 s on a 14 GB corpus). Production corpora carry no ANALYZE stats, so
// the plan is pinned here on a fresh database.
import fs from 'fs';
import os from 'os';
import path from 'path';

import type { AccountId, DocumentInput } from '@shared/contracts';

import { openDb, type AppDb } from '../../../db/app-db';
import { createCorpusQuery } from '../corpus-query';
import { openStore, type CoreStore } from '../store';

const deps = {
  encrypt: (s: string) => Buffer.from(s, 'utf8'),
  decrypt: (b: Buffer) => b.toString('utf8'),
  detectLanguages: () => ['eng'],
};

const mail = (
  id: string,
  createdAt: string,
  metadata: Record<string, unknown>,
): DocumentInput => ({
  externalId: id,
  type: 'email.thread',
  title: id,
  markdown: id,
  metadata,
  createdAt,
});

const NOW = new Date('2026-12-11T12:00:00.000Z');

describe('corpus query: people and label filters use the recency people index', () => {
  let dir: string;
  let db: AppDb;
  let store: CoreStore;
  let acc: AccountId;
  let sqls: Array<{ sql: string; params: unknown }>;
  let query: ReturnType<typeof createCorpusQuery>['query'];

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiagent-cq-people-'));
    db = await openDb(path.join(dir, 'test.db'));
    store = openStore(db, deps);
    acc = (await store.createAccount({ source: 'gmail', identifier: 'a@x' }))
      .id;
    const other = (
      await store.createAccount({ source: 'gmail', identifier: 'b@x' })
    ).id;
    await store.commit({
      account: acc,
      cursor: null,
      documents: [
        mail('old from sebastian', '2026-11-01T10:00:00.000Z', {
          from: 'Sebastian S <seb@x.de>',
          to: 'me@x',
          labels: ['INBOX'],
        }),
        mail('new from sebastian', '2026-12-10T10:00:00.000Z', {
          from: 'Sebastian S <seb@x.de>',
          to: 'me@x',
          cc: 'Marcel <marcel@y.de>',
          labels: ['INBOX', 'IMPORTANT'],
        }),
        mail('from someone else', '2026-12-09T10:00:00.000Z', {
          from: 'Other <o@z>',
          to: 'me@x',
          labels: ['SENT'],
        }),
      ],
    });
    await store.commit({
      account: other,
      cursor: null,
      documents: [
        mail('other account from sebastian', '2026-12-11T09:00:00.000Z', {
          from: 'Sebastian S <seb@x.de>',
          labels: ['INBOX'],
        }),
      ],
    });
    sqls = [];
    const spy = {
      ...db,
      all: (sql: string, params?: never) => {
        sqls.push({ sql, params });
        return db.all(sql, params);
      },
    } as AppDb;
    query = createCorpusQuery(spy, { now: () => NOW }).query;
  });

  afterEach(async () => {
    await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const plans = async () => {
    const listings = sqls.filter((s) => /ORDER BY COALESCE/.test(s.sql));
    expect(listings.length).toBeGreaterThan(0);
    const out: string[] = [];
    for (const l of listings) {
      const plan = (await db.all(
        `EXPLAIN QUERY PLAN ${l.sql}`,
        l.params as never,
      )) as unknown as Array<{ detail: string }>;
      out.push(plan.map((p) => p.detail).join(' | '));
    }
    return out;
  };

  const shapes: Array<[string, Record<string, unknown>]> = [
    ['from', { people: { from: ['sebastian'] } }],
    ['to', { people: { to: ['me@x'] } }],
    ['participant', { people: { participant: ['marcel'] } }],
    ['label', { label: ['inbox'] }],
    [
      'from with an account and a type',
      { people: { from: ['sebastian'] }, type: 'email.thread' },
    ],
  ];

  for (const order of ['newest', 'nearest'] as const) {
    for (const [name, filter] of shapes) {
      test(`${name}, ${order} first: walks docs_recency_people in date order`, async () => {
        const withAccount = name.includes('account') ? { account: acc } : {};
        await query.search({
          ...filter,
          ...withAccount,
          orderBy: order,
          limit: 5,
        });
        for (const detail of await plans()) {
          expect(detail).toContain('docs_recency_people');
          // The date order comes from the index; only the id tie-break may sort.
          expect(detail).not.toContain('USE TEMP B-TREE FOR ORDER BY');
        }
      });
    }
  }

  test('an account and type with a person still return only that account and type', async () => {
    const docs = await query.search({
      people: { from: ['sebastian'] },
      account: acc,
      type: 'email.thread',
      orderBy: 'newest',
      limit: 5,
    });
    expect(docs.map((d) => d.title)).toEqual([
      'new from sebastian',
      'old from sebastian',
    ]);
  });

  test('a label matches the whole quoted label only, newest first', async () => {
    const docs = await query.search({ label: ['inbox'], orderBy: 'newest' });
    expect(docs.map((d) => d.title)).toEqual([
      'other account from sebastian',
      'new from sebastian',
      'old from sebastian',
    ]);
  });
});
