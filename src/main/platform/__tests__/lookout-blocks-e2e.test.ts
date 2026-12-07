/** @jest-environment node */
import fs from 'fs';
import os from 'os';
import path from 'path';

import Database from 'better-sqlite3';

import type { McpTool, Sender, Source } from '@shared/contracts';
import type { AppDb } from '@main/db/app-db';
import { openDb } from '@main/db/app-db';
import { openStore, type CoreStore } from '@main/core/store/store';
import { createCoreOps, type CoreOps } from '@main/core/ops';
import { migrate } from '@main/core/store/schema';
import { createAttentionService } from '@main/attention/service';
import { createHeadsUp } from '@main/attention/heads-up';
import { createEvaluator } from '@main/lookouts/evaluate';
import { registerLookoutOps } from '@main/lookouts/ops';
import { createLookoutPassClient } from '@main/lookouts/pass-client';
import {
  createBlockRegistry,
  type BlockRegistry,
} from '@main/lookouts/registry';
import { createLookoutRunner, type LookoutRunner } from '@main/lookouts/runner';
import { createLookoutsService } from '@main/lookouts/service';
import { createLookoutStoreClient } from '@main/lookouts/store-client';

import {
  createExtensionPlatform,
  type ExtensionPlatform,
} from '../extension-platform';
import { nodeForkTransport } from '../transport';

jest.setTimeout(240_000);

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const CHILD_ENTRY = path.resolve(__dirname, '../extension-host-entry.ts');
const SOURCE = path.join(__dirname, 'fixtures', 'ext-lookout-source');
const NET = path.join(__dirname, 'fixtures', 'ext-lookout-net');
const MIN = 60_000;
const T0 = Date.parse('2026-12-07T08:00:00.000Z');

