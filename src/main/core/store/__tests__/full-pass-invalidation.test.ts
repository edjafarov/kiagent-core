/**
 * `full_pass_at` says "a whole pass over the scope as it was then finished".
 * Anything that changes the scope or throws the cursor away makes the stamp
 * untrue, so the same transaction clears it; only a later qualifying full
 * pass sets it again.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

import type { AccountId, DocumentInput } from '@shared/contracts';

import { openDb, type AppDb } from '../../../db/app-db';
import { createFreshness } from '../../../lookouts/freshness';
import { openStore } from '../store';
import type { CoreStore } from '../store';

const deps = {
  encrypt: (s: string) => Buffer.from(s, 'utf8'),
  decrypt: (b: Buffer) => b.toString('utf8'),
  detectLanguages: () => ['eng'],
};

const doc = (externalId: string, scopeRootId: string): DocumentInput => ({
  externalId,
  type: 'file',
  title: externalId,
  markdown: `body of ${externalId}`,
  metadata: {},
  createdAt: '2026-01-01T00:00:00Z',
  scopeRootId,
});

const CONFIG = { folderRoots: [{ id: 'root', name: 'My Drive' }] };
const CURSOR = { page_token: 'p1', scope_roots: ['root'] };
const STAMP = '2026-12-07T10:00:00.000Z';

describe('full_pass_at is cleared when the scope or the cursor changes', () => {
  let dir: string;
  let db: AppDb;
  let store: CoreStore;
  let accountId: AccountId;
  let warn: jest.SpyInstance;

  const stamp = async (): Promise<void> => {
    await store.commit({
      account: accountId,
      documents: [],
      cursor: CURSOR,
      status: 'live',
      error: null,
      fullPassStartedAt: STAMP,
    });
    expect((await store.account(accountId))?.fullPassAt).toBe(STAMP);
  };
  const stamped = async () => (await store.account(accountId))?.fullPassAt;

  beforeEach(async () => {
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiagent-fullpass-inval-'));
    db = await openDb(path.join(dir, 'test.db'));
    store = openStore(db, deps);
    accountId = (
      await store.createAccount({
        source: 'google-docs',
        identifier: 'me@example.com',
        config: CONFIG,
      })
    ).id;
    await store.commit({
      account: accountId,
      documents: [doc('a', 'root')],
      cursor: CURSOR,
    });
    await stamp();
  });

  afterEach(async () => {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
    warn.mockRestore();
  });

  it('a folder scope edit clears it, and freshness then says the mail never finished', async () => {
    await store.applyFolderScope({
      accountId,
      config: {
        folderRoots: [
          { id: 'root', name: 'My Drive' },
          { id: 'new', name: 'New folder' },
        ],
      },
      cursor: { ...CURSOR, scope_roots: ['root', 'new'] },
      archiveScopeRootIds: [],
      reattributeScopeRoots: [],
      archiveRefs: [],
      expectedConfigJson: JSON.stringify(
        (await store.account(accountId))!.config,
      ),
    });
    expect(await stamped()).toBeUndefined();
    const reason = await createFreshness({
      accounts: async () => [(await store.account(accountId))!],
      since: () => 0,
    })([accountId], Date.parse(STAMP) + 60_000);
    expect(reason).toBe('mail from me@example.com has never finished syncing');
  });

  it('a changed config or option clears it; an unchanged config does not', async () => {
    await store.setAccountConfig(accountId, CONFIG);
    expect(await stamped()).toBe(STAMP);
    await store.setAccountConfig(accountId, {
      folderRoots: [{ id: 'other', name: 'Other' }],
    });
    expect(await stamped()).toBeUndefined();
    await stamp();
    await store.setAccountOption(accountId, 'skipSubagents', true);
    expect(await stamped()).toBeUndefined();
  });

  it('a commit that throws the cursor away clears it; one that keeps it does not', async () => {
    await store.commit({ account: accountId, documents: [], cursor: CURSOR });
    expect(await stamped()).toBe(STAMP);
    await store.commit({ account: accountId, documents: [], cursor: null });
    expect(await stamped()).toBeUndefined();
  });

  it('renaming an account (which resets its cursor) clears it', async () => {
    await store.commit({
      renameAccount: { id: accountId, identifier: 'me@new.example.com' },
    } as never);
    expect(await stamped()).toBeUndefined();
  });

  it('a later qualifying pass sets it again', async () => {
    await store.commit({ account: accountId, documents: [], cursor: null });
    await store.commit({
      account: accountId,
      documents: [],
      cursor: CURSOR,
      status: 'live',
      error: null,
      fullPassStartedAt: '2026-12-07T11:00:00.000Z',
    });
    expect(await stamped()).toBe('2026-12-07T11:00:00.000Z');
  });
});
