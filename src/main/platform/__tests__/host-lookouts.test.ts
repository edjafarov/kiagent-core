/** @jest-environment node */
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  LONE_ROLE,
  type Cap,
  type HostFor,
  type Query,
} from '@shared/contracts';

import { createHostRouter } from '../host-router';
import { buildSurfaces, createEventBus } from '../host-surfaces';

const noop = async () => '';

type Api = HostFor<'lookouts'>['lookouts'];
type Row = Awaited<ReturnType<Api['list']>>[number];
type Detail = NonNullable<Awaited<ReturnType<Api['get']>>>;

describe('host.lookouts through the real surface and router', () => {
  let dir: string;
  const closers: Array<() => void | Promise<void>> = [];
  const runs: Array<{ op: string; payload: unknown }> = [];

  const routerFor = (granted: Cap[]) => {
    const built = buildSurfaces({
      extensionId: 'ext.id',
      dataDir: dir,
      query: {} as Query,
      inference: {
        complete: noop,
        see: noop,
        read: noop,
        hear: noop,
        lane: async () => 'open' as const,
        describe: async () => null,
      },
      notify: () => {},
      bus: createEventBus(),
      deliverEvent: () => {},
      attention: {} as never,
      lookouts: {
        run: async (op, payload) => {
          runs.push({ op, payload });
          return { answered: op };
        },
      },
    });
    closers.push(() => built.close());
    return createHostRouter({
      extensionId: 'ext.id',
      granted: new Set<Cap>(granted),
      surfaces: built.surfaces,
      logSink: { log: () => {} },
      role: () => LONE_ROLE,
    });
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kia-host-lookouts-'));
    runs.length = 0;
  });
  afterEach(async () => {
    for (const close of closers.splice(0)) await close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('host.lookouts without the cap is CAP_DENIED', async () => {
    await expect(
      routerFor([]).dispatch('lookouts', 'list', []),
    ).rejects.toThrow(
      "CAP_DENIED: extension was not granted the 'lookouts' capability",
    );
    expect(runs).toEqual([]);
  });

  it('each method runs its lookouts operation with the documented payload', async () => {
    const r = routerFor(['lookouts']);
    await r.dispatch('lookouts', 'catalog', []);
    await r.dispatch('lookouts', 'preview', [
      { request: 'tell me', recipe: 'x/y', params: { a: 1 } },
    ]);
    await r.dispatch('lookouts', 'create', ['draft-1']);
    await r.dispatch('lookouts', 'list', []);
    await r.dispatch('lookouts', 'get', ['lk-1']);
    await r.dispatch('lookouts', 'manage', ['lk-1', 'pause']);
    expect(runs).toEqual([
      { op: 'lookouts.catalog', payload: {} },
      {
        op: 'lookouts.preview',
        payload: { request: 'tell me', recipe: 'x/y', params: { a: 1 } },
      },
      { op: 'lookouts.create', payload: { draftId: 'draft-1' } },
      { op: 'lookouts.list', payload: {} },
      { op: 'lookouts.get', payload: { id: 'lk-1' } },
      { op: 'lookouts.manage', payload: { id: 'lk-1', action: 'pause' } },
    ]);
  });

  it('refuses ids that are not text before any operation runs', async () => {
    const r = routerFor(['lookouts']);
    await expect(r.dispatch('lookouts', 'create', [42])).rejects.toThrow(
      /draftId must be a non-empty string/,
    );
    await expect(r.dispatch('lookouts', 'preview', ['x'])).rejects.toThrow(
      /needs an object/,
    );
    expect(runs).toEqual([]);
  });

  it('is typed with the shared lookout types, not unknown', () => {
    // These assignments only compile when the answers are the real shapes.
    const row: Pick<Row, 'lastResult' | 'description' | 'state'> = {
      lastResult: null,
      description: 'd',
      state: 'active',
    };
    const detail: Pick<Detail, 'firings'> = { firings: [] };
    const manage: Parameters<Api['manage']>[1] = 'pause';
    expect([row.state, detail.firings, manage]).toEqual([
      'active',
      [],
      'pause',
    ]);
  });
});