async function waitFor(predicate: () => Promise<boolean> | boolean) {
  const deadline = Date.now() + 60_000;
  while (!(await predicate())) {
    if (Date.now() >= deadline) throw new Error('timed out waiting');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe('extensions contribute lookout blocks through a real forked host', () => {
  let tmp: string;
  let db: AppDb;
  let store: CoreStore;
  let lookoutDb: Database.Database;
  let attention: ReturnType<typeof createAttentionService>;
  let registry: BlockRegistry;
  let coreOps: CoreOps;
  let runner: LookoutRunner;
  let platform: ExtensionPlatform;
  let tools: Map<string, McpTool>;
  let logs: string[];
  let now: number;
  let extraFile: string;
  let slowDone: string;

  const call = (tool: string, args: Record<string, unknown>) =>
    tools.get(tool)!.call(args) as Promise<Record<string, unknown>>;
  const viaSource = (method: string, ...args: unknown[]) =>
    call('lookouts.call', { method, args });
  const install = async (dir: string) => {
    const preview = await platform.installPreview(dir);
    if (!('token' in preview)) throw new Error(JSON.stringify(preview));
    const commit = await platform.installCommit(preview.token);
    if (!commit.ok) throw new Error(JSON.stringify(commit));
  };
  const status = (id: string) =>
    platform.snapshot().find((e) => e.id === id)?.status;

  beforeAll(async () => {
    now = T0;
    logs = [];
    tools = new Map();
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kia-lookout-e2e-'));
    extraFile = path.join(tmp, 'extra-keys.json');
    slowDone = path.join(tmp, 'slow.done');
    process.env.KIA_LOOKOUT_EXTRA_FILE = extraFile;
    process.env.KIA_LOOKOUT_SLOW_DONE = slowDone;
    db = await openDb(path.join(tmp, 'kiagent.db'));
    store = openStore(db, {
      encrypt: (s) => Buffer.from(s, 'utf8'),
      decrypt: (b) => b.toString('utf8'),
      detectLanguages: () => [],
    });
    attention = createAttentionService({
      db,
      onChanged: () => {},
      policy: { views: ['lookouts'], paramKeys: ['lookoutId', 'firingId'] },
    });
    lookoutDb = new Database(':memory:');
    migrate(lookoutDb);
    registry = createBlockRegistry({ extensionTimeoutMs: 800 });
    const headsUp = createHeadsUp({
      attention,
      showDesktop: () => {},
      emit: () => {},
      now: () => now,
    });
    const storeClient = createLookoutStoreClient(
      { _conn: lookoutDb },
      { now: () => now },
    );
    const service = createLookoutsService({
      store: storeClient,
      blocks: registry,
      headsUp,
      attention,
      now: () => now,
      checksOn: () => null,
    });
    coreOps = createCoreOps({
      readOnly: () => false,
      forward: async () => ({ ok: false, code: 'no-master', message: 'x' }),
      masterName: () => null,
    });
    registerLookoutOps(coreOps, service);
    runner = createLookoutRunner({
      store: storeClient,
      evaluator: createEvaluator({
        pass: createLookoutPassClient({ _conn: lookoutDb }, { now: () => now }),
        blocks: registry,
        headsUp,
        emitFired: () => {},
        now: () => now,
      }),
      blocks: registry,
      service,
      role: { isLeader: () => true, onOpen: () => {}, onClose: () => {} },
      onCommit: () => {},
      now: () => now,
      log: (_level, message) => logs.push(message),
      timers: {
        after: () => ({}),
        cancelAfter: () => {},
        setTimer: () => ({}),
        clearTimer: () => {},
      },
    });
    runner.start();

    const sources = new Map<string, Source>();
    const senders = new Map<string, Sender>();
    platform = createExtensionPlatform({
      extDir: path.join(tmp, 'extensions'),
      store,
      attention,
      lookouts: { blocks: registry, coreOps },
      sources: {
        register: (s) => void sources.set(s.descriptor.id, s),
        get: (id) => sources.get(id),
        list: () => [...sources.values()].map((s) => s.descriptor),
        unregister: (id) => void sources.delete(id),
      },
      senders: {
        register: (id, s) => void senders.set(id, s),
        get: (id) => senders.get(id),
        ids: () => [...senders.keys()],
        unregister: (id) => void senders.delete(id),
      },
      scheduler: {
        register: jest.fn(),
        unregister: jest.fn(),
        jobs: jest.fn(async () => []),
        trigger: jest.fn(),
        env: {},
      } as never,
      registerTool: (tool) => {
        tools.set(tool.name, tool);
        return () => tools.delete(tool.name);
      },
      inference: {
        complete: async () => '',
        see: async () => '',
        read: async () => '',
        hear: async () => '',
      },
      laneState: () => 'open',
      logSink: { log: (_scope, _level, message) => void logs.push(message) },
      notify: () => {},
      transportFactory: () =>
        nodeForkTransport(CHILD_ENTRY, {
          cwd: REPO_ROOT,
          execArgv: [
            '-r',
            'ts-node/register/transpile-only',
            '-r',
            'tsconfig-paths/register',
          ],
          env: {
            ...process.env,
            KIA_EXT_HOST_CHILD: '1',
            TS_NODE_TRANSPILE_ONLY: '1',
            TS_NODE_PROJECT: path.join(REPO_ROOT, 'tsconfig.json'),
          },
        }),
      onChange: (snapshot) => {
        attention.setExtensions(snapshot);
      },
      hostTimeouts: { readyTimeoutMs: 180_000, activateTimeoutMs: 180_000 },
    });
    await platform.start();
    await install(SOURCE);
    await install(NET);
  });

  afterAll(async () => {
    delete process.env.KIA_LOOKOUT_EXTRA_FILE;
    delete process.env.KIA_LOOKOUT_SLOW_DONE;
    await runner?.stop();
    await platform?.stop().catch(() => {});
    await attention?.dispose().catch(() => {});
    await store?.close().catch(() => {});
    lookoutDb?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const APP = { client: null, transport: 'app' } as const;
  const lookouts = () =>
    coreOps.run('lookouts.list', {}, APP) as Promise<
      { id: string; name: string; state: string; lastResult: string | null }[]
    >;
  const told = async () =>
    (await attention.list()).filter(
      (i) => i.producer === 'core.lookouts' && !i.id.includes(':added:'),
    );
  const definition = (block: string, keys: string[]) => ({
    source: { block, params: { keys } },
    when: {
      fire: 'once',
      baseline: 'ignore_existing',
      everyMin: 15,
      stopAfterFirstFiring: false,
    },
    steps: [],
    endings: [],
    tell: { notify: 'push', capPerDay: 5 },
  });
  const pass = async (minutes = 15) => {
    now += minutes * MIN;
    await runner.trigger();
  };

  it('a block that is not in the manifest is skipped', () => {
    const ids = registry.catalog().blocks.map((b) => b.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'ext.lookout-source/ticks',
        'ext.lookout-source/slow',
      ]),
    );
    expect(ids).not.toContain('ext.lookout-source/ghost');
    expect(logs).toContain(
      "lookout block 'ghost' is not declared in the manifest, skipping",
    );
    expect(registry.catalog().recipes.map((r) => r.id)).toContain(
      'ext.lookout-source/watch-ticks',
    );
  });

  it('an extension with net and no egress has its block refused', () => {
    const ids = registry.catalog().blocks.map((b) => b.id);
    expect(ids).toContain('ext.lookout-net/tidy');
    expect(ids).not.toContain('ext.lookout-net/leaky');
    expect(
      logs.some(
        (l) =>
          l.includes('ext.lookout-net/leaky') &&
          l.includes(
            'an extension with network access must say what leaves the device',
          ),
      ),
    ).toBe(true);
  });

  it('host.lookouts is not offered to an extension without the cap', async () => {
    expect(await call('net.has-lookouts', {})).toEqual({ present: false });
    expect(await viaSource('list')).toEqual([]);
  });

  it('a rig extension’s source drives a lookout end to end', async () => {
    const preview = (await viaSource('preview', {
      request: 'tell me when a or b shows up',
      recipe: 'ext.lookout-source/watch-ticks',
      params: { keys: ['a', 'b'] },
    })) as { problems: string[]; draftId: string };
    expect(preview.problems).toEqual([]);
    const created = (await viaSource('create', preview.draftId)) as {
      id: string;
    };
    // An outside extension's lookout leaves the quiet "added" item.
    const added = (await attention.list()).find(
      (i) => i.id === `core.lookouts:added:${created.id}`,
    );
    expect(added?.from).toBe('Lookout source fixture');
    await pass(0);
    await waitFor(async () => (await told()).length === 1);
    expect((await told())[0].producer).toBe('core.lookouts');
  });

  it('a block that outlives its deadline is cancelled and its late answer dropped', async () => {
    const unhandled: unknown[] = [];
    const on = (e: unknown) => void unhandled.push(e);
    process.on('unhandledRejection', on);
    try {
      await expect(
        registry.poll('ext.lookout-source/slow', {
          params: { keys: ['x'] },
          everyMin: 15,
          now,
          lookoutStartedAt: now,
          state: null,
        }),
      ).rejects.toThrow(/timed out after 800 ms/);
      // The child finishes its slow poll anyway; its answer must go nowhere.
      await waitFor(() => fs.existsSync(slowDone));
      await expect(
        registry.poll('ext.lookout-source/ticks', {
          params: { keys: ['a'] },
          everyMin: 15,
          now,
          lookoutStartedAt: now,
          state: null,
        }),
      ).resolves.toMatchObject({ status: 'ok' });
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', on);
    }
  });

  it('a switched-off extension parks its lookouts without breaking them', async () => {
    const preview = (await viaSource('preview', {
      request: 'tell me about new ticks',
      definition: definition('ext.lookout-source/ticks', ['a']),
    })) as { problems: string[]; draftId: string };
    expect(preview.problems).toEqual([]);
    const { id } = (await viaSource('create', preview.draftId)) as {
      id: string;
    };
    await pass(0); // the first pass only records what is already there
    const before = (await told()).length;
    await call('lookouts.add-key', { key: 'b' });
    await pass();
    await waitFor(async () => (await told()).length === before + 1);

    expect(
      await platform.setEnabled('ext.lookout-source', false),
    ).toMatchObject({ ok: true });
    expect(status('ext.lookout-source')).toBe('disabled');
    for (let i = 0; i < 3; i += 1) await pass();
    const parked = (await lookouts()).find((l) => l.id === id);
    expect(parked).toMatchObject({
      state: 'active',
      lastResult: 'needs Lookout source fixture',
    });

    expect(await platform.setEnabled('ext.lookout-source', true)).toMatchObject(
      { ok: true },
    );
    await waitFor(
      () =>
        status('ext.lookout-source') === 'activated' &&
        registry.block('ext.lookout-source/ticks') !== null,
    );
    await pass();
    const resumed = (await lookouts()).find((l) => l.id === id);
    expect(resumed).toMatchObject({
      state: 'active',
      lastResult: 'nothing new',
    });
    // The ledger survived: "b" was told once and is not told again.
    expect((await told()).length).toBe(before + 1);
  });
});
