/** @jest-environment node */
import fs from 'fs';
import os from 'os';
import path from 'path';

import type { DocumentInput } from '@shared/contracts';

import { openDb, type AppDb } from '../../../db/app-db';
import { openStore } from '../store';
import type { CoreStore } from '../store';

/** Children (attachments) live and die with their parent: a mail source
 *  never lists them in reconcile, and deleting the message must not orphan
 *  them. */
describe('parent/child lifetime', () => {
  let dir: string;
  let db: AppDb;
  let store: CoreStore;
  let accountId: string;

  const msg = (id: string): DocumentInput => ({
    externalId: id,
    type: 'email.message',
    title: id,
    markdown: `body ${id}`,
    metadata: {},
    createdAt: null,
  });
  const att = (
    id: string,
    parent: string,
    type = 'email.message',
  ): DocumentInput => ({
    externalId: id,
    type: 'attachment',
    title: `${id}.docx`,
    markdown: null,
    metadata: { filename: `${id}.docx` },
    createdAt: null,
    parent: { externalId: parent, type },
  });
  const archived = async (externalId: string, type: string) =>
    (await store.read.byExternalId(accountId, externalId, type))!.archivedAt !==
    null;

  const documentChanges = async (after: number) =>
    (
      await db.all(
        `SELECT d.external_id FROM changes c JOIN documents d ON d.id = c.ref_id
           WHERE c.seq > ? AND c.kind = 'document' ORDER BY d.external_id`,
        [after],
      )
    ).map((row) => row.external_id);

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiagent-lifetime-'));
    db = await openDb(path.join(dir, 't.db'));
    store = openStore(db, {
      encrypt: (s: string) => Buffer.from(s, 'utf8'),
      decrypt: (b: Buffer) => b.toString('utf8'),
      detectLanguages: () => [],
    });
    accountId = (await store.createAccount({ source: 'imap', identifier: 'x' }))
      .id;
    await store.commit({
      account: accountId,
      documents: [
        msg('m1'),
        att('m1#0', 'm1'),
        att('m1#0#0', 'm1#0', 'attachment'),
        msg('m2'),
        att('m2#0', 'm2'),
        att('m2#0#0', 'm2#0', 'attachment'),
      ],
      cursor: 1,
    });
  });

  afterEach(async () => {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function reconcile(listed: string[]) {
    const startSeq = await store.headSeq();
    await store.reconcileBegin(accountId);
    await store.reconcileStage(
      accountId,
      listed.map((externalId) => ({ externalId, type: 'email.message' })),
    );
    const diff = await store.reconcileDiff(accountId, startSeq);
    const n = await store.reconcileArchive(accountId, startSeq);
    await store.reconcileEnd(accountId);
    return { diff, n };
  }

  it('the mass-archive guard counts top-level rows only: a gone container with 1 000 children is one deletion', async () => {
    const file = (id: string): DocumentInput => ({
      externalId: id,
      type: 'file',
      title: id,
      markdown: `body ${id}`,
      metadata: {},
      createdAt: null,
    });
    const child = (id: string): DocumentInput => ({
      externalId: id,
      type: 'email.message',
      title: id,
      markdown: `body ${id}`,
      metadata: {},
      createdAt: null,
      parent: { externalId: '/r/inbox.mbox', type: 'file' },
    });
    await store.commit({
      account: accountId,
      documents: [
        file('/r/inbox.mbox'),
        ...Array.from({ length: 1000 }, (_, i) =>
          child(`/r/inbox.mbox#msg:${i}`),
        ),
        file('/r/a.txt'),
      ],
      cursor: 2,
    });
    const startSeq = await store.headSeq();
    await store.reconcileBegin(accountId);
    await store.reconcileStage(accountId, [
      { externalId: 'm1', type: 'email.message' },
      { externalId: 'm2', type: 'email.message' },
      { externalId: '/r/a.txt', type: 'file' },
    ]);
    const diff = await store.reconcileDiff(accountId, startSeq);
    // m1, m2, a.txt, inbox.mbox — attachments and messages-in-a-file are not
    // judged on their own.
    expect(diff).toEqual({
      listedCount: 3,
      liveCount: 4,
      deletionCount: 1,
      missingCount: 0,
    });
    await store.reconcileArchive(accountId, startSeq);
    await store.reconcileEnd(accountId);
    expect(await archived('/r/inbox.mbox', 'file')).toBe(true);
    expect(await archived('/r/inbox.mbox#msg:999', 'email.message')).toBe(true);
    expect(await archived('/r/a.txt', 'file')).toBe(false);
  });

  it('reconcile keeps a listed root’s subtree and archives a missing root’s subtree once', async () => {
    const before = await store.headSeq();
    const { n } = await reconcile(['m1']);
    expect(n).toBe(3);
    expect(await archived('m1', 'email.message')).toBe(false);
    expect(await archived('m1#0', 'attachment')).toBe(false);
    expect(await archived('m1#0#0', 'attachment')).toBe(false);
    expect(await archived('m2', 'email.message')).toBe(true);
    expect(await archived('m2#0', 'attachment')).toBe(true);
    expect(await archived('m2#0#0', 'attachment')).toBe(true);
    expect(await documentChanges(before)).toEqual(['m2', 'm2#0', 'm2#0#0']);
  });

  it('reconcile archives a descendant of a missing root even if it changed mid-pass', async () => {
    const startSeq = await store.headSeq();
    await store.reconcileBegin(accountId);
    await store.reconcileStage(accountId, [
      { externalId: 'm1', type: 'email.message' },
    ]);
    // The convert worker enriches m2's grandchild past the listing snapshot.
    const child = await store.read.byExternalId(
      accountId,
      'm2#0#0',
      'attachment',
    );
    await store.commit({
      consumer: 'worker:convert:v1',
      cursor: 0,
      enrich: [
        { documentId: child!.id, metadata: { conversion: { status: 'ok' } } },
      ],
    });
    const beforeArchive = await store.headSeq();
    await store.reconcileArchive(accountId, startSeq);
    await store.reconcileEnd(accountId);
    expect(await archived('m2', 'email.message')).toBe(true);
    expect(await archived('m2#0', 'attachment')).toBe(true);
    expect(await archived('m2#0#0', 'attachment')).toBe(true);
    expect(await documentChanges(beforeArchive)).toEqual([
      'm2',
      'm2#0',
      'm2#0#0',
    ]);
  });

  it('reconcile keeps the subtree of a root refreshed mid-pass', async () => {
    const startSeq = await store.headSeq();
    await store.reconcileBegin(accountId);
    await store.reconcileStage(accountId, [
      { externalId: 'm1', type: 'email.message' },
    ]);
    // m2 re-synced during the pass (new body) — so it is newer than the
    // listing; its attachment is unchanged and still sits under the snapshot.
    await store.commit({
      account: accountId,
      documents: [{ ...msg('m2'), markdown: 'edited body' }, att('m2#0', 'm2')],
      cursor: 2,
    });
    const diff = await store.reconcileDiff(accountId, startSeq);
    await store.reconcileArchive(accountId, startSeq);
    await store.reconcileEnd(accountId);
    expect(await archived('m2', 'email.message')).toBe(false);
    expect(await archived('m2#0', 'attachment')).toBe(false);
    expect(await archived('m2#0#0', 'attachment')).toBe(false);
    expect(diff.deletionCount).toBe(0);
  });

  it('reconcile follows live roots through previously archived intermediate rows', async () => {
    await db.run(
      `UPDATE documents SET archived_at = '2026-01-01T00:00:00.000Z'
         WHERE account_id = ? AND external_id IN ('m1#0', 'm2#0')`,
      [accountId],
    );
    const before = await store.headSeq();
    await reconcile(['m1']);
    expect(await archived('m1#0#0', 'attachment')).toBe(false);
    expect(await archived('m2#0#0', 'attachment')).toBe(true);
    expect(await documentChanges(before)).toEqual(['m2', 'm2#0#0']);
  });

  it('reconcile finds an orphan as the only deletion when all other roots are listed', async () => {
    await db.run(
      `UPDATE documents SET archived_at = '2026-01-01T00:00:00.000Z'
         WHERE account_id = ? AND external_id IN ('m2', 'm2#0')`,
      [accountId],
    );
    const { diff, n } = await reconcile(['m1']);
    expect(diff).toEqual({
      listedCount: 1,
      liveCount: 2,
      deletionCount: 1,
      missingCount: 0,
    });
    expect(n).toBe(1);
    expect(await archived('m2#0#0', 'attachment')).toBe(true);
    expect(await archived('m1#0#0', 'attachment')).toBe(false);
  });

  it('the mass-archive guard counts independently eligible orphan roots', async () => {
    await store.commit({
      account: accountId,
      documents: [
        msg('archived-parent'),
        ...Array.from({ length: 101 }, (_, i) =>
          att(`orphan-${i}`, 'archived-parent'),
        ),
        att('orphan-0-child', 'orphan-0', 'attachment'),
      ],
      cursor: 2,
    });
    await db.run(
      `UPDATE documents SET archived_at = '2026-01-01T00:00:00.000Z'
         WHERE account_id = ? AND external_id = 'archived-parent'`,
      [accountId],
    );
    const startSeq = await store.headSeq();
    await store.reconcileBegin(accountId);
    await store.reconcileStage(accountId, [
      { externalId: 'm1', type: 'email.message' },
    ]);
    expect(await store.reconcileDiff(accountId, startSeq)).toEqual({
      listedCount: 1,
      liveCount: 103,
      deletionCount: 102,
      missingCount: 0,
    });
    await store.reconcileEnd(accountId);
  });

  it('a deletion archives a subtree once, even with repeated or overlapping refs', async () => {
    const before = await store.headSeq();
    const batch = {
      account: accountId,
      documents: [],
      deletions: [
        { externalId: 'm1', type: 'email.message' },
        { externalId: 'm1#0', type: 'attachment' },
        { externalId: 'm1', type: 'email.message' },
      ],
      cursor: 2,
    };
    await store.commit(batch);
    await store.commit(batch);
    expect(await archived('m1', 'email.message')).toBe(true);
    expect(await archived('m1#0', 'attachment')).toBe(true);
    expect(await archived('m1#0#0', 'attachment')).toBe(true);
    expect(await archived('m2#0', 'attachment')).toBe(false);
    expect(await documentChanges(before)).toEqual(['m1', 'm1#0', 'm1#0#0']);
  });

  it('a deletion replay reaches live descendants behind previously archived rows', async () => {
    await db.run(
      `UPDATE documents SET archived_at = '2026-01-01T00:00:00.000Z'
         WHERE account_id = ? AND external_id IN ('m1', 'm1#0')`,
      [accountId],
    );
    const before = await store.headSeq();
    await store.commit({
      account: accountId,
      documents: [],
      deletions: [{ externalId: 'm1', type: 'email.message' }],
      cursor: 2,
    });
    expect(await archived('m1#0#0', 'attachment')).toBe(true);
    expect(await documentChanges(before)).toEqual(['m1#0#0']);
  });

  it('a deletion terminates on a cycle and ignores a cross-account parent link', async () => {
    const other = await store.createAccount({
      source: 'imap',
      identifier: 'y',
    });
    await store.commit({
      account: other.id,
      documents: [msg('foreign')],
      cursor: 1,
    });
    const root = await store.read.byExternalId(
      accountId,
      'm1',
      'email.message',
    );
    const leaf = await store.read.byExternalId(
      accountId,
      'm1#0#0',
      'attachment',
    );
    await db.run(`UPDATE documents SET parent_id = ? WHERE id = ?`, [
      leaf!.id,
      root!.id,
    ]);
    await db.run(
      `UPDATE documents SET parent_id = ? WHERE account_id = ? AND external_id = 'foreign'`,
      [root!.id, other.id],
    );
    const before = await store.headSeq();
    await store.commit({
      account: accountId,
      documents: [],
      deletions: [{ externalId: 'm1', type: 'email.message' }],
      cursor: 2,
    });
    expect(
      (await store.read.byExternalId(other.id, 'foreign', 'email.message'))!
        .archivedAt,
    ).toBeNull();
    expect(await documentChanges(before)).toEqual(['m1', 'm1#0', 'm1#0#0']);
  });
});
