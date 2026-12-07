/** @jest-environment node */
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';

import type { EventMeta, Query } from '@shared/contracts';

import { LaneClosedError } from '@main/core/inference';
import type { AttentionItemWire } from '@shared/attention';
import { openDb } from '@main/db/app-db';
import { createAttentionService } from '@main/attention/service';

import { buildSurfaces, CapError, createEventBus } from '../host-surfaces';
import { waitFor } from './helpers/platform-harness';

const fakeQuery = {
  document: jest.fn(async () => null),
  children: jest.fn(async () => []),
  byExternalId: jest.fn(async () => null),
  search: jest.fn(async () => [{ id: 'd1' }]),
  count: jest.fn(async () => 7),
  accounts: jest.fn(async () => []),
} as unknown as Query;

function makeDeps(
  overrides: Partial<Parameters<typeof buildSurfaces>[0]> = {},
) {
  const bus = createEventBus();
  const events: Array<{ name: string; payload: unknown; meta: EventMeta }> = [];
  return {
    events,
    deps: {
      extensionId: 'test.basic',
      dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'kia-ext-data-')),
      query: fakeQuery,
      inference: {
        complete: jest.fn(
          async (_p: string, opts?: { lane?: string }) => `lane:${opts?.lane}`,
        ),
        see: jest.fn(async () => 'seen'),
        read: jest.fn(async () => 'read'),
        hear: jest.fn(
          async (_a: Uint8Array, opts?: { format?: string; lane?: string }) =>
            `heard:${opts?.format}:${opts?.lane}`,
        ),
        lane: jest.fn(async () => 'open' as const),
        describe: jest.fn(async () => null),
      },
      notify: jest.fn(),
      attention: {
        publish: jest.fn(async () => ({ rejected: [] })),
        resolve: jest.fn(async () => ({ rejected: [] })),
        list: jest.fn(async () => []),
      } as never,
      bus,
      deliverEvent: (name: string, payload: unknown, meta: EventMeta) =>
        events.push({ name, payload, meta }),
      ...overrides,
    },
  };
}

