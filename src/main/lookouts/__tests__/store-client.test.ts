import v8 from 'node:v8';

import Database from 'better-sqlite3';

import { migrate } from '../../core/store/schema';
import { SyncReadOnly } from '../../core/sync/role';
import { createLookoutStore } from '../store';
import {
  createLookoutStoreClient,
  lookoutStoreProcs,
  type LookoutStoreClient,
} from '../store-client';
import type { LookoutDefinition } from '../types';

const T0 = 1_700_000_000_000;

const definition: LookoutDefinition = {
  source: { block: 'core/test', params: {} },
  when: { fire: 'once', baseline: 'ignore_existing', everyMin: 15 },
  steps: [],
  endings: [],
  tell: { notify: 'quiet', capPerDay: 3 },
};

const draft = (id: string) => ({
  id,
  name: 'Watch',
  request: 'tell me',
  createdBy: { client: null, transport: 'app' },
  endAt: null,
  version: { definition, description: 'd', blocks: [], egress: [] },
});

describe('lookout store client', () => {
  let db: Database.Database;
  let readOnly: boolean;
  const clone = <T>(v: T): T => v8.deserialize(v8.serialize(v)) as T;

  beforeEach(() => {
    readOnly = false;
    db = new Database(':memory:');
    migrate(db);
  });
  afterEach(() => db.close());

  const store = () =>
    createLookoutStore(db, { readOnly: () => readOnly, now: () => T0 });
  const procs = () => lookoutStoreProcs(store());
  const viaProc = (): LookoutStoreClient =>
    createLookoutStoreClient({
      proc: async (name, args) => clone(procs()[name](clone(args))),
    });

  it('works in process where the connection is', async () => {
    const client = createLookoutStoreClient({ _conn: db }, { now: () => T0 });
    await client.saveDraft(draft('a'));
    await expect(
      client.activateDraft('a', { max: 20, now: T0 }),
    ).resolves.toMatchObject({
      ok: true,
      activated: true,
    });
    await expect(client.due(T0)).resolves.toEqual([{ id: 'a', everyMin: 15 }]);
  });

  it('works through the worker procedure, arguments and results cloned', async () => {
    const client = viaProc();
    const saved = await client.saveDraft(draft('a'));
    expect(saved).toMatchObject({
      id: 'a',
      activeVersion: null,
      createdAt: T0,
    });
    await client.activateDraft('a', { max: 20, now: T0 });
    await expect(client.overview()).resolves.toEqual([
      expect.objectContaining({ id: 'a', description: 'd', lastToldAt: null }),
    ]);
    await expect(client.earliestDue()).resolves.toBe(T0);
    await expect(client.manage('a', 'pause', T0)).resolves.toMatchObject({
      ok: true,
      lookout: { state: 'paused' },
    });
  });

  it('a read-only copy refuses writes with a SyncReadOnly the caller can recognise, and still reads', async () => {
    const client = viaProc();
    await client.saveDraft(draft('a'));
    readOnly = true;
    await expect(client.markDue(['a'])).rejects.toBeInstanceOf(SyncReadOnly);
    await expect(client.overview()).resolves.toEqual([]);
  });

  it.each([
    'constructor',
    'toString',
    '__proto__',
    'hasOwnProperty',
    'get',
    'setState',
    'softDelete',
    'commitPass',
    '',
  ])('refuses the method %j', (method) => {
    const reply = procs()['lookouts.store']({ method, args: [] });
    expect(reply).toEqual({
      ok: false,
      error: {
        name: 'Error',
        message: `lookouts.store: no such method: ${method}`,
      },
    });
  });

  it('refuses a request that is not an object', () => {
    expect(procs()['lookouts.store'](null)).toMatchObject({ ok: false });
    expect(procs()['lookouts.store']('saveDraft')).toMatchObject({ ok: false });
  });

  it('a failure inside the store rejects the caller', async () => {
    const client = viaProc();
    await expect(
      client.saveDraft({ id: 'a' } as unknown as Parameters<
        LookoutStoreClient['saveDraft']
      >[0]),
    ).rejects.toThrow();
  });
});
