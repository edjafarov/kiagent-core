/**
 * @jest-environment node
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import type { Query } from '@shared/contracts';

import { createHeadsUp } from '../../attention/heads-up';
import { createHeadsUpLimits } from '../../attention/heads-up-limits';
import {
  createAttentionService,
  type AttentionService,
} from '../../attention/service';
import { openDb, type AppDb } from '../../db/app-db';
import { createCoreOps, type CoreOps } from '../../core/ops';
import { createDbUserPrefsStore, createPrefs } from '../../core/prefs';
import { startMcp, type McpServerHandle } from '../../core/mcp/server';
import { buildBuiltinTools } from '../../core/mcp/tools';
import { registerHeadsUpOp } from '../../attention/heads-up-op';
import { runWithClient } from '../../core/mcp/transport-context';
import { createTestSqlExecutor } from '../../core/mcp/__tests__/helpers/sql-executor';
import { createCoreOpsProxy } from '../core-ops-proxy';

const NOT_RUNNING =
  'The KIAgent app is not running — this needs the app open. Start KIAgent and try again.';

describe('core operations over the stdio transport', () => {
  let dir: string;
  let db: AppDb;
  let attention: AttentionService;
  let handle: McpServerHandle;
  let coreOps: CoreOps;
  const shown: Array<{ title: string; body: string }> = [];

  beforeEach(async () => {
    shown.length = 0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'core-ops-proxy-'));
    db = await openDb(path.join(dir, 'kiagent.db'));
    attention = createAttentionService({
      db,
      onChanged: jest.fn(),
      policy: { views: ['home'], paramKeys: [] },
    });
    const prefs = createPrefs(
      path.join(dir, 'prefs'),
      createDbUserPrefsStore(db, () => true),
    );
    await prefs.ready;
    await prefs.attachUser(createDbUserPrefsStore(db, () => true));
    coreOps = createCoreOps({
      readOnly: () => false,
      forward: async () => {
        throw new Error('the leader never forwards');
      },
      masterName: () => null,
    });
    registerHeadsUpOp({
      coreOps,
      headsUp: createHeadsUp({
        attention,
        showDesktop: (n) => shown.push(n),
        emit: () => undefined,
        now: () => Date.now(),
      }),
      limits: createHeadsUpLimits({ now: () => Date.now() }),
      prefs,
      now: () => Date.now(),
    });
    handle = await startMcp({
      query: {} as Query,
      sqlExecutor: createTestSqlExecutor(path.join(dir, 'kiagent.db')),
      logSink: { log: () => {} },
      dataDir: dir,
      portCandidates: [0],
      core: { coreOps },
    });
  });

  afterEach(async () => {
    await handle.stop();
    await attention.dispose();
    await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const notifyTool = (ports: readonly number[]) => {
    const tool = buildBuiltinTools({
      query: {} as Query,
      coreOps: createCoreOpsProxy(undefined, ports),
    }).find((t) => t.name === 'notify_me');
    if (!tool) throw new Error('notify_me is not offered');
    return tool;
  };

  const post = (
    headers: Record<string, string>,
    body: unknown,
  ): Promise<{ status: number; text: string }> =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: handle.port as number,
          method: 'POST',
          path: '/core/op',
          headers: { 'content-type': 'application/json', ...headers },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              text: Buffer.concat(chunks).toString('utf8'),
            }),
          );
        },
      );
      req.on('error', reject);
      req.end(JSON.stringify(body));
    });

  it("notify_me over stdio reaches the app and adds a heads-up from the stdio client's name", async () => {
    const out = await runWithClient('Claude Desktop', () =>
      notifyTool([handle.port as number]).call({
        title: 'Build finished',
        body: 'All green',
      }),
    );
    expect(out).toEqual({ delivered: 'notified' });
    const items = await attention.list();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      title: 'Build finished',
      detail: 'All green',
      from: 'Claude Desktop',
    });
  });

  it('a lookout tool over stdio runs its operation in the app, as the stdio client', async () => {
    coreOps.handle('lookouts.catalog', async () => ({
      blocks: [{ id: 'core/query' }],
      recipes: [],
    }));
    const tool = buildBuiltinTools({
      query: {} as Query,
      coreOps: createCoreOpsProxy(undefined, [handle.port as number]),
    }).find((t) => t.name === 'lookout_catalog');
    if (!tool) throw new Error('lookout_catalog is not offered over stdio');
    await expect(
      runWithClient('Claude Desktop', () => tool.call({})),
    ).resolves.toMatchObject({ blocks: [{ id: 'core/query' }], recipes: [] });
  });

  it('a refusal from the app reaches the stdio caller as the same sentence', async () => {
    await expect(
      runWithClient('Claude Desktop', () =>
        notifyTool([handle.port as number]).call({ title: 'x'.repeat(81) }),
      ),
    ).rejects.toThrow('The title must be 1 to 80 characters.');
  });

  it('with the app not running the call fails and says to start it', async () => {
    const closed = handle.port as number;
    await handle.stop();
    await expect(
      runWithClient('Claude Desktop', () =>
        notifyTool([closed]).call({ title: 'Done' }),
      ),
    ).rejects.toThrow(NOT_RUNNING);
    handle = await startMcp({
      query: {} as Query,
      sqlExecutor: createTestSqlExecutor(path.join(dir, 'kiagent.db')),
      logSink: { log: () => {} },
      dataDir: dir,
      portCandidates: [0],
    });
  });

  it('a call that times out is not retried', async () => {
    let posts = 0;
    const slowFetch = ((url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      if (body.op === 'ping') return fetch(url, init);
      posts += 1;
      return new Promise((_, reject) => {
        const e = new Error('timed out');
        e.name = 'TimeoutError';
        reject(e);
      });
    }) as unknown as typeof fetch;
    const proxy = createCoreOpsProxy(slowFetch, [handle.port as number], 50);
    await expect(
      proxy.run(
        'headsup.add',
        { title: 'x' },
        { client: null, transport: 'local' },
      ),
    ).rejects.toThrow('did not answer in time');
    expect(posts).toBe(1);
  });

  it('POST /core/op from a cross-origin or foreign-host request is refused', async () => {
    const body = { op: 'headsup.add', args: { title: 'Nope' }, client: 'evil' };
    const origin = await post({ origin: 'http://evil.example.com' }, body);
    expect(origin.status).toBe(403);
    const host = await post({ host: `evil.example.com:${handle.port}` }, body);
    expect(host.status).toBe(403);
    expect(await attention.list()).toHaveLength(0);
  });

  it('an unknown op is refused in words', async () => {
    const res = await post({}, { op: 'drop.tables', args: {}, client: null });
    expect(JSON.parse(res.text)).toEqual({
      ok: false,
      error: "unknown core operation 'drop.tables'",
    });
  });

  it('the caller transport is always local, whatever the body claims', async () => {
    coreOps.handle('lookouts.preview', async (_args, ctx) => ({
      client: ctx.client,
      transport: ctx.transport,
    }));
    const res = await post(
      {},
      {
        op: 'lookouts.preview',
        args: {},
        client: 'Cursor',
        transport: 'remote',
      },
    );
    expect(JSON.parse(res.text)).toEqual({
      ok: true,
      result: { client: 'Cursor', transport: 'local' },
    });
  });

  it('an ext in the request body is never copied into the caller', async () => {
    coreOps.handle('lookouts.preview', async (_args, ctx) => ({
      keys: Object.keys(ctx).sort(),
      ext: (ctx as { ext?: unknown }).ext ?? null,
    }));
    const res = await post(
      {},
      {
        op: 'lookouts.preview',
        args: { ext: { id: 'ext.a', all: true } },
        client: 'Cursor',
        ext: { id: 'ext.a', all: true },
      },
    );
    expect(JSON.parse(res.text)).toEqual({
      ok: true,
      result: { keys: ['client', 'opId', 'transport'], ext: null },
    });
  });

  it('a cross-origin text/plain POST is refused with 403', async () => {
    const res = await post(
      { origin: 'http://evil.example.com', 'content-type': 'text/plain' },
      { op: 'headsup.add', args: { title: 'Nope' }, client: 'evil' },
    );
    expect(res.status).toBe(403);
    expect(await attention.list()).toHaveLength(0);
  });

  it('a server given no core operations does not serve /core/op', async () => {
    await handle.stop();
    handle = await startMcp({
      query: {} as Query,
      sqlExecutor: createTestSqlExecutor(path.join(dir, 'kiagent.db')),
      logSink: { log: () => {} },
      dataDir: dir,
      portCandidates: [0],
    });
    const res = await post({}, { op: 'headsup.add', args: { title: 'x' } });
    expect(res.status).toBe(404);
  });
});