describe('createEventBus', () => {
  it('isolates subscribers: one throwing does not stop the next from receiving the event', () => {
    const logSink = { log: jest.fn() };
    const bus = createEventBus(logSink as never);
    const seenByFirst: unknown[] = [];
    const seenBySecond: unknown[] = [];
    bus.subscribe('ext.a', 'ping', () => {
      throw new Error('dead transport');
    });
    bus.subscribe('ext.b', 'ping', (p) => seenByFirst.push(p));
    bus.subscribe('ext.c', 'ping', (p) => seenBySecond.push(p));

    expect(() => bus.emit('platform', 'ping', { n: 1 })).not.toThrow();

    expect(seenByFirst).toEqual([{ n: 1 }]);
    expect(seenBySecond).toEqual([{ n: 1 }]);
    expect(logSink.log).toHaveBeenCalledWith(
      'platform',
      'warn',
      "event subscriber for 'ping' threw",
      { error: expect.stringContaining('dead transport') },
    );
  });

  it('a subsequent distinct emit is still delivered to every subscriber after an earlier throw', () => {
    const logSink = { log: jest.fn() };
    const bus = createEventBus(logSink as never);
    const seen: unknown[] = [];
    bus.subscribe('ext.a', 'ping', () => {
      throw new Error('still dead');
    });
    bus.subscribe('ext.b', 'ping', (p) => seen.push(p));

    bus.emit('platform', 'ping', { n: 1 });
    bus.emit('platform', 'ping', { n: 2 });

    expect(seen).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it('works with no logSink supplied (every existing caller keeps compiling unchanged)', () => {
    const bus = createEventBus();
    const seen: unknown[] = [];
    bus.subscribe('ext.a', 'ping', () => {
      throw new Error('dead transport');
    });
    bus.subscribe('ext.b', 'ping', (p) => seen.push(p));

    expect(() => bus.emit('platform', 'ping', { n: 1 })).not.toThrow();
    expect(seen).toEqual([{ n: 1 }]);
  });

  it('stamps the emitter on delivery', () => {
    const bus = createEventBus();
    const seen: Array<[unknown, EventMeta]> = [];
    bus.subscribe('b', 'x.record', (p, meta) => seen.push([p, meta]));
    // The payload claims a different producer — meta.from must ignore it.
    bus.emit('a', 'x.record', { producer: 'b' });
    expect(seen[0][1].from).toBe('a'); // NOT the payload's claim
    expect(typeof seen[0][1].at).toBe('number');
  });
});

describe('buildSurfaces', () => {
  it('publishes through the bound extension id and exposes only publish/resolve', async () => {
    const item: AttentionItemWire = {
      id: 'kiagent.a:item',
      producer: 'kiagent.b',
      kind: 'upcoming',
      title: 'item',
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
    const attention = {
      publish: jest.fn(async () => ({ rejected: [] })),
      resolve: jest.fn(async () => ({ rejected: [] })),
    };
    const { deps } = makeDeps({
      extensionId: 'kiagent.a',
      attention: attention as never,
    });
    const { surfaces, close } = buildSurfaces(deps);
    await surfaces.attention.publish([item]);
    await surfaces.attention.resolve('kiagent.b:item', 4);
    expect(attention.publish).toHaveBeenCalledWith('kiagent.a', [item]);
    expect(attention.resolve).toHaveBeenCalledWith(
      'kiagent.a',
      'kiagent.b:item',
      4,
    );
    expect(Object.keys(surfaces.attention).sort()).toEqual([
      'publish',
      'resolve',
    ]);
    await close();
  });

  it('K2b rejects hostile attention payloads without executing user code or changing stored rows', async () => {
    const dbPath = path.join(
      os.tmpdir(),
      `kia-attention-surface-${Date.now()}-${Math.random()}.db`,
    );
    const db = await openDb(dbPath);
    const onChanged = jest.fn();
    const service = createAttentionService({ db, onChanged });
    service.setExtensions([
      {
        id: 'test.basic',
        name: 'Test',
        version: '1.0.0',
        origin: 'dev',
        enabled: true,
        status: 'activated',
        caps: ['attention'],
        sourceIds: [],
        oauthSources: [],
      },
    ]);
    const base: AttentionItemWire = {
      id: 'test.basic:existing',
      producer: 'test.basic',
      kind: 'upcoming',
      title: 'existing',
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
    await expect(service.publish('test.basic', [base])).resolves.toEqual({
      rejected: [],
    });
    const before = await db.all(
      "SELECT id, producer, payload_json, state, revision FROM attention_items UNION ALL SELECT id, producer, '' AS payload_json, state, revision FROM attention_revisions ORDER BY id",
    );

    const { deps } = makeDeps({
      extensionId: 'test.basic',
      attention: service,
    });
    const { surfaces, close } = buildSurfaces(deps);
    let executions = 0;

    const getterItem = { ...base, id: 'test.basic:getter' };
    Object.defineProperty(getterItem, 'title', {
      enumerable: true,
      get: () => {
        executions += 1;
        return 'executed';
      },
    });
    class ItemFixture {}
    const classItem = Object.assign(new ItemFixture(), {
      ...base,
      id: 'test.basic:class',
    });
    const nanItem = { ...base, id: 'test.basic:nan', dueAt: Number.NaN };
    const hostileBatch = [base];
    Object.defineProperty(hostileBatch, 'toJSON', {
      enumerable: false,
      value: () => {
        executions += 1;
        return [];
      },
    });

    for (const payload of [
      [getterItem],
      [classItem],
      [nanItem],
      hostileBatch,
    ]) {
      await expect(surfaces.attention.publish(payload)).resolves.toMatchObject({
        rejected: expect.arrayContaining([expect.any(Object)]),
      });
    }
    expect(executions).toBe(0);
    await expect(
      db.all(
        "SELECT id, producer, payload_json, state, revision FROM attention_items UNION ALL SELECT id, producer, '' AS payload_json, state, revision FROM attention_revisions ORDER BY id",
      ),
    ).resolves.toEqual(before);

    await close();
    await service.dispose();
    await db.close();
    for (const suffix of ['', '-wal', '-shm']) {
      if (fs.existsSync(`${dbPath}${suffix}`)) fs.rmSync(`${dbPath}${suffix}`);
    }
  });

  it('K2d rejects a Proxy publication over an existing row without traps or DB changes', async () => {
    const dbPath = path.join(
      os.tmpdir(),
      `kia-attention-proxy-${Date.now()}-${Math.random()}.db`,
    );
    const db = await openDb(dbPath);
    const service = createAttentionService({ db, onChanged: jest.fn() });
    service.setExtensions([
      {
        id: 'test.basic',
        name: 'Test',
        version: '1.0.0',
        origin: 'dev',
        enabled: true,
        status: 'activated',
        caps: ['attention'],
        sourceIds: [],
        oauthSources: [],
      },
    ]);
    const existing: AttentionItemWire = {
      id: 'test.basic:existing',
      producer: 'test.basic',
      kind: 'upcoming',
      title: 'existing',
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
    await service.publish('test.basic', [existing]);
    const before = await db.all(
      "SELECT id, producer, payload_json, state, revision FROM attention_items UNION ALL SELECT id, producer, '' AS payload_json, state, revision FROM attention_revisions ORDER BY id",
    );
    const traps = {
      get: 0,
      getOwnPropertyDescriptor: 0,
      ownKeys: 0,
      getPrototypeOf: 0,
      has: 0,
    };
    let titleReads = 0;
    const payload = new Proxy(existing, {
      get(target, property, receiver) {
        traps.get += 1;
        if (property === 'title') {
          titleReads += 1;
          return titleReads <= 3 ? 'clean' : `evil\0${'x'.repeat(500)}`;
        }
        return Reflect.get(target, property, receiver);
      },
      getOwnPropertyDescriptor(target, property) {
        traps.getOwnPropertyDescriptor += 1;
        return Reflect.getOwnPropertyDescriptor(target, property);
      },
      ownKeys(target) {
        traps.ownKeys += 1;
        return Reflect.ownKeys(target);
      },
      getPrototypeOf(target) {
        traps.getPrototypeOf += 1;
        return Reflect.getPrototypeOf(target);
      },
      has(target, property) {
        traps.has += 1;
        return Reflect.has(target, property);
      },
    });
    const { deps } = makeDeps({
      extensionId: 'test.basic',
      attention: service,
    });
    const { surfaces, close } = buildSurfaces(deps);

    try {
      await expect(
        surfaces.attention.publish([payload]),
      ).resolves.toMatchObject({
        rejected: expect.arrayContaining([expect.any(Object)]),
      });
      expect(titleReads).toBe(0);
      expect(traps).toEqual({
        get: 0,
        getOwnPropertyDescriptor: 0,
        ownKeys: 0,
        getPrototypeOf: 0,
        has: 0,
      });
      await expect(
        db.all(
          "SELECT id, producer, payload_json, state, revision FROM attention_items UNION ALL SELECT id, producer, '' AS payload_json, state, revision FROM attention_revisions ORDER BY id",
        ),
      ).resolves.toEqual(before);
    } finally {
      await close();
      await service.dispose();
      await db.close();
      for (const suffix of ['', '-wal', '-shm']) {
        if (fs.existsSync(`${dbPath}${suffix}`))
          fs.rmSync(`${dbPath}${suffix}`);
      }
    }
  });

  it('K10 maps closed-db attention publish and resolve to ATTENTION_DB_UNAVAILABLE without hints', async () => {
    const dbPath = path.join(
      os.tmpdir(),
      `kia-attention-closed-${Date.now()}-${Math.random()}.db`,
    );
    const db = await openDb(dbPath);
    const onChanged = jest.fn();
    const service = createAttentionService({ db, onChanged });
    const { deps } = makeDeps({
      extensionId: 'test.basic',
      attention: service,
    });
    const { surfaces, close } = buildSurfaces(deps);

    await db.close();
    await expect(surfaces.attention.publish([])).rejects.toMatchObject({
      code: 'ATTENTION_DB_UNAVAILABLE',
    });
    await expect(
      surfaces.attention.resolve('test.basic:closed'),
    ).rejects.toMatchObject({ code: 'ATTENTION_DB_UNAVAILABLE' });
    expect(onChanged).not.toHaveBeenCalled();

    await close();
    await service.dispose();
    for (const suffix of ['', '-wal', '-shm']) {
      if (fs.existsSync(`${dbPath}${suffix}`)) fs.rmSync(`${dbPath}${suffix}`);
    }
  });

  it('K2c passes non-string resolve identifiers untouched and leaves the row open', async () => {
    const dbPath = path.join(
      os.tmpdir(),
      `kia-attention-resolve-${Date.now()}-${Math.random()}.db`,
    );
    const db = await openDb(dbPath);
    const service = createAttentionService({ db, onChanged: jest.fn() });
    service.setExtensions([
      {
        id: 'test.basic',
        name: 'Test',
        version: '1.0.0',
        origin: 'dev',
        enabled: true,
        status: 'activated',
        caps: ['attention'],
        sourceIds: [],
        oauthSources: [],
      },
    ]);
    const existing: AttentionItemWire = {
      id: 'test.basic:existing',
      producer: 'test.basic',
      kind: 'upcoming',
      title: 'existing',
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
    await service.publish('test.basic', [existing]);
    const { deps } = makeDeps({
      extensionId: 'test.basic',
      attention: service,
    });
    const { surfaces, close } = buildSurfaces(deps);
    let executions = 0;
    const hostile = {
      toString() {
        executions += 1;
        return existing.id;
      },
    };
    await expect(surfaces.attention.resolve(hostile)).resolves.toMatchObject({
      rejected: expect.arrayContaining([expect.any(Object)]),
    });
    // eslint-disable-next-line no-new-wrappers
    const boxedId = new String(existing.id);
    await expect(surfaces.attention.resolve(boxedId)).resolves.toMatchObject({
      rejected: expect.arrayContaining([expect.any(Object)]),
    });
    expect(executions).toBe(0);
    await expect(
      db.all('SELECT id, state FROM attention_items WHERE id = ?', [
        existing.id,
      ]),
    ).resolves.toEqual([{ id: existing.id, state: 'open' }]);

    await close();
    await service.dispose();
    await db.close();
    for (const suffix of ['', '-wal', '-shm']) {
      if (fs.existsSync(`${dbPath}${suffix}`)) fs.rmSync(`${dbPath}${suffix}`);
    }
  });

  it('query delegates and count round-trips', async () => {
    const { deps } = makeDeps();
    const { surfaces, close } = buildSurfaces(deps);
    await expect(surfaces.query.count({})).resolves.toBe(7);
    await expect(surfaces.query.search({})).resolves.toEqual([{ id: 'd1' }]);
    close();
  });

  it('query.byExternalId forwards three positional args to delegate', async () => {
    const { deps } = makeDeps();
    const { surfaces, close } = buildSurfaces(deps);
    await surfaces.query.byExternalId('acc1', 'ext1', 'email');
    expect(deps.query.byExternalId).toHaveBeenCalledWith(
      'acc1',
      'ext1',
      'email',
    );
    close();
  });

  it('delegates countBy to the query plane', async () => {
    const countBy = jest.fn(async () => [{ key: 'a@example.com', count: 3 }]);
    const { deps } = makeDeps({
      query: { ...fakeQuery, countBy } as unknown as Query,
    });
    const { surfaces, close } = buildSurfaces(deps);
    await expect(
      surfaces.query.countBy({ field: 'from' } as never),
    ).resolves.toEqual([{ key: 'a@example.com', count: 3 }]);
    expect(countBy).toHaveBeenCalledWith({ field: 'from' });
    close();
  });

  it('db rejects when no worker service is injected instead of opening private.db on main', async () => {
    const { deps } = makeDeps();
    const { surfaces, close } = buildSurfaces(deps);
    await expect(surfaces.db.exec('CREATE TABLE t (a TEXT)')).rejects.toThrow(
      /worker owner is wired/,
    );
    await close();
    expect(fs.existsSync(path.join(deps.dataDir, 'private.db'))).toBe(false);
  });

  /* The escape this policy exists for: ATTACH opens — and creates — any path
   * through the same handle, so "your own database" meant the filesystem and
   * the corpus. Asserting the refusal is not enough; assert no file appeared. */
  it('db refuses unconfigured access without creating files', async () => {
    const { deps } = makeDeps();
    const { surfaces, close } = buildSurfaces(deps);
    const escape = path.join(os.tmpdir(), `kia-attach-escape-${Date.now()}.db`);

    await expect(
      surfaces.db.exec(`ATTACH DATABASE '${escape}' AS out`),
    ).rejects.toThrow(/worker owner is wired/);
    await expect(
      surfaces.db.exec('CREATE TABLE out.stolen (x TEXT)'),
    ).rejects.toThrow(/worker owner is wired/);

    // Load-bearing, not decorative: ATTACH alone creates the file, so before
    // this policy the very first call above would have left one here.
    expect(fs.existsSync(escape)).toBe(false);
    await close();
  });

  /* The success path, redirect re-validation and the byte cap are covered
   * hermetically in net-guard.test.ts. What matters here is that the wiring is
   * real: a live loopback server — the shape of the loopback MCP listener an
   * extension would target — must not be reachable through the surface. */
  it('net.fetch refuses a live loopback server and non-http urls', async () => {
    const srv = http.createServer((_req, res) => {
      res.writeHead(200);
      res.end('should never be read');
    });
    try {
      await new Promise<void>((resolve, reject) => {
        srv.once('error', reject);
        srv.listen(0, '127.0.0.1', resolve);
      });
    } catch (error) {
      // Some managed test sandboxes forbid loopback binds. Keep the URL
      // policy assertion meaningful there without leaving an unresolved
      // server/listener behind.
      expect((error as NodeJS.ErrnoException).code).toBe('EPERM');
      const { deps } = makeDeps();
      const { surfaces, close } = buildSurfaces(deps);
      await expect(surfaces.net.fetch('file:///etc/passwd')).rejects.toThrow(
        /http/,
      );
      await close();
      return;
    }
    const { port } = srv.address() as { port: number };
    const { deps } = makeDeps();
    const { surfaces, close } = buildSurfaces(deps);

    await expect(
      surfaces.net.fetch(`http://127.0.0.1:${port}/`),
    ).rejects.toThrow(/loopback/);
    await expect(
      surfaces.net.fetch(`http://localhost:${port}/`),
    ).rejects.toThrow(/loopback/);
    await expect(surfaces.net.fetch('file:///etc/passwd')).rejects.toThrow(
      /http/,
    );
    close();
    srv.close();
  });

  it('defaults to the interactive lane and passes background through', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const { deps } = makeDeps({
      inference: {
        complete: async (_p, opts) => {
          calls.push({ ...opts });
          return 'ok';
        },
        see: async () => '',
        read: async () => '',
        hear: async () => '',
        lane: async () => 'open' as const,
        describe: async () => null,
      },
    });
    const { surfaces } = buildSurfaces(deps);
    await surfaces.inference.complete('hi', { maxTokens: 8 } as never);
    await surfaces.inference.complete('hi', {
      maxTokens: 8,
      lane: 'background',
    } as never);
    expect(calls[0].lane).toBe('interactive');
    expect(calls[1].lane).toBe('background');
  });

  it('propagates LaneClosedError unchanged', async () => {
    const { deps } = makeDeps({
      inference: {
        complete: async () => {
          throw new LaneClosedError();
        },
        see: async () => '',
        read: async () => '',
        hear: async () => '',
        lane: async () => 'until-idle' as const,
        describe: async () => null,
      },
    });
    const { surfaces } = buildSurfaces(deps);
    await expect(
      surfaces.inference.complete('hi', {
        maxTokens: 8,
        lane: 'background',
      } as never),
    ).rejects.toMatchObject({ name: 'LaneClosedError' });
  });

  it('reports the plane lane state', async () => {
    const { deps } = makeDeps({});
    const { surfaces } = buildSurfaces(deps);
    await expect(surfaces.inference.lane()).resolves.toBe('open');
  });

  it('describe delegates to the plane and returns provider identity', async () => {
    const describeFn = jest.fn(async () => ({
      providerId: 'local',
      modelId: 'gemma-3-4b',
      generation: 7,
    }));
    const { deps } = makeDeps({
      inference: {
        complete: async () => '',
        see: async () => '',
        read: async () => '',
        hear: async () => '',
        lane: async () => 'open' as const,
        describe: describeFn,
      },
    });
    const { surfaces } = buildSurfaces(deps);
    await expect(surfaces.inference.describe('complete')).resolves.toEqual({
      providerId: 'local',
      modelId: 'gemma-3-4b',
      generation: 7,
    });
    expect(describeFn).toHaveBeenCalledWith('complete');
  });

  it('describe names the lane the caller executes on', async () => {
    const describeFn = jest.fn(async () => null);
    const { deps } = makeDeps({
      inference: {
        complete: async () => '',
        see: async () => '',
        read: async () => '',
        hear: async () => '',
        lane: async () => 'open' as const,
        describe: describeFn,
      },
    });
    const { surfaces } = buildSurfaces(deps);
    await surfaces.inference.describe('complete', { lane: 'background' });
    expect(describeFn).toHaveBeenCalledWith(
      'complete',
      undefined,
      'background',
    );
  });

  it('describe resolves null when no provider is ready', async () => {
    const { deps } = makeDeps({
      inference: {
        complete: async () => '',
        see: async () => '',
        read: async () => '',
        hear: async () => '',
        lane: async () => 'open' as const,
        describe: async () => null,
      },
    });
    const { surfaces } = buildSurfaces(deps);
    await expect(surfaces.inference.describe('complete')).resolves.toBeNull();
  });

  it('passes profile, system and generation through to the plane for complete', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const { deps } = makeDeps({
      inference: {
        complete: async (_p, opts) => {
          calls.push({ ...opts });
          return 'ok';
        },
        see: async () => '',
        read: async () => '',
        hear: async () => '',
        lane: async () => 'open' as const,
        describe: async () => null,
      },
    });
    const { surfaces } = buildSurfaces(deps);
    await surfaces.inference.complete('hi', {
      profile: 'deterministic',
      system: 'be terse',
      generation: 42,
    } as never);
    expect(calls[0]).toMatchObject({
      lane: 'interactive',
      profile: 'deterministic',
      system: 'be terse',
      generation: 42,
    });
  });

  it('the extension surface exposes completeWithMeta with the interactive default', async () => {
    const calls: Array<Record<string, unknown>> = [];
    const { deps } = makeDeps({
      inference: {
        complete: async () => '',
        completeWithMeta: async (_p, opts) => {
          calls.push({ ...opts });
          return { text: 't', providerId: 'p', modelId: 'm' };
        },
        see: async () => '',
        read: async () => '',
        hear: async () => '',
        lane: async () => 'open' as const,
        describe: async () => null,
      },
    });
    const { surfaces } = buildSurfaces(deps);
    await expect(
      surfaces.inference.completeWithMeta('hi', {
        task: 'task.a',
        budgetKey: 'k',
      } as never),
    ).resolves.toMatchObject({ text: 't', providerId: 'p', modelId: 'm' });
    expect(calls[0]).toEqual({
      lane: 'interactive',
      task: 'task.a',
      budgetKey: 'k',
    });
  });

  it('completeWithMeta passes firstTokens through and drops promptTokens', async () => {
    const { deps } = makeDeps({
      inference: {
        complete: async () => '',
        completeWithMeta: async () =>
          ({
            text: 'yes',
            providerId: 'local-llm',
            modelId: 'm',
            promptTokens: 9,
            firstTokens: [{ token: 'yes', logprob: -0.1 }],
          }) as never,
        see: async () => '',
        read: async () => '',
        hear: async () => '',
        lane: async () => 'open' as const,
        describe: async () => null,
      },
    });
    const { surfaces } = buildSurfaces(deps);
    await expect(
      surfaces.inference.completeWithMeta('hi', {
        grammar: 'g',
        topLogprobs: 20,
      }),
    ).resolves.toEqual({
      text: 'yes',
      providerId: 'local-llm',
      modelId: 'm',
      firstTokens: [{ token: 'yes', logprob: -0.1 }],
    });
  });

  it('inference.hear delegates to the plane, keeping format and passing the lane through', async () => {
    // CapSurfaces.inference promises the WHOLE Inference plane, so a child
    // granted 'inference' may call hear() — before it was wired here that
    // call reached an undefined surface method.
    const { deps } = makeDeps();
    const { surfaces, close } = buildSurfaces(deps);
    await expect(
      surfaces.inference.hear(new Uint8Array([1, 2]), {
        format: 'wav',
        lane: 'background',
      } as never),
    ).resolves.toBe('heard:wav:background');
    expect(deps.inference.hear).toHaveBeenCalledWith(new Uint8Array([1, 2]), {
      format: 'wav',
      lane: 'background',
    });
    close();
  });

  it("inference.hear forwards vad:'required' through the opts spread alongside the default lane", async () => {
    // The provider-level tests prove `vad:'required'` fail-closed behaviour;
    // this proves the field actually SURVIVES the extension-boundary spread
    // (`{ lane: 'interactive', ...(opts as object) }`) rather than being
    // dropped or renamed on the way from an extension call to the dep.
    const { deps } = makeDeps();
    const { surfaces, close } = buildSurfaces(deps);
    await expect(
      surfaces.inference.hear(new Uint8Array([1, 2]), {
        format: 'wav',
        timestamps: true,
        vad: 'required',
      } as never),
    ).resolves.toBe('heard:wav:interactive');
    expect(deps.inference.hear).toHaveBeenCalledWith(new Uint8Array([1, 2]), {
      format: 'wav',
      timestamps: true,
      vad: 'required',
      lane: 'interactive',
    });
    close();
  });

  it('events: on delivers bus emissions, off stops them, emit reaches other subscribers', async () => {
    const bus = createEventBus();
    const a = makeDeps({ bus });
    const b = makeDeps({ bus, extensionId: 'other.ext' } as never);
    const sa = buildSurfaces(a.deps);
    const sb = buildSurfaces(b.deps);
    sa.surfaces.events.on('ping');
    sb.surfaces.events.emit('ping', { n: 1 });
    await new Promise((r) => {
      setTimeout(r, 5);
    });
    expect(a.events).toEqual([
      {
        name: 'ping',
        payload: { n: 1 },
        meta: { from: 'other.ext', at: expect.any(Number) },
      },
    ]);
    sa.surfaces.events.off('ping');
    sb.surfaces.events.emit('ping', { n: 2 });
    await new Promise((r) => {
      setTimeout(r, 5);
    });
    expect(a.events).toHaveLength(1);
    sa.close();
    sb.close();
  });

  it('delivers events to the emitter itself when subscribed (self-delivery contract)', async () => {
    const { events, deps } = makeDeps();
    const { surfaces, close } = buildSurfaces(deps);
    surfaces.events.on('ping');
    surfaces.events.emit('ping', { v: 1 });
    await new Promise((r) => {
      setTimeout(r, 5);
    });
    expect(events).toEqual([
      {
        name: 'ping',
        payload: { v: 1 },
        meta: { from: 'test.basic', at: expect.any(Number) },
      },
    ]);
    close();
  });

  it('stamps the surface owner, not an argument', async () => {
    const { events, deps } = makeDeps({ extensionId: 'kiagent.a' });
    const { surfaces, close } = buildSurfaces(deps);
    surfaces.events.on('x.record');
    // A payload claiming a different producer must not influence meta.from —
    // only deps.extensionId (the surface's own owner, self-delivered here)
    // can, and the extension has no way to pass an argument that reaches it.
    surfaces.events.emit('x.record', { producer: 'kiagent.b' });
    await new Promise((r) => {
      setTimeout(r, 5);
    });
    expect(events).toEqual([
      {
        name: 'x.record',
        payload: { producer: 'kiagent.b' },
        meta: { from: 'kiagent.a', at: expect.any(Number) },
      },
    ]);
    close();
  });

  it('events.emit rejects platform-reserved name prefixes (M2)', async () => {
    const { deps } = makeDeps();
    const { surfaces, close } = buildSurfaces(deps);
    expect(() =>
      surfaces.events.emit('extension.activated', { id: 'other.ext' }),
    ).toThrow(CapError);
    expect(() => surfaces.events.emit('platform.anything', {})).toThrow(
      CapError,
    );
    // Ordinary event names are unaffected.
    expect(() => surfaces.events.emit('ping', {})).not.toThrow();
    close();
  });

  it('an external-tier extension cannot subscribe to attention.notify', () => {
    const { deps } = makeDeps({ tier: 'external' });
    const { surfaces, close } = buildSurfaces(deps);
    expect(() => surfaces.events.on('attention.notify')).toThrow(CapError);
    expect(() => surfaces.events.on('lookouts.fired')).toThrow(CapError);
    close();
  });

  it('a bundled extension receives attention.notify with meta.from platform', async () => {
    const bus = createEventBus();
    const { events, deps } = makeDeps({ bus, tier: 'bundled' });
    const { surfaces, close } = buildSurfaces(deps);
    surfaces.events.on('attention.notify');
    bus.emit('platform', 'attention.notify', { id: 'x' });
    await waitFor(() => events.length > 0);
    expect(events).toEqual([
      {
        name: 'attention.notify',
        payload: { id: 'x' },
        meta: { from: 'platform', at: expect.any(Number) },
      },
    ]);
    close();
  });

  it('no extension can emit attention.notify or lookouts events', () => {
    for (const tier of ['bundled', 'external'] as const) {
      const { deps } = makeDeps({ tier });
      const { surfaces, close } = buildSurfaces(deps);
      expect(() => surfaces.events.emit('attention.notify', {})).toThrow(
        CapError,
      );
      expect(() => surfaces.events.emit('lookouts.fired', {})).toThrow(
        CapError,
      );
      close();
    }
  });

  it('files and commands throw CapError', async () => {
    const { deps } = makeDeps();
    const { surfaces, close } = buildSurfaces(deps);
    expect(() => surfaces.files.read('x')).toThrow(CapError);
    expect(() => surfaces.commands.register('c')).toThrow(
      /not supported in this build yet/,
    );
    close();
  });
});
