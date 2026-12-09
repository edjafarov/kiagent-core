import fs from 'fs';
import os from 'os';
import path from 'path';

import Database from 'better-sqlite3';

import type { AccountId, Change, DocumentInput } from '@shared/contracts';
import type { AttentionItemWire } from '@shared/attention';

import { openDb, type AppDb } from '../../../db/app-db';
import { createAttentionService } from '../../../attention/service';
import { openStore } from '../store';
import type { CoreStore } from '../store';

const deps = {
  encrypt: (s: string) => Buffer.from(s, 'utf8'),
  decrypt: (b: Buffer) => b.toString('utf8'),
  detectLanguages: () => ['eng'],
};

function doc(
  externalId: string,
  over: Partial<DocumentInput> = {},
): DocumentInput {
  return {
    externalId,
    type: 'note',
    title: `Title ${externalId}`,
    markdown: `Body of ${externalId} with searchable words`,
    metadata: {},
    createdAt: '2026-01-01T00:00:00Z',
    ...over,
  };
}

describe('store', () => {
  let dir: string;
  let db: AppDb;
  let store: CoreStore;
  let accountId: AccountId;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiagent-store-'));
    db = await openDb(path.join(dir, 'test.db'));
    store = openStore(db, deps);
    const account = await store.createAccount({
      source: 'test',
      identifier: 'me@example.com',
    });
    accountId = account.id;
  });

  afterEach(async () => {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('pages live documents by stable id, clamps limits, filters types, and skips archives', async () => {
    await store.commit({
      account: accountId,
      documents: [doc('a'), doc('b'), doc('c', { type: 'email.thread' })],
      cursor: 1,
    });
    const first = await store.read.documentPage!({
      limit: 1000,
      types: ['note', 'email.thread'],
    });
    expect(first).toHaveLength(3);
    expect(first.map((d) => d.id)).toEqual([...first.map((d) => d.id)].sort());
    await store.commit({
      account: accountId,
      documents: [],
      deletions: [{ externalId: 'b', type: 'note' }],
      cursor: 2,
    });
    const live = await store.read.documentPage!({
      limit: 100,
      types: ['note'],
    });
    expect(live.every((d) => d.externalId !== 'b')).toBe(true);
    expect(
      await store.read.documentPage!({ limit: 100, types: ['missing'] }),
    ).toEqual([]);
    expect(
      await store.read.documentPage!({ limit: 0, types: ['note'] }),
    ).toEqual([]);
  });

  it('supports keyset paging after insertion without repeating an id', async () => {
    await store.commit({
      account: accountId,
      documents: [doc('a'), doc('b')],
      cursor: 1,
    });
    const first = await store.read.documentPage!({ limit: 1, types: ['note'] });
    await store.commit({
      account: accountId,
      documents: [doc('c')],
      cursor: 2,
    });
    const rest = await store.read.documentPage!({
      afterId: first[0].id,
      limit: 100,
      types: ['note'],
    });
    expect(rest.some((d) => d.id === first[0].id)).toBe(false);
  });

  it('afterSeq pages by seq, ascending, and includes archived rows', async () => {
    await store.commit({
      account: accountId,
      documents: [doc('a'), doc('b'), doc('c')],
      cursor: 1,
    });
    await store.commit({
      account: accountId,
      documents: [],
      deletions: [{ externalId: 'b', type: 'note' }],
      cursor: 2,
    });
    const all = await store.read.documentPage!({
      afterSeq: 0,
      limit: 100,
      types: ['note'],
    });
    const seqs = all.map((d) => d.seq);
    expect([...seqs].sort((x, y) => x - y)).toEqual(seqs);
    const b = all.find((d) => d.externalId === 'b')!;
    expect(b.archivedAt).not.toBeNull();
    expect(all[all.length - 1].externalId).toBe('b'); // archived last → highest seq
    const after = await store.read.documentPage!({
      afterSeq: all[0].seq,
      limit: 100,
      types: ['note'],
    });
    expect(after.map((d) => d.externalId)).not.toContain(all[0].externalId);
  });

  it('afterSeq returns a document again after its content changes', async () => {
    await store.commit({
      account: accountId,
      documents: [doc('a')],
      cursor: 1,
    });
    const [first] = await store.read.documentPage!({
      afterSeq: 0,
      limit: 10,
      types: ['note'],
    });
    await store.commit({
      account: accountId,
      documents: [doc('a', { markdown: 'Changed body of a' })],
      cursor: 2,
    });
    const again = await store.read.documentPage!({
      afterSeq: first.seq,
      limit: 10,
      types: ['note'],
    });
    expect(again.map((d) => d.externalId)).toEqual(['a']);
  });

  it('topLevel pages only documents without a parent, in both modes', async () => {
    await store.commit({
      account: accountId,
      documents: [
        doc('a'),
        doc('b', { parent: { externalId: 'a', type: 'note' } }),
      ],
      cursor: 1,
    });
    const bySeq = await store.read.documentPage!({
      afterSeq: 0,
      limit: 100,
      types: ['note'],
      topLevel: true,
    });
    expect(bySeq.map((d) => d.externalId)).toEqual(['a']);
    const byId = await store.read.documentPage!({
      limit: 100,
      types: ['note'],
      topLevel: true,
    });
    expect(byId.map((d) => d.externalId)).toEqual(['a']);
    const all = await store.read.documentPage!({
      afterSeq: 0,
      limit: 100,
      types: ['note'],
    });
    expect(all).toHaveLength(2);
  });

  it('commits documents with cursor atomically and feeds them in order', async () => {
    await store.commit({
      account: accountId,
      documents: [
        doc('a'),
        doc('b', { parent: { externalId: 'a', type: 'note' } }),
      ],
      cursor: { page: 1 },
      status: 'backfilling',
    });

    const acc = await store.account(accountId);
    expect(acc?.cursor).toEqual({ page: 1 });
    expect(acc?.status).toBe('backfilling');

    const a = await store.read.byExternalId(accountId, 'a', 'note');
    const b = await store.read.byExternalId(accountId, 'b', 'note');
    expect(a).not.toBeNull();
    expect(b?.parentId).toBe(a?.id); // parent resolved in-transaction
    expect(a?.languages).toEqual(['eng']);
  });

  it('reconciles parent refs when a child is committed before its parent in the same batch', async () => {
    await store.commit({
      account: accountId,
      documents: [
        doc('child', { parent: { externalId: 'parent', type: 'note' } }),
        doc('parent'),
      ],
      cursor: 1,
    });
    const parent = await store.read.byExternalId(accountId, 'parent', 'note');
    const child = await store.read.byExternalId(accountId, 'child', 'note');
    expect(child?.parentId).toBe(parent?.id); // resolved by the post-batch reconcile pass, not left null
  });

  it('reparents a document whose content is unchanged (content_hash excludes parent)', async () => {
    await store.commit({
      account: accountId,
      documents: [
        doc('p1'),
        doc('a', { parent: { externalId: 'p1', type: 'note' } }),
      ],
      cursor: 1,
    });
    const before = await store.read.byExternalId(accountId, 'a', 'note');
    await store.commit({
      account: accountId,
      documents: [doc('p2')],
      cursor: 2,
    });
    // Byte-identical to the first commit of 'a' — only parent differs.
    await store.commit({
      account: accountId,
      documents: [doc('a', { parent: { externalId: 'p2', type: 'note' } })],
      cursor: 3,
    });
    const p2 = await store.read.byExternalId(accountId, 'p2', 'note');
    const after = await store.read.byExternalId(accountId, 'a', 'note');
    expect(after?.parentId).toBe(p2?.id);
    expect(after!.seq).toBeGreaterThan(before!.seq);
  });

  it('fully unchanged doc (same content, same parent) re-committed causes no seq churn', async () => {
    await store.commit({
      account: accountId,
      documents: [
        doc('p1'),
        doc('a', { parent: { externalId: 'p1', type: 'note' } }),
      ],
      cursor: 1,
    });
    const before = await store.read.byExternalId(accountId, 'a', 'note');
    await store.commit({
      account: accountId,
      documents: [doc('a', { parent: { externalId: 'p1', type: 'note' } })],
      cursor: 2,
    });
    const after = await store.read.byExternalId(accountId, 'a', 'note');
    expect(after?.seq).toBe(before?.seq);
  });

  it('is idempotent: unchanged content produces no feed churn', async () => {
    await store.commit({
      account: accountId,
      documents: [doc('a')],
      cursor: 1,
    });
    const head1 = await store.headSeq();
    await store.commit({
      account: accountId,
      documents: [doc('a')],
      cursor: 2,
    });
    const head2 = await store.headSeq();
    // #135: nothing lands — the document is unchanged and the account's
    // sync tick (60 s) has not elapsed, so no account change row either.
    expect(head2 - head1).toBe(0);
  });

  it('archives upstream deletions and hides them from default queries', async () => {
    await store.commit({
      account: accountId,
      documents: [doc('a'), doc('b')],
      cursor: 1,
    });
    await store.commit({
      account: accountId,
      documents: [],
      deletions: [{ externalId: 'a', type: 'note' }],
      cursor: 2,
    });
    expect(await store.read.count({ account: accountId })).toBe(1);
    expect(
      await store.read.count({ account: accountId, includeArchived: true }),
    ).toBe(2);
    const gone = await store.read.byExternalId(accountId, 'a', 'note');
    expect(gone?.archivedAt).not.toBeNull();
  });

  it('liveRefs: lists (externalId, type, seq) for non-archived documents only — the reconcile diff surface', async () => {
    await store.commit({
      account: accountId,
      documents: [doc('a'), doc('b'), doc('c', { type: 'attachment' })],
      cursor: 1,
    });
    await store.commit({
      account: accountId,
      documents: [],
      deletions: [{ externalId: 'a', type: 'note' }],
      cursor: 2,
    });

    const refs = await store.liveRefs(accountId);
    const stripped = refs
      .map(({ externalId, type }) => ({ externalId, type }))
      .sort((x, y) => x.externalId.localeCompare(y.externalId));
    expect(stripped).toEqual([
      { externalId: 'b', type: 'note' },
      { externalId: 'c', type: 'attachment' },
    ]);
    // seq lets reconcilePass exclude documents committed after its listing
    // snapshot was taken (the TOCTOU guard in engine.ts) — every live ref
    // must carry one.
    expect(refs.every((r) => typeof r.seq === 'number' && r.seq > 0)).toBe(
      true,
    );
  });

  it('liveRefs: keyset-pages by (externalId, type) — no gaps or repeats across the seam', async () => {
    await store.commit({
      account: accountId,
      documents: [
        doc('a'),
        doc('b'),
        doc('c'),
        doc('c', { type: 'attachment' }),
        doc('d'),
      ],
      cursor: 1,
    });

    const seen: Array<{ externalId: string; type: string }> = [];
    let after: { externalId: string; type: string } | null = null;
    for (;;) {
      // eslint-disable-next-line no-await-in-loop
      const page = await store.liveRefs(accountId, after, 2);
      expect(page.length).toBeLessThanOrEqual(2);
      if (page.length === 0) break;
      seen.push(...page.map(({ externalId, type }) => ({ externalId, type })));
      if (page.length < 2) break;
      const last = page[page.length - 1];
      after = { externalId: last.externalId, type: last.type };
    }

    // The compound cursor is what makes this safe: 'c' exists under two types,
    // so paging on externalId alone would either drop one or repeat it.
    expect(seen).toEqual([
      { externalId: 'a', type: 'note' },
      { externalId: 'b', type: 'note' },
      { externalId: 'c', type: 'attachment' },
      { externalId: 'c', type: 'note' },
      { externalId: 'd', type: 'note' },
    ]);
    // Unpaged callers are unchanged — the whole set, one reply.
    expect(await store.liveRefs(accountId)).toHaveLength(5);
  });

  it('purges archived documents with tombstones into the feed', async () => {
    await store.commit({
      account: accountId,
      documents: [doc('a')],
      cursor: 1,
    });
    await store.commit({
      account: accountId,
      documents: [],
      deletions: [{ externalId: 'a', type: 'note' }],
      cursor: 2,
    });
    await store.commit({ purgeArchived: { before: '2999-01-01' } });
    expect(
      await store.read.count({ account: accountId, includeArchived: true }),
    ).toBe(0);

    const changes: Change[] = [];
    for await (const batch of store.feed(0)) {
      changes.push(...batch);
      if (changes.some((c) => c.kind === 'purge')) break;
    }
    expect(changes.some((c) => c.kind === 'purge')).toBe(true);
  });

  it('purges only what was archived before the cutoff', async () => {
    // Every other purge test uses a far-future `before`, so nothing pinned
    // the one property the retention window exists for: an archived document
    // is RECOVERABLE until its window runs out. A clock-injected store lets
    // the two archives sit on either side of the cutoff deterministically —
    // wall-clock timestamps a millisecond apart would flake.
    const clock = { at: '2026-01-01T00:00:00.000Z' };
    const dated = openStore(await openDb(path.join(dir, 'dated.db')), {
      ...deps,
      now: () => clock.at,
    });
    try {
      const acc = await dated.createAccount({
        source: 'test',
        identifier: 'dated@example.com',
      });
      await dated.commit({
        account: acc.id,
        documents: [
          doc('old', { markdown: 'zulu-old body' }),
          doc('recent', { markdown: 'zulu-recent body' }),
        ],
        cursor: null,
      });

      clock.at = '2026-02-01T00:00:00.000Z'; // outside a 30-day window at sweep time
      await dated.commit({
        account: acc.id,
        documents: [],
        deletions: [{ externalId: 'old', type: 'note' }],
        cursor: null,
      });
      clock.at = '2026-03-20T00:00:00.000Z'; // inside it
      await dated.commit({
        account: acc.id,
        documents: [],
        deletions: [{ externalId: 'recent', type: 'note' }],
        cursor: null,
      });

      // Where a 30-day sweep run on 2026-04-01 puts its cutoff. Spelled out
      // rather than imported from `boot`: this test pins that the STORE
      // honours `before`, and dragging the whole platform module into a store
      // unit test to compute one date would be a poor trade. The derivation
      // itself is pinned in `archive-sweep.test.ts`.
      await dated.commit({
        purgeArchived: { before: '2026-03-02T00:00:00.000Z' },
      });

      const left = await dated.read.search({
        account: acc.id,
        includeArchived: true,
      });
      expect(left.map((d) => d.externalId)).toEqual(['recent']);
      // The destroyed row took its search-index entries with it; the spared
      // one kept them, so it is still revivable in place.
      expect(
        await dated.read.search({ text: 'zulu-old', includeArchived: true }),
      ).toHaveLength(0);
      expect(
        await dated.read.search({ text: 'zulu-recent', includeArchived: true }),
      ).toHaveLength(1);
    } finally {
      await dated.close();
    }
  });

  describe('removedPage and missing', () => {
    const archiveAndPurge = async (externalId: string, cursor: number) => {
      await store.commit({
        account: accountId,
        documents: [],
        deletions: [{ externalId, type: 'note' }],
        cursor,
      });
      await store.commit({ purgeArchived: { before: '2999-01-01' } });
    };
    const idOf = async (externalId: string) =>
      (await store.read.byExternalId(accountId, externalId, 'note'))!.id;

    it('lists purged documents and removed accounts after the cursor, oldest first, and says where to carry on', async () => {
      await store.commit({
        account: accountId,
        documents: [doc('a'), doc('b'), doc('c')],
        cursor: 1,
      });
      const a = await idOf('a');
      const b = await idOf('b');
      const start = await store.headSeq();
      // Nothing removed yet: an empty page that moves the cursor to the head.
      expect(await store.read.removedPage!({ afterSeq: 0, limit: 10 })).toEqual(
        { complete: true, items: [], next: start },
      );

      await archiveAndPurge('a', 2);
      await archiveAndPurge('b', 3);
      await store.commit({ removeAccount: accountId });
      const head = await store.headSeq();

      const all = await store.read.removedPage!({ afterSeq: start, limit: 10 });
      expect(all.items.map((i) => [i.kind, i.id])).toEqual([
        ['document', a],
        ['document', b],
        ['account', accountId],
      ]);
      expect(all.items.map((i) => i.seq)).toEqual(
        [...all.items.map((i) => i.seq)].sort((x, y) => x - y),
      );
      expect(all.complete).toBe(true);
      expect(all.next).toBe(head);

      // A full page stops at its last item, and the next page starts there.
      const first = await store.read.removedPage!({
        afterSeq: start,
        limit: 2,
      });
      expect(first.items.map((i) => i.id)).toEqual([a, b]);
      expect(first.next).toBe(first.items[1].seq);
      const rest = await store.read.removedPage!({
        afterSeq: first.next,
        limit: 2,
      });
      expect(rest.items.map((i) => i.id)).toEqual([accountId]);
      expect(rest.next).toBe(head);
    });

    it('an archived document is not a removal: only the purge is', async () => {
      await store.commit({
        account: accountId,
        documents: [doc('a')],
        cursor: 1,
      });
      await store.commit({
        account: accountId,
        documents: [],
        deletions: [{ externalId: 'a', type: 'note' }],
        cursor: 2,
      });
      expect(
        (await store.read.removedPage!({ afterSeq: 0, limit: 10 })).items,
      ).toEqual([]);
    });

    it('a cursor behind the pruned part of the log is told the page is not complete', async () => {
      await store.commit({
        account: accountId,
        documents: [doc('a'), doc('b')],
        cursor: 1,
      });
      await archiveAndPurge('a', 2);
      const mid = await store.headSeq();
      await archiveAndPurge('b', 3);
      const head = await store.headSeq();
      // Pruning publishes its floor, then deletes what is below it.
      await store.publishChangesFloor(mid);
      await store.deleteChangesBelow(mid, 1_000);

      const behind = await store.read.removedPage!({ afterSeq: 0, limit: 10 });
      expect(behind.complete).toBe(false);
      expect(behind.next).toBe(head);
      const caughtUp = await store.read.removedPage!({
        afterSeq: mid,
        limit: 10,
      });
      expect(caughtUp.complete).toBe(true);
      expect(caughtUp.items).toHaveLength(1);
    });

    it('missing names the ids that have no document; an archived one still has', async () => {
      await store.commit({
        account: accountId,
        documents: [doc('a'), doc('b'), doc('c')],
        cursor: 1,
      });
      const a = await idOf('a');
      const b = await idOf('b');
      const c = await idOf('c');
      await archiveAndPurge('a', 2);
      await store.commit({
        account: accountId,
        documents: [],
        deletions: [{ externalId: 'b', type: 'note' }],
        cursor: 3,
      });
      expect(
        await store.read.missing!([a, b, c, 'never-existed' as never, a]),
      ).toEqual([a, 'never-existed']);
      expect(await store.read.missing!([])).toEqual([]);
    });
  });

  it('removeAccount cascades: documents, vault, account, FTS rows, one tombstone', async () => {
    await store.vault.save(accountId, { accessToken: 'tok' });
    await store.commit({
      account: accountId,
      documents: [doc('a', { markdown: 'zanzibar expedition ledger' })],
      cursor: 1,
    });
    expect(await store.read.search({ text: 'zanzibar' })).toHaveLength(1);
    await store.commit({ removeAccount: accountId });

    expect(await store.account(accountId)).toBeNull();
    expect(await store.vault.load(accountId)).toBeNull();
    expect(await store.read.count({ includeArchived: true })).toBe(0);
    expect(await store.read.search({ text: 'zanzibar' })).toHaveLength(0);

    const changes: Change[] = [];
    for await (const batch of store.feed(0)) {
      changes.push(...batch);
      if (changes.some((c) => c.kind === 'accountRemoved')) break;
    }
    expect(changes.some((c) => c.kind === 'accountRemoved')).toBe(true);
  });

  it('searches with FTS and returns snippets', async () => {
    await store.commit({
      account: accountId,
      documents: [
        doc('a', { markdown: 'the quarterly budget review meeting notes' }),
        doc('b', { markdown: 'photos from the beach holiday' }),
      ],
      cursor: 1,
    });
    const hits = await store.read.search({ text: 'budget review' });
    expect(hits).toHaveLength(1);
    expect(hits[0].externalId).toBe('a');
    expect(hits[0].snippet).toContain('budget');
  });

  it('search: no-text listing orders by document date, not write order', async () => {
    // Commit in newest-first order — exactly what a Gmail backfill does —
    // so write order (updated_at) is the REVERSE of document date.
    await store.commit({
      account: accountId,
      documents: [doc('new', { createdAt: '2026-07-01T00:00:00Z' })],
      cursor: 1,
    });
    await store.commit({
      account: accountId,
      documents: [doc('old', { createdAt: '2026-01-05T00:00:00Z' })],
      cursor: 2,
    });
    await store.commit({
      account: accountId,
      documents: [doc('mid', { createdAt: '2026-03-15T00:00:00Z' })],
      cursor: 3,
    });
    const hits = await store.read.search({});
    expect(hits.map((h) => h.externalId)).toEqual(['new', 'mid', 'old']);
  });

  it('search: fromDate/toDate bound the document origin date', async () => {
    await store.commit({
      account: accountId,
      documents: [
        doc('jan', { createdAt: '2026-01-10T00:00:00Z' }),
        doc('jun', { createdAt: '2026-06-25T00:00:00Z', markdown: 'budget' }),
        doc('jul', { createdAt: '2026-07-02T00:00:00Z' }),
        // Undated → falls back to ingested_at (now), outside the range below.
        doc('undated', { createdAt: null }),
      ],
      cursor: 1,
    });
    const listed = await store.read.search({
      fromDate: '2026-06-23T00:00:00Z',
      toDate: '2026-06-30T00:00:00Z',
    });
    expect(listed.map((h) => h.externalId)).toEqual(['jun']);

    const fts = await store.read.search({
      text: 'budget',
      fromDate: '2026-06-23T00:00:00Z',
      toDate: '2026-06-30T00:00:00Z',
    });
    expect(fts.map((h) => h.externalId)).toEqual(['jun']);

    const ftsExcluded = await store.read.search({
      text: 'budget',
      toDate: '2026-06-01T00:00:00Z',
    });
    expect(ftsExcluded).toEqual([]);
  });

  it('search: boolean query syntax — OR, negation, phrase, prefix, groups', async () => {
    await store.commit({
      account: accountId,
      documents: [
        doc('a', { markdown: 'the quarterly budget review meeting' }),
        doc('b', { markdown: 'photos from the beach holiday' }),
        doc('c', { markdown: 'budget for the beach house' }),
      ],
      cursor: 1,
    });
    const ids = async (text: string) =>
      (await store.read.search({ text })).map((h) => h.externalId).sort();

    expect(await ids('budget beach')).toEqual(['c']); // implicit AND
    expect(await ids('budget OR beach')).toEqual(['a', 'b', 'c']);
    expect(await ids('budget -beach')).toEqual(['a']);
    expect(await ids('budget NOT beach')).toEqual(['a']);
    expect(await ids('"budget review"')).toEqual(['a']); // adjacent phrase
    expect(await ids('"review budget"')).toEqual([]); // reversed — not adjacent
    expect(await ids('budg*')).toEqual(['a', 'c']); // prefix
    expect(await ids('(budget OR holiday) -review')).toEqual(['b', 'c']);
    // lowercase or/and/not are plain terms, not operators
    expect(await ids('budget or beach')).toEqual([]);
  });

  it('search: malformed queries throw descriptive errors, never FTS5 ones', async () => {
    await store.commit({
      account: accountId,
      documents: [doc('a')],
      cursor: 1,
    });
    await expect(store.read.search({ text: '-beach' })).rejects.toThrow(
      /needs at least one positive term/,
    );
    await expect(store.read.search({ text: '(budget' })).rejects.toThrow(
      /missing closing/,
    );
    await expect(store.read.search({ text: 'budget)' })).rejects.toThrow(
      /unmatched/,
    );
    // Raw FTS5 footguns are neutralized by quoting, not thrown:
    const hits = await store.read.search({ text: 'colon: near "unclosed' });
    expect(Array.isArray(hits)).toBe(true);
  });

  it('worker emissions commit atomically with the consumer cursor', async () => {
    await store.commit({
      consumer: 'worker:summarizer:v1',
      cursor: 42,
      documents: [doc('summary-1', { type: 'summary' })],
    });
    expect(await store.consumerCursor('worker:summarizer:v1')).toBe(42);
    const synthetic = (await store.read.accounts()).find(
      (a) => a.source === 'worker',
    );
    expect(synthetic?.identifier).toBe('worker:summarizer:v1');
    expect(await store.read.count({ type: 'summary' })).toBe(1);
  });

  it('persists credentials encrypted and consents append-only', async () => {
    await store.vault.save(accountId, {
      accessToken: 't1',
      refreshToken: 'r1',
    });
    expect(await store.vault.load(accountId)).toEqual({
      accessToken: 't1',
      refreshToken: 'r1',
    });

    await store.consents.record({
      extensionId: 'ext-1',
      caps: ['query'],
      manifestVersion: '1.0.0',
      grantedAt: '2026-01-01T00:00:00Z',
      pages: false,
      fileRoots: [],
    });
    await store.consents.record({
      extensionId: 'ext-1',
      caps: ['query', 'net'],
      manifestVersion: '1.1.0',
      grantedAt: '2026-02-01T00:00:00Z',
      pages: false,
      fileRoots: [],
    });
    const latest = await store.consents.latest('ext-1');
    expect(latest?.caps).toEqual(['query', 'net']);
  });

  it('enrich: updates markdown + merged metadata, reindexes FTS, one feed change', async () => {
    await store.commit({
      account: accountId,
      documents: [
        doc('scan', { markdown: null, metadata: { mime: 'application/pdf' } }),
      ],
      cursor: 1,
    });
    const before = await store.read.byExternalId(accountId, 'scan', 'note');
    const head = await store.headSeq();

    await store.commit({
      consumer: 'worker:vision:v1',
      cursor: 7,
      enrich: [
        {
          documentId: before!.id,
          markdown: 'invoice total 42 EUR',
          metadata: { extraction: { engine: 'local-ocr' } },
        },
      ],
    });

    const after = await store.read.document(before!.id);
    expect(after?.markdown).toBe('invoice total 42 EUR');
    expect((after?.metadata as { mime?: string }).mime).toBe('application/pdf'); // merged, not replaced
    expect(
      (after?.metadata as { extraction?: { engine: string } }).extraction
        ?.engine,
    ).toBe('local-ocr');
    expect(after?.contentHash).toBe(before?.contentHash); // untouched — source content still dedupes
    expect(await store.consumerCursor('worker:vision:v1')).toBe(7);
    expect(await store.headSeq()).toBe(head + 1); // exactly one 'document' change

    const hits = await store.read.search({ text: 'invoice' });
    expect(hits.map((h) => h.externalId)).toEqual(['scan']);
  });

  it('enrich: unknown documentId is skipped silently (doc purged since worker read it)', async () => {
    await store.commit({
      consumer: 'worker:vision:v1',
      cursor: 8,
      enrich: [{ documentId: 'no-such-id', markdown: 'x' }],
    });
    expect(await store.consumerCursor('worker:vision:v1')).toBe(8);
  });

  it('re-committing an unchanged needs-ocr file keeps contentHash, extraction and ocrProgress', async () => {
    const a = await store.createAccount({ source: 't', identifier: 'h' });
    const input = {
      externalId: 'p',
      type: 'file',
      title: 'p.pdf',
      markdown: 'text layer',
      url: 'u',
      metadata: {
        mime: 'application/pdf',
        conversion: { status: 'needs-ocr', pages: [2], quality: 1 },
      },
    };
    await store.commit({
      account: a.id,
      documents: [input as never],
      cursor: 1,
    });
    const d1 = (await store.read.byExternalId(a.id, 'p', 'file'))!;
    await store.commit({
      consumer: 'worker:vision:v1',
      cursor: 0,
      enrich: [
        {
          documentId: d1.id,
          markdown: 'ocr merged',
          metadata: { ocrProgress: { pageCount: 2, pages: { 2: 'o' } } },
        },
      ],
    });
    await store.commit({
      account: a.id,
      documents: [input as never],
      cursor: 2,
    });
    const d2 = (await store.read.byExternalId(a.id, 'p', 'file'))!;
    expect(d2.contentHash).toBe(d1.contentHash);
    expect(d2.markdown).toBe('ocr merged');
    expect((d2.metadata as any).ocrProgress).toBeDefined();
  });

  it('extractionStats: counts survive missing partial indexes (degraded boot falls back to the unpinned scan)', async () => {
    await store.commit({
      account: accountId,
      documents: [
        doc('lf-img', {
          type: 'file',
          markdown: null,
          metadata: { ext: 'jpg', size: 12345, absPath: '/x/a.jpg' },
        }),
        doc('done', { metadata: { extraction: { engine: 'local-ocr' } } }),
      ],
      cursor: 1,
    });
    // Simulate ensureQueryIndexes' degrade path (index build failed at boot):
    // drop the indexes the counts are INDEXED BY-pinned to. The store
    // re-prepares per call, so the next extractionStats hits "no query
    // solution" on the pinned SQL and must fall back, not throw.
    const raw = new Database(path.join(dir, 'test.db'));
    raw.exec('DROP INDEX docs_pending_visual; DROP INDEX docs_extracted;');
    raw.close();

    const stats = await store.extractionStats();
    expect(stats.processed).toBe(1);
  });

  it('extractionStats: counts exclude archived/non-image; recent carries filename', async () => {
    await store.commit({
      account: accountId,
      documents: [
        // OCR-eligible, not yet processed: two images + one PDF — shaped
        // like real worker candidates (attachment/file type, no text yet).
        doc('img-1', {
          type: 'attachment',
          markdown: null,
          metadata: { mime: 'image/png', filename: 'scan-1.png' },
        }),
        doc('img-2', {
          type: 'attachment',
          markdown: null,
          metadata: { mime: 'image/jpeg', filename: 'scan-2.jpg' },
        }),
        doc('pdf-1', {
          type: 'file',
          markdown: null,
          metadata: {
            mime: 'application/pdf',
            filename: 'doc.pdf',
            conversion: { status: 'failed' },
          },
        }),
        // Already processed — nested marker, as the vision worker writes it.
        doc('done-1', {
          title: null,
          metadata: {
            mime: 'image/png',
            filename: 'receipt.png',
            extraction: { engine: 'local-ocr', at: '2026-01-02T00:00:00Z' },
          },
        }),
        // Processed but archived — excluded from counts AND recent.
        doc('done-archived', {
          metadata: {
            mime: 'image/png',
            extraction: { engine: 'local-ocr+vlm', at: '2026-01-02T00:00:00Z' },
          },
        }),
        // Non-image doc — not OCR-eligible.
        doc('note-1'),
      ],
      cursor: 1,
    });
    await store.commit({
      account: accountId,
      documents: [],
      deletions: [{ externalId: 'done-archived', type: 'note' }],
      cursor: 2,
    });

    const stats = await store.extractionStats();
    expect(stats.processed).toBe(1); // done-1 only — the archived processed doc excluded
    expect(stats.recent).toHaveLength(1);
    const done = await store.read.byExternalId(accountId, 'done-1', 'note');
    expect(stats.recent[0]).toMatchObject({
      id: done!.id,
      title: null,
      filename: 'receipt.png',
      type: 'note',
      engine: 'local-ocr',
    });
    expect(stats.recent[0].updatedAt).toBe(done!.updatedAt);
  });

  it('extractionStats: recent is newest-first and capped at 10', async () => {
    for (let i = 1; i <= 12; i += 1) {
      // Sequential commits: updated_at is non-decreasing and seq strictly
      // increases, so "newest" is deterministically the last commit.
      // eslint-disable-next-line no-await-in-loop
      await store.commit({
        account: accountId,
        documents: [
          doc(`p-${i}`, {
            metadata: {
              mime: 'image/png',
              extraction: {
                engine: i % 2 ? 'local-ocr' : 'local-ocr+vlm',
                at: '2026-01-02T00:00:00Z',
              },
            },
          }),
        ],
        cursor: i,
      });
    }
    const stats = await store.extractionStats();
    expect(stats.processed).toBe(12);
    expect(stats.recent).toHaveLength(10);
    expect(stats.recent.map((r) => r.title)).toEqual(
      [12, 11, 10, 9, 8, 7, 6, 5, 4, 3].map((i) => `Title p-${i}`),
    );
    expect(stats.recent[0].engine).toBe('local-ocr+vlm'); // 12 is even
    expect(stats.recent[0].filename).toBeNull(); // no filename in metadata
  });

  it('createAccount upserts on (source, identifier): same id, config replaced, status updated, one change appended', async () => {
    const first = await store.createAccount({
      source: 'imap',
      identifier: 'me@example.com',
      config: { host: 'a' },
      status: 'connecting',
    });
    const headBefore = await store.headSeq();

    const second = await store.createAccount({
      source: 'imap',
      identifier: 'me@example.com',
      config: { host: 'b' },
      status: 'live',
    });

    expect(second.id).toBe(first.id); // existing row's id, not a new one
    expect(second.config).toEqual({ host: 'b' }); // replaced by the second call's config
    expect(second.status).toBe('live');
    expect(second.createdAt).toBe(first.createdAt); // not clobbered on conflict
    expect(await store.headSeq()).toBe(headBefore + 1); // exactly one change appended

    const rows = (await store.read.accounts()).filter(
      (a) => a.source === 'imap',
    );
    expect(rows).toHaveLength(1); // one row, not two
  });

  it('createAccount: a different identifier for the same source creates a separate account', async () => {
    const a = await store.createAccount({
      source: 'imap',
      identifier: 'a@example.com',
    });
    const b = await store.createAccount({
      source: 'imap',
      identifier: 'b@example.com',
    });
    expect(a.id).not.toBe(b.id);
    const rows = (await store.read.accounts()).filter(
      (r) => r.source === 'imap',
    );
    expect(rows).toHaveLength(2);
  });

  it('setAccountConfig: updates config and appends an account change', async () => {
    const headBefore = await store.headSeq();
    await store.setAccountConfig(accountId, { roots: ['/a', '/b'] });
    const acc = await store.account(accountId);
    expect(acc?.config).toEqual({ roots: ['/a', '/b'] });
    expect(await store.headSeq()).toBe(headBefore + 1);

    const changes: Change[] = [];
    for await (const batch of store.feed(0)) {
      changes.push(...batch);
      if (changes.length >= (await store.headSeq())) break;
    }
    const last = changes[changes.length - 1];
    expect(last.kind).toBe('account');
    expect((last as { account: { id: AccountId } }).account.id).toBe(accountId);
  });

  it('resetAll empties the corpus AND reclaims disk (checkpoint + vacuum)', async () => {
    // ~2MB of markdown so the on-disk footprint is unambiguous.
    const big = 'x'.repeat(10_000);
    for (let i = 0; i < 20; i += 1) {
      await store.commit({
        account: accountId,
        documents: Array.from({ length: 10 }, (_, j) =>
          doc(`bulk-${i}-${j}`, { markdown: big }),
        ),
        cursor: i,
      });
    }
    const dbFile = path.join(dir, 'test.db');
    const walFile = `${dbFile}-wal`;
    const sizeOf = (): number =>
      fs.statSync(dbFile).size +
      (fs.existsSync(walFile) ? fs.statSync(walFile).size : 0);
    const before = sizeOf();

    await store.maintenance.resetAll();

    expect(await store.read.count({ includeArchived: true })).toBe(0);
    expect(await store.read.accounts()).toEqual([]);
    // DELETE alone leaves freed pages in the file (and a fat WAL) — the
    // Storage screen's "Database size" tile reads file sizes, so a reset
    // must actually shrink them.
    expect(sizeOf()).toBeLessThan(before / 2);
  });

  it('resetAll announces an accountRemoved change per pre-reset account', async () => {
    // A silent truncation of `changes` leaves every feed consumer (the app
    // projection chief among them) carrying ghost accounts until restart —
    // reset must announce each removal through the feed, not just wipe rows.
    const account2 = await store.createAccount({
      source: 'test',
      identifier: 'second@example.com',
    });
    await store.commit({
      account: accountId,
      documents: [doc('a')],
      cursor: 1,
    });
    await store.commit({
      account: account2.id,
      documents: [doc('b')],
      cursor: 1,
    });
    const headBefore = await store.headSeq();

    await store.maintenance.resetAll();

    expect(await store.read.accounts()).toEqual([]);

    const changes: Change[] = [];
    for await (const batch of store.feed(headBefore)) {
      changes.push(...batch);
      if (changes.length >= 2) break;
    }
    const removed = changes.filter((c) => c.kind === 'accountRemoved');
    const removedIds = removed.map(
      (c) => (c as { accountId: AccountId }).accountId,
    );
    expect(removedIds.sort()).toEqual([accountId, account2.id].sort());
    expect(removed.every((c) => c.seq > headBefore)).toBe(true);
  });

  it('resetAll preserves extension consents', async () => {
    // Installed extensions live on disk outside the DB and survive a factory
    // reset; their consent grants must survive with them, or every installed
    // extension comes back needs-consent and its sources vanish from Add
    // Sources while the Marketplace still shows it installed.
    await store.consents.record({
      extensionId: 'ext-1',
      caps: ['query'],
      manifestVersion: '1.0.0',
      grantedAt: '2026-01-01T00:00:00Z',
      pages: false,
      fileRoots: [],
    });

    await store.maintenance.resetAll();

    const latest = await store.consents.latest('ext-1');
    expect(latest?.caps).toEqual(['query']);
    expect(latest?.manifestVersion).toBe('1.0.0');
  });

  it('resetAll clears the lookouts, their ledger and their bookkeeping', async () => {
    const run = (sql: string) => db.run(sql);
    await run(
      `INSERT INTO lookouts(id, name, request, state, created_transport, active_version, created_at)
       VALUES('lk', 'Watch', 'tell me', 'active', 'app', 1, 1)`,
    );
    await run(
      `INSERT INTO lookout_versions(lookout_id, version, created_at, definition_json, description, blocks_json, egress_json)
       VALUES('lk', 1, 1, '{}', 'd', '[]', '[]')`,
    );
    await run(
      `INSERT INTO lookout_keys(lookout_id, key, status, first_seen_at) VALUES('lk', 'k', 'baseline', 1)`,
    );
    await run(
      `INSERT INTO lookout_source_state(lookout_id, state_json) VALUES('lk', 'null')`,
    );
    await run(
      `INSERT INTO lookout_firings(id, lookout_id, version, at, status, told, items_json, title)
       VALUES('f', 'lk', 1, 1, 'told', 'push', '[]', 't')`,
    );
    await run(
      `INSERT INTO lookout_runtime(lookout_id, next_run_at) VALUES('lk', 5)`,
    );
    await run(
      `INSERT INTO lookout_runs(lookout_id, at, line) VALUES('lk', 1, 'x')`,
    );
    await store.maintenance.resetAll();
    for (const table of [
      'lookouts',
      'lookout_versions',
      'lookout_keys',
      'lookout_source_state',
      'lookout_firings',
      'lookout_runtime',
      'lookout_runs',
    ]) {
      // eslint-disable-next-line no-await-in-loop
      expect(await db.all(`SELECT count(*) AS n FROM ${table}`)).toEqual([
        { n: 0 },
      ]);
    }
  });

  it('S9 reset clears attention tables and notifies at deletion even when VACUUM fails', async () => {
    const item: AttentionItemWire = {
      id: 'kiagent.test:reset',
      producer: 'kiagent.test',
      kind: 'upcoming',
      title: 'Reset item',
      detail: null,
      priority: 1,
      dueAt: null,
      expiresAt: null,
      createdAt: 1,
      updatedAt: 1,
      revision: 1,
      state: 'open',
      resolvedBy: null,
      actions: [],
    };
    const onChanged = jest.fn();
    const attention = createAttentionService({ db, onChanged });
    attention.setExtensions([
      {
        id: 'kiagent.test',
        name: 'Test',
        version: '1.0.0',
        origin: 'bundled',
        enabled: true,
        status: 'activated',
        caps: [],
        sourceIds: [],
        oauthSources: [],
      },
    ]);
    await attention.publish(item.producer, [item]);
    await attention.dismiss(item.id);
    onChanged.mockClear();
    store.onReset(() => attention.notifyReset());

    const exec = jest.spyOn(db, 'exec').mockImplementation(async (sql) => {
      if (sql === 'VACUUM') throw new Error('vacuum unavailable');
    });
    await expect(store.maintenance.resetAll()).rejects.toThrow(
      'vacuum unavailable',
    );
    expect(
      await db.all('SELECT COUNT(*) AS count FROM attention_items'),
    ).toEqual([{ count: 0 }]);
    expect(
      await db.all('SELECT COUNT(*) AS count FROM attention_revisions'),
    ).toEqual([{ count: 0 }]);
    expect(onChanged).toHaveBeenCalledTimes(1);
    exec.mockRestore();

    await attention.publish(item.producer, [item]);
    onChanged.mockClear();
    const batch = jest
      .spyOn(db, 'batch')
      .mockRejectedValueOnce(new Error('reset batch failed'));
    await expect(store.maintenance.resetAll()).rejects.toThrow(
      'reset batch failed',
    );
    expect(onChanged).not.toHaveBeenCalled();
    batch.mockRestore();
    await attention.dispose();
  });

  it('exports referenced in-profile assets and lists external references without copying them', async () => {
    const ownedAsset = path.join(dir, 'owned', 'recording.bin');
    const externalAsset = path.join(
      os.tmpdir(),
      `kia-external-${Date.now()}.bin`,
    );
    fs.mkdirSync(path.dirname(ownedAsset), { recursive: true });
    fs.writeFileSync(ownedAsset, Buffer.from('owned-by-app'));
    fs.writeFileSync(externalAsset, Buffer.from('owned-by-user'));
    const destination = path.join(dir, 'backup');
    try {
      const assetDb = await openDb(path.join(dir, 'asset.db'));
      const assetStore = openStore({ ...assetDb, backup: undefined }, {
        ...deps,
        profileDir: dir,
      } as never);
      const account = await assetStore.createAccount({
        source: 'assets',
        identifier: 'assets',
      });
      await assetStore.commit({
        account: account.id,
        documents: [
          doc('asset', {
            metadata: {
              recordingPath: ownedAsset,
              userDocument: externalAsset,
            },
          }),
        ],
        cursor: 1,
      });
      await assetStore.maintenance.export(destination);
      await assetStore.close();

      expect(
        fs.readFileSync(
          path.join(destination, 'assets', 'owned', 'recording.bin'),
          'utf8',
        ),
      ).toBe('owned-by-app');
      expect(
        fs.existsSync(
          path.join(destination, 'assets', path.basename(externalAsset)),
        ),
      ).toBe(false);
      expect(
        JSON.parse(
          fs.readFileSync(
            path.join(destination, 'backup-manifest.json'),
            'utf8',
          ),
        ),
      ).toEqual({
        version: 1,
        assets: expect.arrayContaining([
          { kind: 'copied', path: 'owned/recording.bin', size: 12 },
          { kind: 'external', path: externalAsset, size: 13 },
        ]),
      });
    } finally {
      fs.rmSync(externalAsset, { force: true });
    }
  });

  it('holds admission across the database snapshot and sidecar export', async () => {
    const file = path.join(dir, 'exclusive-export.db');
    const base = await openDb(file);
    await base.exec('CREATE TABLE export_probe (value INTEGER)');
    let pluginWrite!: Promise<void>;
    const heldDb: AppDb = {
      ...(base as AppDb),
      backup: async (destination) => {
        pluginWrite = base.run('INSERT INTO export_probe(value) VALUES (1)');
        await base.backup!(destination);
      },
      withExclusive: async (work) =>
        base.withExclusive!(async (held) =>
          work({
            ...held,
            backup: async (destination) => {
              pluginWrite = base.run(
                'INSERT INTO export_probe(value) VALUES (1)',
              );
              fs.writeFileSync(destination, base._conn!.serialize());
            },
          }),
        ),
    };
    const isolated = openStore(heldDb, deps);
    const destination = path.join(dir, 'exclusive-backup');
    await isolated.maintenance.export(destination);
    await pluginWrite;
    const snapshot = new Database(path.join(destination, 'kiagent.db'));
    try {
      expect(
        snapshot.prepare('SELECT COUNT(*) AS count FROM export_probe').get(),
      ).toEqual({ count: 0 });
    } finally {
      snapshot.close();
    }
    expect(
      (await base.all('SELECT COUNT(*) AS count FROM export_probe'))[0].count,
    ).toBe(1);
    await isolated.close();
    await base.close();
  });

  it('multi-doc atomic rollback: a mid-transaction failure writes NONE of the batch', async () => {
    // Dedicated store whose detectLanguages throws on a poison marker, so the
    // failure originates INSIDE the commit transaction (in upsertDocument),
    // exercising the real all-or-nothing rollback of the procedural commit.
    const boomDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiagent-boom-'));
    const boomStore = openStore(await openDb(path.join(boomDir, 'boom.db')), {
      ...deps,
      detectLanguages: (text: string) => {
        if (text.includes('BOOM')) throw new Error('boom in detectLanguages');
        return ['eng'];
      },
    });
    try {
      const acc = await boomStore.createAccount({
        source: 'test',
        identifier: 'boom@example.com',
      });
      const headBefore = await boomStore.headSeq();
      // 'a' upserts cleanly; 'b' throws mid-tx — the whole batch must roll back.
      await expect(
        boomStore.commit({
          account: acc.id,
          documents: [doc('a'), doc('b', { markdown: 'BOOM' })],
          cursor: 1,
        }),
      ).rejects.toThrow(/boom/);
      expect(await boomStore.read.byExternalId(acc.id, 'a', 'note')).toBeNull();
      expect(await boomStore.read.byExternalId(acc.id, 'b', 'note')).toBeNull();
      expect(await boomStore.read.count({ account: acc.id })).toBe(0);
      expect(await boomStore.headSeq()).toBe(headBefore); // no change rows leaked
    } finally {
      await boomStore.close();
      fs.rmSync(boomDir, { recursive: true, force: true });
    }
  });

  it('seq monotonicity: sequential commits yield strictly increasing headSeq', async () => {
    let prev = await store.headSeq();
    for (let i = 1; i <= 5; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await store.commit({
        account: accountId,
        documents: [doc(`m-${i}`)],
        cursor: i,
      });
      // eslint-disable-next-line no-await-in-loop
      const head = await store.headSeq();
      expect(head).toBeGreaterThan(prev);
      prev = head;
    }
  });

  it('content-hash skip: re-committing an unchanged document bumps no seq and emits no change', async () => {
    await store.commit({
      account: accountId,
      documents: [doc('a')],
      cursor: 1,
    });
    const doc1 = await store.read.byExternalId(accountId, 'a', 'note');
    const head1 = await store.headSeq();
    // Same content_hash, not archived → upsertDocument returns null: no UPDATE,
    // no appended 'document' change, seq unchanged (only the account-cursor
    // change row from the commit lands).
    await store.commit({
      account: accountId,
      documents: [doc('a')],
      cursor: 2,
    });
    const doc2 = await store.read.byExternalId(accountId, 'a', 'note');
    expect(doc2?.seq).toBe(doc1?.seq); // document row untouched
    // #135: no account change inside the 60 s sync tick either.
    expect((await store.headSeq()) - head1).toBe(0);
  });

  // ── reconcile: the whole diff stays inside the DB ────────────────────────
  //
  // A multi-million-document account (a local-folder root walked through a
  // symlink cycle) made every heap-resident piece of the reconcile diff a
  // crash: the unpaged live-ref read blew the structured-clone ceiling and
  // killed the DB worker, and the `deletions[]` the main thread built in its
  // place blew the 4 GiB main heap. Nothing proportional to the account may
  // cross the worker boundary — the listing goes IN a batch at a time, the
  // diff is computed by anti-join, and only counts come back.

  it('reconcileDiff: counts the anti-join without returning any refs', async () => {
    await store.commit({
      account: accountId,
      documents: [doc('a'), doc('b'), doc('c')],
      cursor: 1,
    });
    const startSeq = await store.headSeq();

    await store.reconcileBegin(accountId);
    await store.reconcileStage(accountId, [{ externalId: 'a', type: 'note' }]);
    await store.reconcileStage(accountId, [{ externalId: 'b', type: 'note' }]);

    expect(await store.reconcileDiff(accountId, startSeq)).toEqual({
      listedCount: 2,
      liveCount: 3,
      deletionCount: 1, // 'c' is live but unlisted
      missingCount: 0,
    });
    await store.reconcileEnd(accountId);
  });

  it('reconcileDiff: missingCount counts listed refs with no live document, and an archived document is not present', async () => {
    await store.commit({
      account: accountId,
      documents: [doc('a'), doc('b')],
      cursor: 1,
    });
    await store.commit({
      account: accountId,
      documents: [],
      deletions: [{ externalId: 'b', type: 'note' }],
      cursor: 2,
    });
    const startSeq = await store.headSeq();

    await store.reconcileBegin(accountId);
    await store.reconcileStage(accountId, [
      { externalId: 'a', type: 'note' },
      { externalId: 'b', type: 'note' }, // only an archived document
      { externalId: 'x', type: 'note' }, // never indexed
      { externalId: 'a', type: 'other' }, // same id, another type
    ]);

    expect(await store.reconcileDiff(accountId, startSeq, true)).toEqual({
      listedCount: 4,
      liveCount: 1,
      deletionCount: 0,
      missingCount: 3,
    });
    // Not asked for: not counted.
    expect(await store.reconcileDiff(accountId, startSeq)).toEqual({
      listedCount: 4,
      liveCount: 1,
      deletionCount: 0,
      missingCount: 0,
    });
    await store.reconcileEnd(accountId);
  });

  it('reconcileArchive: archives exactly the unlisted docs and feeds a change per doc', async () => {
    await store.commit({
      account: accountId,
      documents: [doc('a'), doc('b'), doc('c')],
      cursor: 1,
    });
    const startSeq = await store.headSeq();

    await store.reconcileBegin(accountId);
    await store.reconcileStage(accountId, [{ externalId: 'a', type: 'note' }]);
    expect(await store.reconcileArchive(accountId, startSeq)).toBe(2);

    expect(await store.read.count({ account: accountId })).toBe(1);
    expect(
      (await store.read.byExternalId(accountId, 'a', 'note'))?.archivedAt,
    ).toBeNull();
    for (const gone of ['b', 'c']) {
      const row = await store.read.byExternalId(accountId, gone, 'note');
      expect(row?.archivedAt).not.toBeNull();
      // Each archived document advances the feed, exactly as a per-ref
      // deletion commit does — downstream consumers reindex off these.
      expect(row!.seq).toBeGreaterThan(startSeq);
    }
  });

  it('reconcileArchive: honours the startSeq TOCTOU guard — never archives a doc pull() landed mid-pass', async () => {
    await store.commit({
      account: accountId,
      documents: [doc('a')],
      cursor: 1,
    });
    const startSeq = await store.headSeq();
    // pull() commits 'late' AFTER reconcile's listing snapshot was taken, so
    // the listing cannot know about it and it must not count as a deletion.
    await store.commit({
      account: accountId,
      documents: [doc('late')],
      cursor: 2,
    });

    await store.reconcileBegin(accountId);
    await store.reconcileStage(accountId, [{ externalId: 'a', type: 'note' }]);

    expect(await store.reconcileDiff(accountId, startSeq)).toEqual({
      listedCount: 1,
      liveCount: 1,
      deletionCount: 0,
      missingCount: 0,
    });
    expect(await store.reconcileArchive(accountId, startSeq)).toBe(0);
    expect(
      (await store.read.byExternalId(accountId, 'late', 'note'))?.archivedAt,
    ).toBeNull();
  });

  it('reconcile staging is per-account — two accounts reconciling at once cannot archive each other', async () => {
    const other = await store.createAccount({
      source: 'test',
      identifier: 'other@example.com',
    });
    await store.commit({
      account: accountId,
      documents: [doc('a'), doc('b')],
      cursor: 1,
    });
    await store.commit({
      account: other.id,
      documents: [doc('x'), doc('y')],
      cursor: 1,
    });
    const startSeq = await store.headSeq();

    // Interleaved, as concurrent per-account sync loops actually run.
    await store.reconcileBegin(accountId);
    await store.reconcileBegin(other.id);
    await store.reconcileStage(accountId, [{ externalId: 'a', type: 'note' }]);
    await store.reconcileStage(other.id, [{ externalId: 'x', type: 'note' }]);

    expect((await store.reconcileDiff(accountId, startSeq)).deletionCount).toBe(
      1,
    );
    expect((await store.reconcileDiff(other.id, startSeq)).deletionCount).toBe(
      1,
    );
    expect(await store.reconcileArchive(accountId, startSeq)).toBe(1);
    expect(await store.reconcileArchive(other.id, startSeq)).toBe(1);

    expect(
      (await store.read.byExternalId(accountId, 'a', 'note'))?.archivedAt,
    ).toBeNull();
    expect(
      (await store.read.byExternalId(other.id, 'x', 'note'))?.archivedAt,
    ).toBeNull();
  });

  it('reconcileBegin clears a previous pass — a stale listing can never survive into the next diff', async () => {
    await store.commit({
      account: accountId,
      documents: [doc('a'), doc('b')],
      cursor: 1,
    });
    const startSeq = await store.headSeq();

    await store.reconcileBegin(accountId);
    await store.reconcileStage(accountId, [
      { externalId: 'a', type: 'note' },
      { externalId: 'b', type: 'note' },
    ]);
    await store.reconcileEnd(accountId);

    // Next pass lists only 'a'. If begin() leaked the previous listing, 'b'
    // would look listed and never be archived.
    await store.reconcileBegin(accountId);
    await store.reconcileStage(accountId, [{ externalId: 'a', type: 'note' }]);
    expect(await store.reconcileDiff(accountId, startSeq)).toEqual({
      listedCount: 1,
      liveCount: 2,
      deletionCount: 1,
      missingCount: 0,
    });
    await store.reconcileEnd(accountId);
  });

  describe('ledgerCountsAll', () => {
    it('counts every outcome, derives skip exactly (NULL outcomes are not skips), and computes pending over the given consumers only', async () => {
      const head = await store.commit({
        account: accountId,
        documents: [doc('a'), doc('b')],
        cursor: 'c1',
      });
      await store.ledgerRecordMany('worker:vision:v1', [
        { seq: 1, attempts: 0, outcome: 'skip' },
        { seq: 2, attempts: 0, outcome: 'skip' },
        { seq: 3, attempts: 0, outcome: 'skip' },
        { seq: 4, attempts: 1, outcome: 'done' },
        { seq: 5, attempts: 1, outcome: 'done' },
        { seq: 6, attempts: 3, outcome: 'failed' },
        { seq: 7, attempts: 1, outcome: 'deferred' },
        { seq: 8, attempts: 0, outcome: null },
      ]);
      // A live worker at the head, and a retired one frozen far behind it.
      await db.run(`INSERT INTO consumers(name, cursor) VALUES(?, ?), (?, ?)`, [
        'worker:vision:v1',
        head,
        'worker:audio:v1',
        0,
      ]);

      expect(await store.ledgerCountsAll(['worker:vision:v1'])).toEqual({
        done: 2,
        skip: 3,
        failed: 1,
        deferred: 1,
        pending: 0,
      });
      // Without a consumer list every row counts, the retired one included.
      expect((await store.ledgerCountsAll()).pending).toBe(head);
      // No live workers yet (boot): nothing is pending.
      expect((await store.ledgerCountsAll([])).pending).toBe(0);
    });
  });

  describe('setAccountStatus', () => {
    const accountChanges = async () =>
      (
        (
          await db.all(
            `SELECT COUNT(*) AS c FROM changes WHERE kind = 'account' AND ref_id = ?`,
            [accountId],
          )
        )[0] as { c: number }
      ).c;

    it('logs an account change only when the status or last_error actually changes', async () => {
      const base = await accountChanges();

      await store.setAccountStatus(accountId, { status: 'live' });
      expect(await accountChanges()).toBe(base + 1);
      // Same status again: no write, no change row.
      await store.setAccountStatus(accountId, { status: 'live' });
      await store.setAccountStatus(accountId, {});
      expect(await accountChanges()).toBe(base + 1);

      await store.setAccountStatus(accountId, { error: 'boom' });
      expect(await accountChanges()).toBe(base + 2);
      expect((await store.account(accountId))?.lastError).toBe('boom');
      await store.setAccountStatus(accountId, {
        status: 'live',
        error: 'boom',
      });
      expect(await accountChanges()).toBe(base + 2);

      await store.setAccountStatus(accountId, { error: null });
      expect(await accountChanges()).toBe(base + 3);
      expect((await store.account(accountId))?.lastError).toBeUndefined();
    });

    it('keeps scoped clearing: each scope clears only its own error, and a no-op clear logs nothing', async () => {
      await store.setAccountStatus(accountId, {
        status: 'live',
        error: 'reconcile: listing failed',
      });
      const base = await accountChanges();

      // pull's clear leaves the reconcile error in place: nothing changed.
      await store.setAccountStatus(accountId, {
        error: null,
        errorScope: 'pull',
      });
      expect((await store.account(accountId))?.lastError).toBe(
        'reconcile: listing failed',
      );
      expect(await accountChanges()).toBe(base);

      await store.setAccountStatus(accountId, {
        error: null,
        errorScope: 'reconcile',
      });
      expect((await store.account(accountId))?.lastError).toBeUndefined();
      expect(await accountChanges()).toBe(base + 1);
    });

    it('wakes the change feed on a real change but not on a no-op', async () => {
      await store.setAccountStatus(accountId, { status: 'live' });
      const head = await store.headSeq();
      const it = store.feed(head)[Symbol.asyncIterator]();
      const next = it.next();
      const settled = jest.fn();
      void next.then(settled);

      // Let the parked feed finish its first (empty) read, then watch for
      // re-reads: a spurious wake-up costs one change-log read per feed.
      await new Promise((r) => setTimeout(r, 20));
      const reads = jest.spyOn(db, 'all');
      await store.setAccountStatus(accountId, { status: 'live' });
      await new Promise((r) => setTimeout(r, 50));
      expect(settled).not.toHaveBeenCalled();
      expect(
        reads.mock.calls.filter(([sql]) =>
          /FROM changes WHERE seq >/.test(sql),
        ),
      ).toHaveLength(0);
      reads.mockRestore();

      await store.setAccountStatus(accountId, { status: 'error' });
      const got = await next;
      expect(got.done).toBe(false);
      expect(got.value).toEqual([
        expect.objectContaining({
          kind: 'account',
          account: expect.objectContaining({ id: accountId, status: 'error' }),
        }),
      ]);
      await it.return?.();
    });
  });

  describe('work_attempts', () => {
    const maxSeq = async () =>
      ((await db.all(`SELECT MAX(seq) AS s FROM changes`))[0] as { s: number })
        .s;

    it('bumpAttempt increments durably per key, and the consumer commit clears it', async () => {
      expect(
        await store.bumpAttempt('worker:convert:v2', 'doc1', 'parse'),
      ).toBe(1);
      expect(
        await store.bumpAttempt('worker:convert:v2', 'doc1', 'parse'),
      ).toBe(2);
      expect(await store.bumpAttempt('worker:convert:v2', 'doc1', 'vlm')).toBe(
        1,
      );
      await store.commit({
        consumer: 'worker:convert:v2',
        cursor: 0,
        clearAttempts: ['doc1'],
      });
      expect(
        await store.bumpAttempt('worker:convert:v2', 'doc1', 'parse'),
      ).toBe(1);
      expect(await store.bumpAttempt('worker:convert:v2', 'doc1', 'vlm')).toBe(
        1,
      );
    });

    it('clearAttempts only clears its own consumer', async () => {
      await store.bumpAttempt('worker:a:v1', 'doc1', 'parse');
      await store.bumpAttempt('worker:b:v1', 'doc1', 'parse');
      await store.commit({
        consumer: 'worker:a:v1',
        cursor: 0,
        clearAttempts: ['doc1'],
      });
      expect(await store.bumpAttempt('worker:b:v1', 'doc1', 'parse')).toBe(2);
    });

    it('bumpAttempt appends no change to the feed', async () => {
      await store.commit({
        account: accountId,
        documents: [doc('x')],
        cursor: 1,
      });
      const before = await maxSeq();
      await store.bumpAttempt('c', 'whatever', 'k');
      expect(await maxSeq()).toBe(before);
    });

    it('attempt rows survive a crash before the done commit', async () => {
      expect(await store.bumpAttempt('worker:convert:v2', 'd1', 'parse')).toBe(
        1,
      );
      await store.close(); // died: no commit carried clearAttempts
      db = await openDb(path.join(dir, 'test.db'));
      store = openStore(db, deps);
      expect(await store.bumpAttempt('worker:convert:v2', 'd1', 'parse')).toBe(
        2,
      );
    });

    it('pruneAttempts drops rows of retired consumers only', async () => {
      await store.bumpAttempt('worker:x:v1', 'd', 'parse');
      await store.bumpAttempt('worker:x:v2', 'd', 'parse');
      await store.pruneAttempts(['worker:x:v2']);
      expect(await store.bumpAttempt('worker:x:v1', 'd', 'parse')).toBe(1);
      expect(await store.bumpAttempt('worker:x:v2', 'd', 'parse')).toBe(2);
    });

    it('pruneAttempts with no active consumers is a no-op', async () => {
      await store.bumpAttempt('worker:x:v1', 'd', 'parse');
      await store.pruneAttempts([]);
      expect(await store.bumpAttempt('worker:x:v1', 'd', 'parse')).toBe(2);
    });
  });
});

