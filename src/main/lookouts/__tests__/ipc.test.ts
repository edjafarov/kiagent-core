/** @jest-environment node */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';

import type { Query } from '@shared/contracts';

import { buildBuiltinTools } from '../../core/mcp/tools';
import { runWithClient } from '../../core/mcp/transport-context';
import { registerHeadsUpOp } from '../../attention/heads-up-op';
import { createHeadsUp } from '../../attention/heads-up';
import { createHeadsUpLimits } from '../../attention/heads-up-limits';
import { createAttentionService } from '../../attention/service';
import { createCoreOps, type CoreOps } from '../../core/ops';
import {
  createDbUserPrefsStore,
  createPrefs,
  type CorePrefs,
} from '../../core/prefs';
import { migrate } from '../../core/store/schema';
import { openDb, type AppDb } from '../../db/app-db';
import {
  lookoutsInvokeHandlers,
  validateHeadsUpMuteRequest,
  validateLookoutCreateRequest,
  validateLookoutIdRequest,
  validateLookoutManageRequest,
  validateLookoutPreviewRequest,
} from '../ipc';
import { registerLookoutOps } from '../ops';
import { createBlockRegistry } from '../registry';
import { createLookoutsService, type LookoutsService } from '../service';
import { createLookoutStoreClient } from '../store-client';

const T0 = Date.parse('2026-12-07T08:00:00.000Z');

describe('lookouts request validators', () => {
  it('refuse a malformed id', () => {
    for (const bad of [
      undefined,
      null,
      {},
      { id: 3 },
      { id: '' },
      { id: 'x'.repeat(101) },
      { id: 'a', extra: 1 },
      'a',
    ]) {
      expect(() => validateLookoutIdRequest(bad)).toThrow(
        /invalid lookouts request/,
      );
    }
    expect(validateLookoutIdRequest({ id: 'abc' })).toEqual({ id: 'abc' });
    expect(() => validateLookoutCreateRequest({ draftId: 7 })).toThrow(
      /invalid lookouts request/,
    );
    expect(validateLookoutCreateRequest({ draftId: 'd1' })).toEqual({
      draftId: 'd1',
    });
  });

  it('refuse an unknown action', () => {
    expect(() =>
      validateLookoutManageRequest({ id: 'a', action: 'explode' }),
    ).toThrow(/invalid lookouts request/);
    expect(() => validateLookoutManageRequest({ id: 'a' })).toThrow(/invalid/);
    expect(validateLookoutManageRequest({ id: 'a', action: 'pause' })).toEqual({
      id: 'a',
      action: 'pause',
    });
  });

  it('check only the outer shape of a preview and of a mute', () => {
    expect(() => validateLookoutPreviewRequest({ request: 1 })).toThrow(
      /invalid/,
    );
    expect(() =>
      validateLookoutPreviewRequest({ request: 'x', surprise: 1 }),
    ).toThrow(/invalid/);
    expect(
      validateLookoutPreviewRequest({ request: 'x', recipe: 'r', params: {} }),
    ).toEqual({
      request: 'x',
      recipe: 'r',
      params: {},
    });
    for (const bad of [
      { client: '', muted: true },

      { client: 'a', muted: 'yes' },
      { client: ' \n ', muted: true },
    ]) {
      expect(() => validateHeadsUpMuteRequest(bad)).toThrow(/invalid/);
    }
  });
});

