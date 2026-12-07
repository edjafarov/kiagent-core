/**
 * `accounts.full_pass_at`: the START time of the latest pull that ran to its
 * clean end. Batch commits, failures and a pull that never ends do not move it.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

import type { Account, Batch, DocumentInput, Source } from '@shared/contracts';
import { SourcePermanentError } from '@shared/source-errors';

import { openDb } from '../../../db/app-db';
import { openStore } from '../../store/store';
import type { CoreStore } from '../../store/store';
import { createEngine } from '../engine';

jest.setTimeout(20_000);

const inference = {
  complete: async () => '',
  see: async () => '',
  read: async () => '',
  hear: async () => '',
};

async function waitUntil(
  cond: () => Promise<boolean> | boolean,
  timeoutMs = 15_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!(await cond())) {
    if (Date.now() > deadline) throw new Error('waitUntil timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const note = (externalId: string): DocumentInput => ({
  externalId,
  type: 'note',
  title: externalId,
  markdown: `body ${externalId}`,
  metadata: {},
  createdAt: null,
});

function source(
  pull: Source<number, DocumentInput>['pull'],
): Source<number, DocumentInput> {
  return {
    descriptor: {
      id: 'fp',
      name: 'Full pass',
      documentTypes: ['note'],
      auth: 'none',
    },
    async connect() {
      return { identifier: 'fp@test' };
    },
    pull,
    toDocument: (item) => item,
  };
}

describe('full_pass_at', () => {
  let dir: string;
  let store: CoreStore;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiagent-fullpass-'));
    store = openStore(await openDb(path.join(dir, 'test.db')), {
      encrypt: (s: string) => Buffer.from(s, 'utf8'),
      decrypt: (b: Buffer) => b.toString('utf8'),
      detectLanguages: () => [],
    });
  });

  afterEach(async () => {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const engineFor = (src: Source<number, DocumentInput>) =>
    createEngine({
      store,
      sources: { get: (id) => (id === 'fp' ? src : undefined) },
      inference,
      convert: async (input) => input,
      logs: { log: () => {} },
    });

  const accountFor = (): Promise<Account> =>
    store.createAccount({ source: 'fp', identifier: 'fp@test' });

  it('full_pass_at is the start time of a pull that ended cleanly', async () => {
    const src = source(async function* pull() {
      yield { phase: 'live', items: [note('a')], cursor: 1 } as Batch<
        number,
        DocumentInput
      >;
      // The pull takes a while: the stamp must be from before this wait.
      await new Promise((r) => setTimeout(r, 120));
    });
    const engine = engineFor(src);
    const account = await accountFor();
    expect(account.fullPassAt).toBeUndefined();

    const before = Date.now();
    const handle = engine.run(account) as ReturnType<typeof engine.run> & {
      active(): boolean;
    };
    await waitUntil(() => !handle.active());

    const after = await store.account(account.id);
    expect(after?.status).toBe('live');
    expect(after?.fullPassAt).toBeDefined();
    const startedAt = Date.parse(after!.fullPassAt!);
    expect(startedAt).toBeGreaterThanOrEqual(before);
    // last_sync_at is the end commit; the start is at least 100 ms earlier.
    expect(Date.parse(after!.lastSyncAt!) - startedAt).toBeGreaterThanOrEqual(
      100,
    );
  });

  it('a failed pull leaves full_pass_at unchanged', async () => {
    let fail = false;
    const src = source(async function* pull() {
      if (fail) throw new SourcePermanentError('boom');
      yield { phase: 'live', items: [note('a')], cursor: 1 } as Batch<
        number,
        DocumentInput
      >;
    });
    const engine = engineFor(src);
    const account = await accountFor();
    const first = engine.run(account) as ReturnType<typeof engine.run> & {
      active(): boolean;
    };
    await waitUntil(() => !first.active());
    const good = (await store.account(account.id))?.fullPassAt;
    expect(good).toBeDefined();

    fail = true;
    const second = engine.run(account) as ReturnType<typeof engine.run> & {
      active(): boolean;
    };
    await waitUntil(() => !second.active());
    const failed = await store.account(account.id);
    expect(failed?.status).toBe('error');
    expect(failed?.fullPassAt).toBe(good);
  });

  it('a batch commit leaves full_pass_at unchanged', async () => {
    const src = source(async function* pull() {
      yield { phase: 'live', items: [note('a')], cursor: 1 } as Batch<
        number,
        DocumentInput
      >;
      await new Promise<never>(() => {});
    });
    const engine = engineFor(src);
    const account = await accountFor();
    const handle = engine.run(account);
    await waitUntil(
      async () => (await store.account(account.id))?.cursor === 1,
    );
    const row = await store.account(account.id);
    expect(row?.lastSyncAt).toBeDefined();
    expect(row?.fullPassAt).toBeUndefined();
    await handle.stop();
  });

  it('a pass that committed a backfill batch does not record a full pass', async () => {
    const src = source(async function* pull() {
      yield { phase: 'backfill', items: [note('a')], cursor: 1 } as Batch<
        number,
        DocumentInput
      >;
      yield { phase: 'live', items: [note('b')], cursor: 2 } as Batch<
        number,
        DocumentInput
      >;
    });
    const engine = engineFor(src);
    const account = await accountFor();
    const handle = engine.run(account) as ReturnType<typeof engine.run> & {
      active(): boolean;
    };
    await waitUntil(() => !handle.active());
    const after = await store.account(account.id);
    expect(after?.status).toBe('live');
    expect(after?.cursor).toBe(2);
    expect(after?.fullPassAt).toBeUndefined();
  });

  it('a pass that skipped an item does not record a full pass', async () => {
    const src: Source<number, DocumentInput> = {
      ...source(async function* pull() {
        yield {
          phase: 'live',
          items: [note('a'), note('bad')],
          cursor: 1,
        } as Batch<number, DocumentInput>;
      }),
      toDocument: (item) => {
        if (item.externalId === 'bad') throw new Error('cannot convert');
        return item;
      },
    };
    const engine = engineFor(src);
    const account = await accountFor();
    const handle = engine.run(account) as ReturnType<typeof engine.run> & {
      active(): boolean;
    };
    await waitUntil(() => !handle.active());
    const after = await store.account(account.id);
    expect(after?.status).toBe('live');
    expect(after?.fullPassAt).toBeUndefined();
  });

  it('a retry that ends cleanly after an attempt that skipped an item does not record a full pass', async () => {
    let attempts = 0;
    const src: Source<number, DocumentInput> = {
      ...source(async function* pull(_session, cursor) {
        attempts += 1;
        if (attempts === 1) {
          yield {
            phase: 'live',
            items: [note('a'), note('bad')],
            cursor: 1,
          } as Batch<number, DocumentInput>;
          throw new Error('connection reset');
        }
        expect(cursor).toBe(1); // the retry resumes after the committed batch
      }),
      toDocument: (item) => {
        if (item.externalId === 'bad') throw new Error('cannot convert');
        return item;
      },
    };
    const engine = engineFor(src);
    const account = await accountFor();
    const handle = engine.run(account) as ReturnType<typeof engine.run> & {
      active(): boolean;
    };
    await waitUntil(() => !handle.active());
    expect(attempts).toBe(2);
    const after = await store.account(account.id);
    expect(after?.status).toBe('live');
    expect(after?.fullPassAt).toBeUndefined();
  });

  it('a retry that ends cleanly after an attempt that committed a backfill batch does not record a full pass', async () => {
    let attempts = 0;
    const src = source(async function* pull() {
      attempts += 1;
      if (attempts === 1) {
        yield { phase: 'backfill', items: [note('a')], cursor: 1 } as Batch<
          number,
          DocumentInput
        >;
        throw new Error('connection reset');
      }
    });
    const engine = engineFor(src);
    const account = await accountFor();
    const handle = engine.run(account) as ReturnType<typeof engine.run> & {
      active(): boolean;
    };
    await waitUntil(() => !handle.active());
    expect(attempts).toBe(2);
    const after = await store.account(account.id);
    expect(after?.status).toBe('live');
    expect(after?.fullPassAt).toBeUndefined();
  });
});