// Guards the feed lost-wakeup fix: once the DB is worker-hosted, `materialize`
// is an async RPC, so a producer `commit` can land WHILE the feed's read is in
// flight. The feed must arm its `nudge` listener BEFORE that read, or the
// commit's wakeup is missed and the feed parks until the next commit. This
// reproduces the window deterministically with an AppDb that holds the feed's
// changes-read open across the commit.
describe('store feed wakeup (worker-latency read race)', () => {
  it('delivers a commit that lands during an in-flight (async) materialize read', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiagent-race-'));
    const real = await openDb(path.join(dir, 'race.db'));

    // Hold the ONE feed changes-read open around the commit. `_conn` is
    // preserved so the (synchronous, in-process) writeTx commits to the same
    // connection the read observes. Only the feed's `WHERE seq >` query is
    // gated; every other read/write passes straight through.
    let release: () => void = () => {};
    let armed = false;
    const gated: AppDb = {
      exec: (sql) => real.exec(sql),
      all: async (sql, params) => {
        if (!armed && /FROM changes WHERE seq >/.test(sql)) {
          const snapshot = await real.all(sql, params); // pre-commit window
          await new Promise<void>((r) => {
            release = r;
            armed = true;
          });
          return snapshot;
        }
        return real.all(sql, params);
      },
      run: (sql, params) => real.run(sql, params),
      batch: (steps) => real.batch(steps),
      isOpen: () => real.isOpen(),
      close: () => real.close(),
      get _conn() {
        return real._conn;
      },
    };

    const s = openStore(gated, deps);
    const account = await s.createAccount({
      source: 'test',
      identifier: 'race',
    });
    const head = await s.headSeq();
    const it = s.feed(head)[Symbol.asyncIterator]();

    const pending = it.next(); // arms the wakeup, then blocks in the gated read
    while (!armed) {
      await new Promise((r) => setTimeout(r, 0)); // let the read reach the gate
    }

    // A commit lands DURING the in-flight read: it writes and fires
    // nudge.emit('commit'). The armed listener must catch it.
    await s.commit({
      account: account.id,
      documents: [doc('race-1')],
      cursor: null,
    });
    release(); // release the empty snapshot — feed now relies on the wakeup

    const res = await pending; // would hang forever under the lost-wakeup bug
    expect(res.done).toBe(false);
    expect((res.value as Change[]).some((c) => c.kind === 'document')).toBe(
      true,
    );

    await it.return?.();
    await s.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