describe('lookouts and heads-up channels', () => {
  let dir: string;
  let appDb: AppDb;
  let db: Database.Database;
  let service: LookoutsService;
  let attention: ReturnType<typeof createAttentionService>;
  let prefs: CorePrefs;
  let ops: CoreOps;
  let limits: ReturnType<typeof createHeadsUpLimits>;
  let clock: number;
  let handlers: ReturnType<typeof lookoutsInvokeHandlers>;

  const makeHandlers = (coreOps: CoreOps, p: CorePrefs = prefs) =>
    lookoutsInvokeHandlers({ coreOps, prefs: p });

  beforeEach(async () => {
    clock = T0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lookouts-ipc-'));
    appDb = await openDb(path.join(dir, 'attention.db'));
    attention = createAttentionService({
      db: appDb,
      onChanged: jest.fn(),
      policy: { views: ['lookouts'], paramKeys: ['lookoutId', 'firingId'] },
    });
    db = new Database(':memory:');
    migrate(db);
    const blocks = createBlockRegistry();
    blocks.registerCore(
      {
        id: 'core/test',
        role: 'source',
        title: 'Test source',
        description: 'A source the test controls',
        params: {
          type: 'object',
          properties: { q: { type: 'string' } },
          required: ['q'],
        },
        summary: 'Watches {{q}}',
        egress: null,
        cost: 'cheap',
        minEveryMin: 5,
      },
      async () => ({ status: 'ok', items: [] }),
    );
    service = createLookoutsService({
      store: createLookoutStoreClient({ _conn: db }, { now: () => clock }),
      blocks,
      headsUp: createHeadsUp({
        attention,
        showDesktop: jest.fn(),
        emit: () => undefined,
        now: () => clock,
      }),
      attention,
      now: () => clock,
      checksOn: () => null,
    });
    ops = createCoreOps({
      readOnly: () => false,
      forward: async () => {
        throw new Error('the leader never forwards');
      },
      masterName: () => null,
    });
    registerLookoutOps(ops, service);
    prefs = createPrefs(
      path.join(dir, 'prefs'),
      createDbUserPrefsStore(appDb, () => true),
    );
    await prefs.ready;
    await prefs.attachUser(createDbUserPrefsStore(appDb, () => true));
    limits = createHeadsUpLimits({ now: () => clock });
    // The leader answers which AI apps asked to notify; the channel asks it.
    registerHeadsUpOp({
      coreOps: ops,
      headsUp: createHeadsUp({
        attention,
        showDesktop: jest.fn(),
        emit: () => undefined,
        now: () => clock,
      }),
      limits,
      prefs,
      now: () => clock,
    });
    handlers = makeHandlers(ops);
  });

  afterEach(async () => {
    await service.stop();
    await attention.dispose();
    await appDb.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const definition = {
    source: { block: 'core/test', params: { q: 'x' } },
    when: { fire: 'once', baseline: 'ignore_existing', everyMin: 15 },
    steps: [],
    endings: [],
    tell: { notify: 'push', capPerDay: 5 },
  };

  it('preview, create, list, get and manage run as the app, with no client name', async () => {
    const p = await handlers['lookouts:preview']({
      request: 'watch x',
      definition,
    });
    expect(p.problems).toEqual([]);
    const made = await handlers['lookouts:create']({
      draftId: p.draftId as string,
    });
    expect(made).toMatchObject({
      id: p.draftId,
      state: 'active',
      createdBy: { client: null, transport: 'app' },
    });
    expect(
      (await handlers['lookouts:list'](undefined)).map((l) => l.id),
    ).toEqual([made.id]);
    expect(
      (await handlers['lookouts:get']({ id: made.id }))?.lookout.request,
    ).toBe('watch x');
    expect(
      await handlers['lookouts:manage']({ id: made.id, action: 'pause' }),
    ).toMatchObject({
      state: 'paused',
    });
    expect(
      (await handlers['lookouts:catalog'](undefined)).blocks.map((b) => b.id),
    ).toEqual(['core/test']);
  });

  it('a refused request never reaches the operation', async () => {
    const run = jest.spyOn(ops, 'run');
    await expect(
      handlers['lookouts:manage']({ id: 'a', action: 'explode' } as never),
    ).rejects.toThrow(/invalid lookouts request/);
    expect(run).not.toHaveBeenCalled();
  });

  it('on a follower a change is forwarded to the leader and a read stays here', async () => {
    const forward = jest.fn(async () => ({
      ok: true as const,
      value: { id: 'L' },
    }));
    const follower = createCoreOps({
      readOnly: () => true,
      forward: forward as never,
      masterName: () => 'Desktop',
    });
    registerLookoutOps(follower, service);
    const h = makeHandlers(follower);
    await h['lookouts:create']({ draftId: 'd1' });
    expect(forward).toHaveBeenCalledTimes(1);
    await expect(h['lookouts:list'](undefined)).resolves.toEqual([]);
    expect(forward).toHaveBeenCalledTimes(1);
  });

  it('headsup:clients lists names seen and every muted name, newest first', async () => {
    limits.take('Claude Desktop');
    clock += 1000;
    limits.take('Cursor');
    await prefs.patch({ headsup: { muted: ['Cursor', 'Old App'] } });
    await expect(handlers['headsup:clients'](undefined)).resolves.toEqual({
      clients: [
        { name: 'Cursor', lastAt: T0 + 1000, muted: true },
        { name: 'Claude Desktop', lastAt: T0, muted: false },
        { name: 'Old App', lastAt: 0, muted: true },
      ],
    });
  });

  describe('headsup:clients on a follower', () => {
    const followerOver = (
      forward: Parameters<typeof createCoreOps>[0]['forward'],
    ) =>
      createCoreOps({
        readOnly: () => true,
        forward,
        masterName: () => 'Desktop',
      });

    it('lists the apps the leader saw, merged with the synced muted names', async () => {
      limits.take('Claude Desktop');
      clock += 1000;
      limits.take('Cursor');
      await prefs.patch({ headsup: { muted: ['Cursor', 'Old App'] } });
      const follower = followerOver(async (req) => ({
        ok: true,
        value: await ops.runForwarded(req.payload),
      }));
      await expect(
        makeHandlers(follower)['headsup:clients'](undefined),
      ).resolves.toEqual({
        clients: [
          { name: 'Cursor', lastAt: T0 + 1000, muted: true },
          { name: 'Claude Desktop', lastAt: T0, muted: false },
          { name: 'Old App', lastAt: 0, muted: true },
        ],
      });
    });

    it('with the leader out of reach lists only the muted names and says it is partial', async () => {
      await prefs.patch({ headsup: { muted: ['Old App'] } });
      const follower = followerOver(async () => ({
        ok: false,
        code: 'no-master',
        message: 'x',
      }));
      await expect(
        makeHandlers(follower)['headsup:clients'](undefined),
      ).resolves.toEqual({
        clients: [{ name: 'Old App', lastAt: 0, muted: true }],
        partial: true,
      });
    });
  });

  it('headsup:mute adds and removes a name in core.headsup', async () => {
    await handlers['headsup:mute']({ client: 'Cursor', muted: true });
    await handlers['headsup:mute']({ client: 'Cursor', muted: true });
    await handlers['headsup:mute']({ client: 'Zed', muted: true });
    expect(prefs.getCore('core.headsup')).toEqual({ muted: ['Cursor', 'Zed'] });
    await handlers['headsup:mute']({ client: 'Cursor', muted: false });
    expect(prefs.getCore('core.headsup')).toEqual({ muted: ['Zed'] });
  });

  it('headsup:mute on a follower goes through the same forward path as prefs:patch', async () => {
    const forwarded: unknown[] = [];
    const followerPrefs = createPrefs(
      path.join(dir, 'prefs-follower'),
      createDbUserPrefsStore(appDb, () => false),
    );
    await followerPrefs.ready;
    await followerPrefs.attachUser(createDbUserPrefsStore(appDb, () => false));
    followerPrefs.setForwardUser(async (user) => {
      forwarded.push(user);
    });
    await makeHandlers(ops, followerPrefs)['headsup:mute']({
      client: 'Cursor',
      muted: true,
    });
    expect(forwarded).toEqual([{ headsup: { muted: ['Cursor'] } }]);
  });

  describe.each([
    ['a 300 character name', 'x'.repeat(300)],
    [
      'a name with a control character and trailing spaces',
      'Cur\u0007sor  \t ',
    ],
  ])('%s', (_label, raw) => {
    it('is listed, can be muted as listed, and its notify_me is then shown quietly', async () => {
      const shown: unknown[] = [];
      registerHeadsUpOp({
        coreOps: ops,
        headsUp: createHeadsUp({
          attention,
          showDesktop: (n) => shown.push(n),
          emit: () => undefined,
          now: () => clock,
        }),
        limits,
        prefs,
        now: () => clock,
      });
      const notify = buildBuiltinTools({
        query: {} as Query,
        coreOps: ops,
      }).find((t) => t.name === 'notify_me');
      const send = (title: string) =>
        runWithClient(raw, () =>
          (notify as NonNullable<typeof notify>).call({ title }),
        );
      await expect(send('First')).resolves.toEqual({ delivered: 'notified' });

      const { clients } = await handlers['headsup:clients'](undefined);
      expect(clients).toHaveLength(1);
      expect(clients[0].muted).toBe(false);
      const listed = clients[0].name;

      await handlers['headsup:mute']({ client: listed, muted: true });
      expect((await handlers['headsup:clients'](undefined)).clients).toEqual([
        { name: listed, lastAt: T0, muted: true },
      ]);
      await expect(send('Second')).resolves.toEqual({ delivered: 'shown' });
      await handlers['headsup:mute']({ client: listed, muted: false });
      await expect(send('Third')).resolves.toEqual({ delivered: 'notified' });
    });
  });
});
