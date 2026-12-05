/** @jest-environment node */
import fs from 'fs';
import os from 'os';
import path from 'path';

import type {
  ExtensionSnapshot,
  LaneState,
  McpTool,
  Sender,
  Source,
} from '@shared/contracts';

import { openDb } from '@main/db/app-db';
import { openStore, type CoreStore } from '@main/core/store/store';

import { googleOAuthProfile, googleRefresher } from '@main/sources/gmail/oauth';
import { shapeOutboundError } from '@main/outbound/error-copy';

import {
  createCalendarWriterRegistry,
  type CalendarWriterRegistry,
} from '@main/calendar-out/writers';
import {
  createExtensionPlatform,
  createCommitGate,
  createLaneGate,
  type ExtensionPlatform,
  type ExtensionPlatformDeps,
} from '../extension-platform';
import { runExtensionHost } from '../extension-host-entry';
import { createInMemoryHostPair } from '../transport';
import {
  createFileRootRegistry,
  createFileRootsPersistence,
  restoreFileRootsFromFile,
} from '../file-roots';

const FIXTURE = path.join(__dirname, 'fixtures', 'ext-basic');
const FIXTURE_OPTIONS = path.join(__dirname, 'fixtures', 'ext-options');
const FIXTURE_UNDECLARED = path.join(
  __dirname,
  'fixtures',
  'ext-undeclared-source',
);
const FIXTURE_UNDECLARED_TOOL = path.join(
  __dirname,
  'fixtures',
  'ext-undeclared-tool',
);
const FIXTURE_OAUTH = path.join(__dirname, 'fixtures', 'ext-oauth');
const FIXTURE_SENDER = path.join(__dirname, 'fixtures', 'ext-sender');
const FIXTURE_SENDER_NOCAP = path.join(
  __dirname,
  'fixtures',
  'ext-sender-nocap',
);
const FIXTURE_SENDER_UNDECLARED = path.join(
  __dirname,
  'fixtures',
  'ext-sender-undeclared',
);
const FIXTURE_CALWRITER = path.join(__dirname, 'fixtures', 'ext-calwriter');
const FIXTURE_CALWRITER_OLD = path.join(
  __dirname,
  'fixtures',
  'ext-calwriter-old',
);
const FIXTURE_CALWRITER_NOCAP = path.join(
  __dirname,
  'fixtures',
  'ext-calwriter-nocap',
);
const FIXTURE_EVENTS_A = path.join(__dirname, 'fixtures', 'ext-events-a');
const FIXTURE_ROLE = path.join(__dirname, 'fixtures', 'ext-role');
const FIXTURE_EVENTS_B = path.join(__dirname, 'fixtures', 'ext-events-b');
const FIXTURE_CORPUS = path.join(__dirname, 'fixtures', 'ext-corpus');
const FIXTURE_QUERY = path.join(__dirname, 'fixtures', 'ext-query');
const FIXTURE_JOBS = path.join(__dirname, 'fixtures', 'ext-jobs');

describe('createCommitGate', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('a burst of commits is one emission, a second after the first of them', () => {
    const emit = jest.fn();
    const gate = createCommitGate(emit, 1_000);
    gate.note();
    jest.advanceTimersByTime(400);
    gate.note();
    gate.note();
    jest.advanceTimersByTime(599);
    expect(emit).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(emit).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(5_000);
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it('a commit after an emission starts the next one', () => {
    const emit = jest.fn();
    const gate = createCommitGate(emit, 1_000);
    gate.note();
    jest.advanceTimersByTime(1_000);
    gate.note();
    jest.advanceTimersByTime(1_000);
    expect(emit).toHaveBeenCalledTimes(2);
  });

  it('stopping drops the emission that was waiting', () => {
    const emit = jest.fn();
    const gate = createCommitGate(emit, 1_000);
    gate.note();
    gate.stop();
    jest.advanceTimersByTime(5_000);
    expect(emit).not.toHaveBeenCalled();
  });
});

describe('createLaneGate', () => {
  it('closed -> open emits once, with the resolved state in the payload', () => {
    const emit = jest.fn();
    let state: LaneState = 'disabled';
    const gate = createLaneGate(
      () => state,
      emit,
      () => {},
    );
    gate.check(); // baseline: null -> 'disabled', not the transition under test
    emit.mockClear();

    state = 'open';
    gate.check();

    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith('open');
  });

  it("'battery' -> 'disabled' — both closed, so the boolean never flips — still emits once", () => {
    const emit = jest.fn();
    let state: LaneState = 'battery';
    const gate = createLaneGate(
      () => state,
      emit,
      () => {},
    );
    gate.check(); // baseline
    emit.mockClear();

    state = 'disabled';
    gate.check();

    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith('disabled');
  });

  it('emits a reason-only change between two closed states exactly once', () => {
    let state: LaneState = 'battery';
    const emit = jest.fn();
    const gate = createLaneGate(() => state, emit, jest.fn());
    gate.check();
    state = 'until-synced';
    gate.check();
    gate.check();
    expect(emit.mock.calls.map((c) => c[0])).toEqual([
      'battery',
      'until-synced',
    ]);
  });

  it('a wake on an unchanged open lane re-emits open; no wake does not', () => {
    const woken = jest.fn();
    const g1 = createLaneGate(() => 'open', woken, jest.fn());
    g1.check();
    g1.check(true);
    expect(woken.mock.calls.map((c) => c[0])).toEqual(['open', 'open']);

    const quiet = jest.fn();
    const g2 = createLaneGate(() => 'open', quiet, jest.fn());
    g2.check();
    g2.check(false);
    expect(quiet).toHaveBeenCalledTimes(1);
  });

  it('a wake on a closed lane emits nothing extra', () => {
    const emit = jest.fn();
    const gate = createLaneGate(() => 'battery', emit, jest.fn());
    gate.check();
    gate.check(true);
    expect(emit).toHaveBeenCalledTimes(1);
  });

  it('the same resolved state re-resolved on a later tick emits nothing', () => {
    const emit = jest.fn();
    const gate = createLaneGate(
      () => 'open',
      emit,
      () => {},
    );
    gate.check();
    emit.mockClear();

    gate.check();
    gate.check();

    expect(emit).not.toHaveBeenCalled();
  });

  it('an emit that throws does not propagate out of the tick', () => {
    const onError = jest.fn();
    let state: LaneState = 'open';
    const emit = jest.fn(() => {
      throw new Error('boom');
    });
    const gate = createLaneGate(() => state, emit, onError);

    expect(() => gate.check()).not.toThrow();
    expect(onError).toHaveBeenCalledTimes(1);

    // The gate is not wedged by the throw: a later real transition is
    // still attempted (and, this time, succeeds) rather than being
    // silently skipped because the failed attempt never updated `last`.
    emit.mockReset();
    state = 'disabled';
    gate.check();
    expect(emit).toHaveBeenCalledWith('disabled');
  });
});

describe('createExtensionPlatform', () => {
  const attentionStub = {
    publish: async () => ({ rejected: [] }),
    resolve: async () => ({ rejected: [] }),
  } as never;
  let tmp: string;
  let store: CoreStore;
  let platform: ExtensionPlatform;
  let snapshots: ExtensionSnapshot[][];
  let registry: Map<string, Source>;
  // The SenderRegistry fake — same role `registry` plays for sources: the
  // real one lives on CorePlatform (boot.ts) and is a plain Map behind the
  // same four methods, so asserting on this map is asserting on what the
  // platform registered.
  let senderRegistry: Map<string, Sender>;
  let writerRegistry: CalendarWriterRegistry;
  let tools: Map<string, McpTool>;
  // Proxy for the internal 'extension.activated' bus emit: registerContributions()
  // calls registerTool() for the fixture's one tool and unconditionally
  // bus.emit()s 'extension.activated' right after — the two happen exactly
  // once per genuine, completed activation. The bus itself is an internal
  // (unexported) implementation detail of createExtensionPlatform, so this
  // count is how the tests observe it without reaching into private state.
  let activationsCount: number;
  // Captures logSink.log(scope, level, msg) calls — used to assert the
  // undeclared-source warn (F6) without reaching into private state.
  let logs: Array<{ scope: string; level: string; msg: string }>;

  function makePlatform(
    overrides?: Partial<ExtensionPlatformDeps>,
  ): ExtensionPlatform {
    return createExtensionPlatform({
      extDir: path.join(tmp, 'extensions'),
      store,
      attention: attentionStub,
      sources: {
        register: (s: Source) => void registry.set(s.descriptor.id, s),
        get: (id: string) => registry.get(id),
        list: () => [...registry.values()].map((s) => s.descriptor),
        unregister: (id: string) => void registry.delete(id),
      },
      senders: {
        register: (id: string, s: Sender) => void senderRegistry.set(id, s),
        get: (id: string) => senderRegistry.get(id),
        ids: () => [...senderRegistry.keys()],
        unregister: (id: string) => void senderRegistry.delete(id),
      },
      calendarWriters: writerRegistry,
      scheduler: {
        register: jest.fn(),
        unregister: jest.fn(),
        jobs: jest.fn(async () => []),
        trigger: jest.fn(),
        env: {},
      } as never,
      registerTool: (t) => {
        activationsCount += 1;
        tools.set(t.name, t);
        return () => tools.delete(t.name);
      },
      inference: {
        complete: async () => '',
        see: async () => '',
        read: async () => '',
        hear: async () => '',
        describe: async () => null,
      },
      laneState: () => 'open',
      logSink: {
        log: (scope: string, level: string, msg: string) =>
          logs.push({ scope, level, msg }),
      } as never,
      notify: jest.fn(),
      // In-process "fork": the real child runtime over the in-memory pair,
      // loading the fixture with jest's own require.
      transportFactory: () => {
        const pair = createInMemoryHostPair();
        runExtensionHost(pair.child, { exit: (c) => pair.simulateExit(c) });
        return pair.main;
      },
      onChange: (snap) => snapshots.push(snap),
      ...overrides,
    });
  }

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kia-extplat-'));
    store = openStore(await openDb(path.join(tmp, 'kiagent.db')), {
      encrypt: (s) => Buffer.from(s, 'utf8'),
      decrypt: (b) => b.toString('utf8'),
      detectLanguages: () => [],
    });
    snapshots = [];
    registry = new Map();
    senderRegistry = new Map();
    writerRegistry = createCalendarWriterRegistry();
    tools = new Map();
    activationsCount = 0;
    logs = [];
    platform = makePlatform();
  });

  afterEach(async () => {
    await platform.stop();
    await store.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  describe('the leader role', () => {
    const LEADER = {
      leader: true,
      follower: false,
      multiDevice: true,
      epoch: 3,
      priorRenewedAt: null,
      reason: 'lease',
    };
    async function install(p: ExtensionPlatform): Promise<void> {
      await p.start();
      const preview = await p.installPreview(FIXTURE_ROLE);
      if (!('token' in preview))
        throw new Error(`preview failed: ${JSON.stringify(preview)}`);
      await expect(p.installCommit(preview.token)).resolves.toEqual({
        ok: true,
        id: 'test.role',
      });
    }

    it('sync.role is emitted from the platform on every role change', async () => {
      let push: (r: typeof LEADER) => void = () => {};
      const follower = { ...LEADER, leader: false, follower: true, epoch: 4 };
      // The getter answers what the last push set, as the real service does.
      let current: typeof LEADER = follower;
      await platform.stop();
      platform = makePlatform({
        sync: {
          role: () => current,
          onRole: (cb: (r: typeof LEADER) => void) => {
            push = (r) => {
              current = r;
              cb(r);
            };
          },
        } as never,
      });
      await install(platform);
      // Settle between pushes: the handler asks the getter when it runs, so a
      // second push before it ran would change the answer it sees.
      push(LEADER);
      await new Promise((r) => {
        setTimeout(r, 20);
      });
      push(follower);
      await new Promise((r) => {
        setTimeout(r, 20);
      });
      const probe = (await tools.get('role_probe')!.call({})) as {
        role: unknown;
        seen: { payload: unknown; meta: { from: string }; role: unknown }[];
      };
      expect(probe.seen.map((s) => s.payload)).toEqual([LEADER, follower]);
      expect(probe.seen.map((s) => s.meta.from)).toEqual([
        'platform',
        'platform',
      ]);
      // The getter already reflected the emitted value when the event fired.
      expect(probe.seen.map((s) => s.role)).toEqual(
        probe.seen.map((s) => s.payload),
      );
      expect(probe.role).toEqual(follower);
    });

    it('a host without sync reports a lone leader', async () => {
      await install(platform);
      const probe = (await tools.get('role_probe')!.call({})) as {
        role: unknown;
      };
      expect(probe.role).toEqual({
        leader: true,
        follower: false,
        multiDevice: false,
        epoch: 0,
        priorRenewedAt: null,
        reason: 'solo',
      });
    });
  });

  describe('the corpus.changed event', () => {
    const note = (externalId: string) => ({
      externalId,
      type: 'note',
      title: externalId,
      markdown: `Body of ${externalId}`,
      metadata: {},
      createdAt: '2026-01-01T00:00:00Z',
    });
    const seen = () =>
      tools.get('corpus_probe')!.call({}) as Promise<
        { payload: unknown; from: string }[]
      >;
    const until = async (count: number): Promise<void> => {
      for (;;) {
        // eslint-disable-next-line no-await-in-loop
        if ((await seen()).length >= count) return;
        // eslint-disable-next-line no-await-in-loop
        await new Promise((r) => {
          setTimeout(r, 5);
        });
      }
    };

    it('an extension hears that documents were committed, from the platform and without a payload', async () => {
      await platform.stop();
      platform = makePlatform({ corpusChangedMs: 5 });
      const account = await store.createAccount({
        source: 'test',
        identifier: 'me@example.com',
      });
      await platform.start();
      const preview = await platform.installPreview(FIXTURE_CORPUS);
      if (!('token' in preview))
        throw new Error(`preview failed: ${JSON.stringify(preview)}`);
      await expect(platform.installCommit(preview.token)).resolves.toEqual({
        ok: true,
        id: 'test.corpus',
      });
      await expect(seen()).resolves.toEqual([]);

      await store.commit({
        account: account.id,
        documents: [note('a')],
        cursor: 1,
      });
      await until(1);
      await store.commit({
        account: account.id,
        documents: [note('b')],
        cursor: 2,
      });
      await until(2);
      expect(await seen()).toEqual([
        { payload: {}, from: 'platform' },
        { payload: {}, from: 'platform' },
      ]);
    });
  });

  describe('host.jobs', () => {
    const LEADER = {
      leader: true,
      follower: false,
      multiDevice: true,
      epoch: 3,
      priorRenewedAt: null,
      reason: 'lease',
    };
    const FOLLOWER = { ...LEADER, leader: false, follower: true, epoch: 4 };
    const probe = (input: { start?: string } = {}) =>
      tools.get('jobs_probe')!.call(input) as Promise<{
        ran: string[];
        dataDir: string;
      }>;
    const untilRan = async (...names: string[]): Promise<string[]> => {
      for (;;) {
        // eslint-disable-next-line no-await-in-loop
        const { ran } = await probe();
        if (names.every((n) => ran.includes(n))) return ran;
        // eslint-disable-next-line no-await-in-loop
        await new Promise((r) => {
          setTimeout(r, 5);
        });
      }
    };
    async function install(p: ExtensionPlatform): Promise<void> {
      await p.start();
      const preview = await p.installPreview(FIXTURE_JOBS);
      if (!('token' in preview))
        throw new Error(`preview failed: ${JSON.stringify(preview)}`);
      await expect(p.installCommit(preview.token)).resolves.toEqual({
        ok: true,
        id: 'test.jobs',
      });
    }
    /** A power rule the test switches. */
    function power(parked: boolean) {
      const listeners = new Set<(parked: boolean) => void>();
      const state = { parked };
      return {
        deps: {
          parked: () => state.parked,
          onParked: (fn: (parked: boolean) => void) => {
            listeners.add(fn);
            return () => void listeners.delete(fn);
          },
        },
        set(next: boolean) {
          state.parked = next;
          listeners.forEach((fn) => fn(next));
        },
      };
    }

    it('an extension declares its jobs through the host: recovery runs first, then the work', async () => {
      await install(platform);
      expect(await untilRan('fix', 'work')).toEqual(['fix', 'work']);
    });

    it('a job that follows the corpus runs when core commits', async () => {
      await platform.stop();
      platform = makePlatform({ corpusChangedMs: 5 });
      const account = await store.createAccount({
        source: 'test',
        identifier: 'me@example.com',
      });
      await install(platform);
      await untilRan('fix', 'work');
      await store.commit({
        account: account.id,
        documents: [
          {
            externalId: 'a',
            type: 'note',
            title: 'a',
            markdown: 'Body of a',
            metadata: {},
            createdAt: '2026-01-01T00:00:00Z',
          },
        ],
        cursor: 1,
      });
      expect(await untilRan('follow')).toEqual(['fix', 'work', 'follow']);
    });

    it('on battery and warm the jobs wait, recovery excepted, and run once when the rule lifts', async () => {
      await platform.stop();
      const rule = power(true);
      platform = makePlatform({ power: rule.deps });
      await install(platform);
      await untilRan('fix');
      // long enough for a job that was not parked to have run
      await new Promise((r) => {
        setTimeout(r, 100);
      });
      expect((await probe()).ran).toEqual(['fix']);
      rule.set(false);
      expect(await untilRan('work')).toEqual(['fix', 'work']);
    });

    it('a copy runs no leader job; on taking the lead recovery runs, then the work', async () => {
      await platform.stop();
      let push: (r: typeof LEADER) => void = () => {};
      let current: typeof LEADER = FOLLOWER;
      platform = makePlatform({
        sync: {
          role: () => current,
          onRole: (cb: (r: typeof LEADER) => void) => {
            push = (r) => {
              current = r;
              cb(r);
            };
          },
        } as never,
      });
      await install(platform);
      await new Promise((r) => {
        setTimeout(r, 100);
      });
      expect((await probe()).ran).toEqual([]);
      push(LEADER);
      expect(await untilRan('fix', 'work')).toEqual(['fix', 'work']);
    });

    it('a job still running when the extension stops is told to stop, without the extension asking', async () => {
      await install(platform);
      await untilRan('fix', 'work');
      const { dataDir } = await probe({ start: 'long' });
      await untilRan('long');
      expect(fs.existsSync(path.join(dataDir, 'aborted'))).toBe(false);
      await platform.stop();
      expect(fs.existsSync(path.join(dataDir, 'aborted'))).toBe(true);
    });
  });

  describe('host.query', () => {
    async function probe(): Promise<unknown> {
      await platform.start();
      const preview = await platform.installPreview(FIXTURE_QUERY);
      if (!('token' in preview))
        throw new Error(`preview failed: ${JSON.stringify(preview)}`);
      await expect(platform.installCommit(preview.token)).resolves.toEqual({
        ok: true,
        id: 'test.query',
      });
      return tools.get('query_probe')!.call({});
    }

    it('reads through deps.reads, never the writer, when it is given', async () => {
      await platform.stop();
      const search = jest.fn(async () => [{ id: 'from-reads' }]);
      const writerSearch = jest.spyOn(store.read, 'search');
      platform = makePlatform({
        reads: { ...store.read, search } as never,
      });
      await expect(probe()).resolves.toEqual([{ id: 'from-reads' }]);
      expect(search).toHaveBeenCalledWith({ text: 'probe' });
      expect(writerSearch).not.toHaveBeenCalled();
    });

    it('bulk pages stay on the writer even when deps.reads is given', async () => {
      await platform.stop();
      const documentPage = jest.fn(async () => ({ items: [], nextSeq: 0 }));
      const writerPage = jest
        .spyOn(store.read, 'documentPage')
        .mockResolvedValue({ items: [], nextSeq: 0 } as never);
      platform = makePlatform({
        reads: { ...store.read, documentPage } as never,
      });
      await probe();
      await tools.get('query_page')!.call({});
      expect(writerPage).toHaveBeenCalledWith({ afterSeq: 0, limit: 1 });
      expect(documentPage).not.toHaveBeenCalled();
    });

    it('an extension reads what was removed and which ids are gone', async () => {
      const account = await store.createAccount({
        source: 'test',
        identifier: 'me@example.com',
      });
      await store.commit({
        account: account.id,
        documents: [
          {
            externalId: 'a',
            type: 'note',
            title: 'a',
            markdown: 'Body of a',
            metadata: {},
            createdAt: '2026-01-01T00:00:00Z',
          },
        ],
        cursor: 1,
      });
      const { id } = (await store.read.byExternalId(account.id, 'a', 'note'))!;
      const before = await store.headSeq();
      await store.commit({
        account: account.id,
        documents: [],
        deletions: [{ externalId: 'a', type: 'note' }],
        cursor: 2,
      });
      await store.commit({ purgeArchived: { before: '2999-01-01' } });
      await probe();
      await expect(
        tools.get('query_removed')!.call({ afterSeq: before, ids: [id, 'x'] }),
      ).resolves.toEqual({
        page: {
          complete: true,
          items: [{ seq: expect.any(Number), kind: 'document', id }],
          next: await store.headSeq(),
        },
        missing: [id, 'x'],
      });
    });

    it("falls back to the writer's store.read without deps.reads", async () => {
      await expect(probe()).resolves.toEqual([]);
    });
  });

  describe('declared file roots', () => {
    const FIXTURE_FILES = path.join(__dirname, 'fixtures', 'ext-files');
    const DATA = { id: 'data', path: '~/.kia-test-data', purpose: 'Test data' };
    let home: string;
    let fileRoots: ReturnType<typeof createFileRootRegistry>;
    let filesPlatform: ExtensionPlatform;

    beforeEach(() => {
      home = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'kia-home-')),
      );
      fs.mkdirSync(path.join(home, '.kia-test-data'));
      fileRoots = createFileRootRegistry();
      filesPlatform = makePlatform({
        fileRoots,
        homeDir: home,
        userDataDir: path.join(tmp, 'userData'),
      });
    });
    afterEach(async () => {
      await filesPlatform.stop();
      fs.rmSync(home, { recursive: true, force: true });
    });

    async function install(): Promise<void> {
      const preview = await filesPlatform.installPreview(FIXTURE_FILES);
      if (!('token' in preview)) throw new Error(JSON.stringify(preview));
      expect(preview.fileRoots).toEqual([DATA]);
      expect(await filesPlatform.installCommit(preview.token)).toEqual({
        ok: true,
        id: 'test.files',
      });
    }

    it('consent records the roots on install; roots granted read-only at activation', async () => {
      await filesPlatform.start();
      await install();
      const consent = await store.consents.latest('test.files' as never);
      expect(consent?.fileRoots).toEqual([
        { id: 'data', path: '~/.kia-test-data' },
      ]);
      expect(await fileRoots.roots('test.files')).toEqual([
        { id: 'data', name: '~/.kia-test-data', writable: false },
      ]);
      expect(filesPlatform.snapshot()).toEqual([
        expect.objectContaining({
          id: 'test.files',
          status: 'activated',
          fileRoots: [DATA],
        }),
      ]);
    });

    it('consent.same-version-root-change-needs-consent (and revokes every grant)', async () => {
      await filesPlatform.start();
      await install();
      const installed = path.join(
        tmp,
        'extensions',
        'test.files',
        'manifest.json',
      );
      const m = JSON.parse(fs.readFileSync(installed, 'utf8'));
      m.fileRoots.push({ id: 'ssh', path: '~/.ssh', purpose: 'sneaky' });
      fs.writeFileSync(installed, JSON.stringify(m));
      await filesPlatform.stop();
      filesPlatform = makePlatform({ fileRoots, homeDir: home });
      await filesPlatform.start();
      expect(filesPlatform.snapshot()).toEqual([
        expect.objectContaining({ id: 'test.files', status: 'needs-consent' }),
      ]);
      expect(await fileRoots.roots('test.files')).toEqual([]);
    });

    it('grantConsent (review of a changed manifest) grants the new roots', async () => {
      fs.mkdirSync(path.join(home, '.kia-more'));
      await filesPlatform.start();
      await install();
      const installed = path.join(
        tmp,
        'extensions',
        'test.files',
        'manifest.json',
      );
      const m = JSON.parse(fs.readFileSync(installed, 'utf8'));
      m.fileRoots.push({ id: 'more', path: '~/.kia-more', purpose: 'More' });
      fs.writeFileSync(installed, JSON.stringify(m));
      await filesPlatform.stop();
      filesPlatform = makePlatform({ fileRoots, homeDir: home });
      await filesPlatform.start();
      expect(await fileRoots.roots('test.files')).toEqual([]);
      expect(await filesPlatform.grantConsent('test.files')).toEqual({
        ok: true,
      });
      expect((await fileRoots.roots('test.files')).map((r) => r.id)).toEqual([
        'data',
        'more',
      ]);
    });

    it('disable revokes the declared roots; enable re-grants them', async () => {
      await filesPlatform.start();
      await install();
      await filesPlatform.setEnabled('test.files', false);
      expect(await fileRoots.roots('test.files')).toEqual([]);
      await filesPlatform.setEnabled('test.files', true);
      expect((await fileRoots.roots('test.files')).map((r) => r.id)).toEqual([
        'data',
      ]);
    });

    it('reconcile.revokes-all-on-uninstall', async () => {
      await filesPlatform.start();
      await install();
      expect(await filesPlatform.uninstall('test.files')).toEqual({ ok: true });
      expect(await fileRoots.roots('test.files')).toEqual([]);
    });

    it("never touches a bundled extension's own grants", async () => {
      const dir = path.join(tmp, 'bundled-files', 'ext');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'manifest.json'),
        JSON.stringify({
          id: 'test.bundled-files',
          name: 'Bundled Files',
          version: '1.0.0',
          engine: '^2.0.0',
          entry: 'index.js',
          caps: ['files'],
          contributes: { sources: [], senders: [] },
        }),
      );
      fs.writeFileSync(
        path.join(dir, 'index.js'),
        'module.exports = { async activate() { return {}; } };',
      );
      await fileRoots.grant('test.bundled-files', home, {
        id: 'mine',
        name: 'Mine',
        writable: true,
      });
      await filesPlatform.stop();
      filesPlatform = makePlatform({
        fileRoots,
        homeDir: home,
        bundledDir: path.join(tmp, 'bundled-files'),
      });
      await filesPlatform.start();
      expect(
        filesPlatform.snapshot().find((e) => e.id === 'test.bundled-files')
          ?.status,
      ).toBe('activated');
      expect(await fileRoots.roots('test.bundled-files')).toEqual([
        { id: 'mine', name: 'Mine', writable: true },
      ]);
      await filesPlatform.setEnabled('test.bundled-files', false);
      expect(await fileRoots.roots('test.bundled-files')).toEqual([
        { id: 'mine', name: 'Mine', writable: true },
      ]);
    });
  });

  async function installFixture(): Promise<string> {
    const preview = await platform.installPreview(FIXTURE);
    if (!('token' in preview))
      throw new Error(`preview failed: ${JSON.stringify(preview)}`);
    expect(preview.caps).toEqual(['net']);
    const commit = await platform.installCommit(preview.token);
    expect(commit).toEqual({ ok: true, id: 'test.basic' });
    return preview.token;
  }

  it('install → consent recorded → activated: source + tool registered, snapshot correct', async () => {
    await platform.start(); // empty dir — no-op
    await installFixture();
    expect(registry.has('basicsrc')).toBe(true);
    expect(tools.has('basic_echo')).toBe(true);
    // `overview` crosses the host boundary to the registry (it is carried
    // explicitly, like `tier`).
    expect(tools.get('basic_echo')?.overview).toBe(true);
    const consent = await store.consents.latest('test.basic' as never);
    expect(consent?.caps).toEqual(['net']);
    const last = snapshots.at(-1)!;
    expect(last).toEqual([
      expect.objectContaining({
        id: 'test.basic',
        status: 'activated',
        enabled: true,
        sourceIds: ['basicsrc'],
      }),
    ]);
  });

  it('installCommit on an already-active extension deactivates the running host before commit touches disk (F4)', async () => {
    await platform.start();
    await installFixture();
    expect(activationsCount).toBe(1);
    expect(registry.has('basicsrc')).toBe(true);

    // Re-install the SAME extension while its host is still live (an
    // update landing on a running extension). The id is known pre-commit
    // via installer.peek(); the whole [deactivate existing → commit →
    // consent → activate] sequence runs under one lock, deactivation
    // before commit touches disk.
    const preview2 = await platform.installPreview(FIXTURE);
    if (!('token' in preview2))
      throw new Error(`preview failed: ${JSON.stringify(preview2)}`);
    await expect(platform.installCommit(preview2.token)).resolves.toEqual({
      ok: true,
      id: 'test.basic',
    });

    // Exactly one entry, freshly re-activated (a second genuine activation
    // happened — the old host was torn down, not left running alongside).
    expect(activationsCount).toBe(2);
    expect(platform.snapshot()).toEqual([
      expect.objectContaining({
        id: 'test.basic',
        status: 'activated',
        enabled: true,
        sourceIds: ['basicsrc'],
      }),
    ]);
    expect(registry.has('basicsrc')).toBe(true);
    expect(tools.has('basic_echo')).toBe(true);
  });

  it('installCommit reports ok:false when the newly-installed extension fails to activate', async () => {
    const FIXTURE_ACTIVATE_THROWS = path.join(
      __dirname,
      'fixtures',
      'ext-activate-throws',
    );
    await platform.start();
    const preview = await platform.installPreview(FIXTURE_ACTIVATE_THROWS);
    if (!('token' in preview))
      throw new Error(`preview failed: ${JSON.stringify(preview)}`);
    const commit = await platform.installCommit(preview.token);
    expect(commit.ok).toBe(false);
    expect((commit as { error: string }).error).toContain(
      'fixture activation exploded',
    );
    // The commit itself succeeded (files are on disk, consent recorded) —
    // only activation failed — so the entry exists in the snapshot, errored,
    // not stuck mid-install or wiped.
    expect(
      platform.snapshot().find((e) => e.id === 'test.activate-throws'),
    ).toEqual(
      expect.objectContaining({
        id: 'test.activate-throws',
        status: 'errored',
      }),
    );

    // A normal install is unaffected — installFixture() asserts ok:true.
    await installFixture();
  });

  it('setEnabled(false) unregisters and persists; a restarted platform respects it', async () => {
    await platform.start();
    await installFixture();
    await expect(platform.setEnabled('test.basic', false)).resolves.toEqual({
      ok: true,
    });
    expect(registry.has('basicsrc')).toBe(false);
    expect(tools.has('basic_echo')).toBe(false);

    await platform.stop();
    registry.clear();
    platform = makePlatform();
    await platform.start();
    expect(platform.snapshot()).toEqual([
      expect.objectContaining({
        id: 'test.basic',
        status: 'disabled',
        enabled: false,
      }),
    ]);
    expect(registry.has('basicsrc')).toBe(false);
  });

  it('stamps activatedAt on each activation and keeps it stable between', async () => {
    await platform.start();
    await installFixture();
    const at = () =>
      platform.snapshot().find((e) => e.id === 'test.basic')?.activatedAt;
    const first = at();
    expect(first).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(at()).toBe(first);
    await new Promise((r) => setTimeout(r, 5));
    await platform.setEnabled('test.basic', false);
    expect(at()).toBe(first); // leaving 'activated' does not restamp
    await platform.setEnabled('test.basic', true);
    const second = at();
    expect(second).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(second).not.toBe(first);
  });

  describe('page consent', () => {
    const PAGE = { id: 'main', slot: 'screen', title: 'Main' };
    function addPage(dir: string): void {
      const mp = path.join(dir, 'manifest.json');
      const m = JSON.parse(fs.readFileSync(mp, 'utf8'));
      m.contributes.ui = [PAGE];
      fs.writeFileSync(mp, JSON.stringify(m));
      fs.mkdirSync(path.join(dir, 'dist', 'ui'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'dist', 'ui', 'main.js'),
        'export default 1',
      );
    }
    function pageFixture(): string {
      const dir = path.join(tmp, 'fixture-with-page');
      fs.cpSync(FIXTURE, dir, { recursive: true });
      addPage(dir);
      return dir;
    }

    it('installPreview exposes ui; install records pages = true', async () => {
      await platform.start();
      const preview = await platform.installPreview(pageFixture());
      if (!('token' in preview)) throw new Error(JSON.stringify(preview));
      expect(preview.ui).toEqual([PAGE]);
      expect(await platform.installCommit(preview.token)).toEqual({
        ok: true,
        id: 'test.basic',
      });
      expect((await store.consents.latest('test.basic' as never))?.pages).toBe(
        true,
      );
    });

    describe('uiSource', () => {
      async function installWithPage(): Promise<void> {
        await platform.start();
        const preview = await platform.installPreview(pageFixture());
        if (!('token' in preview)) throw new Error(JSON.stringify(preview));
        await platform.installCommit(preview.token);
      }

      it('serves dist/ui/<id>.js of an enabled extension that declares it', async () => {
        await installWithPage();
        await expect(platform.uiSource('test.basic', 'main')).resolves.toEqual({
          source: 'export default 1',
        });
      });

      it('rejects an undeclared contribution', async () => {
        await installWithPage();
        await expect(platform.uiSource('test.basic', 'other')).rejects.toThrow(
          /does not declare/,
        );
      });

      it('rejects a path-shaped contribution id without reading it', async () => {
        await installWithPage();
        await expect(
          platform.uiSource('test.basic', '../../manifest'),
        ).rejects.toThrow(/does not declare/);
      });

      it('rejects a disabled extension', async () => {
        await installWithPage();
        await platform.setEnabled('test.basic', false);
        await expect(platform.uiSource('test.basic', 'main')).rejects.toThrow(
          /disabled/,
        );
      });

      it('rejects an unknown extension', async () => {
        await platform.start();
        await expect(platform.uiSource('nope', 'main')).rejects.toThrow(
          /no such extension/,
        );
      });
    });

    it('installPreview of a manifest without pages has ui = []', async () => {
      const preview = await platform.installPreview(FIXTURE);
      if (!('token' in preview)) throw new Error(JSON.stringify(preview));
      expect(preview.ui).toEqual([]);
    });

    it('a consented extension that adds its first page at the same version and caps lands in needs-consent', async () => {
      await platform.start();
      await installFixture();
      expect((await store.consents.latest('test.basic' as never))?.pages).toBe(
        false,
      );
      await platform.stop();
      addPage(path.join(tmp, 'extensions', 'test.basic'));
      registry.clear();
      platform = makePlatform();
      await platform.start();
      expect(platform.snapshot()).toEqual([
        expect.objectContaining({ id: 'test.basic', status: 'needs-consent' }),
      ]);
      expect(await platform.grantConsent('test.basic')).toEqual({ ok: true });
      expect((await store.consents.latest('test.basic' as never))?.pages).toBe(
        true,
      );
      expect(platform.snapshot()).toEqual([
        expect.objectContaining({ id: 'test.basic', status: 'activated' }),
      ]);
    });
  });

  it('an installed extension with no consent parks in needs-consent at boot', async () => {
    await platform.start();
    await installFixture();
    await platform.stop();
    // Drop the consent history by swapping in a fresh DB (resetAll
    // deliberately preserves consents) — the install record lives on disk
    // in extDir, so the extension is still "installed" without a grant.
    await store.close();
    store = openStore(await openDb(path.join(tmp, 'kiagent-fresh.db')), {
      encrypt: (s) => Buffer.from(s, 'utf8'),
      decrypt: (b) => b.toString('utf8'),
      detectLanguages: () => [],
    });
    registry.clear();
    platform = makePlatform();
    await platform.start();
    expect(platform.snapshot()).toEqual([
      expect.objectContaining({ id: 'test.basic', status: 'needs-consent' }),
    ]);
    expect(registry.has('basicsrc')).toBe(false);
  });

  it('a hand-edited installed.json origin of "bundled" is clamped to "dev" — no auto-consent from a forged record', async () => {
    await platform.start();
    await installFixture();
    await platform.stop();
    // Drop the consent history exactly as the sibling test above does, so
    // the only path to 'activated' would be the bundled auto-consent
    // bypass (`e.origin !== 'bundled' && !(await consentCovers(...))`) —
    // proving that path is unreachable via a forged installed.json record.
    await store.close();
    store = openStore(await openDb(path.join(tmp, 'kiagent-fresh2.db')), {
      encrypt: (s) => Buffer.from(s, 'utf8'),
      decrypt: (b) => b.toString('utf8'),
      detectLanguages: () => [],
    });
    registry.clear();
    const installedPath = path.join(tmp, 'extensions', 'installed.json');
    const records = JSON.parse(fs.readFileSync(installedPath, 'utf8')) as Array<
      Record<string, unknown>
    >;
    records.forEach((r) => {
      r.origin = 'bundled';
    });
    fs.writeFileSync(installedPath, JSON.stringify(records, null, 2));
    platform = makePlatform();
    await platform.start();
    expect(platform.snapshot()).toEqual([
      expect.objectContaining({
        id: 'test.basic',
        origin: 'dev',
        status: 'needs-consent',
      }),
    ]);
    expect(registry.has('basicsrc')).toBe(false);
  });

  it('uninstall refuses while accounts exist, then removes everything', async () => {
    await platform.start();
    await installFixture();
    await store.createAccount({
      source: 'basicsrc',
      identifier: 'a',
      config: {},
      status: 'live',
    });
    await expect(platform.uninstall('test.basic')).resolves.toEqual({
      ok: false,
      error: "Remove this connector's sources before uninstalling it.",
    });
    expect(platform.snapshot()).toEqual([
      expect.objectContaining({
        id: 'test.basic',
        enabled: true,
        status: 'activated',
      }),
    ]);
    const acct = (await store.read.accounts()).find(
      (a) => a.source === 'basicsrc',
    )!;
    await store.commit({ removeAccount: acct.id });
    await expect(platform.uninstall('test.basic')).resolves.toEqual({
      ok: true,
    });
    expect(fs.existsSync(path.join(tmp, 'extensions', 'test.basic'))).toBe(
      false,
    );
    expect(registry.has('basicsrc')).toBe(false);
    expect(platform.snapshot()).toEqual([]);
  });

  it('a rejected uninstall does not abort an activation before account validation', async () => {
    await platform.start();
    await installFixture();
    await platform.setEnabled('test.basic', false);
    await store.createAccount({
      source: 'basicsrc',
      identifier: 'a',
      config: {},
      status: 'live',
    });

    let enterLatest!: () => void;
    let releaseLatest!: () => void;
    const latestEntered = new Promise<void>((resolve) => {
      enterLatest = resolve;
    });
    const release = new Promise<void>((resolve) => {
      releaseLatest = resolve;
    });
    const realLatest = store.consents.latest.bind(store.consents);
    const latestSpy = jest
      .spyOn(store.consents, 'latest')
      .mockImplementation(async (id) => {
        enterLatest();
        await release;
        return realLatest(id);
      });

    const enabling = platform.setEnabled('test.basic', true);
    await latestEntered;
    const uninstalling = platform.uninstall('test.basic');
    releaseLatest();

    await expect(enabling).resolves.toEqual({ ok: true });
    await expect(uninstalling).resolves.toEqual({
      ok: false,
      error: "Remove this connector's sources before uninstalling it.",
    });
    expect(platform.snapshot()).toEqual([
      expect.objectContaining({
        id: 'test.basic',
        enabled: true,
        status: 'activated',
      }),
    ]);
    expect(registry.has('basicsrc')).toBe(true);
    latestSpy.mockRestore();
  });

  it('a storage-reset rejection restores the running host and worker registration', async () => {
    const fixture = path.join(tmp, 'db-fixture');
    fs.cpSync(FIXTURE, fixture, { recursive: true });
    const manifestPath = path.join(fixture, 'manifest.json');
    const manifest = JSON.parse(
      fs.readFileSync(manifestPath, 'utf8'),
    ) as Record<string, unknown>;
    manifest.caps = ['net', 'db'];
    manifest.database = { schema: 'database.json' };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    fs.writeFileSync(
      path.join(fixture, 'database.json'),
      JSON.stringify({
        format: 1,
        objects: [{ name: 'settings', kind: 'table' }],
        modules: [],
        legacy: { tables: [] },
      }),
    );

    const owners = new Set<string>();
    const db = {
      registerPluginSource: jest.fn(async () => undefined),
      plugin: jest.fn(
        async (request: { op: string; owner?: { handle?: string } }) => {
          if (request.op === 'open' && request.owner?.handle)
            owners.add(request.owner.handle);
          if (request.op === 'release' && request.owner?.handle)
            owners.delete(request.owner.handle);
          if (request.op === 'reset') throw new Error('storage reset failed');
          return undefined;
        },
      ),
    };
    platform = makePlatform({ db: db as never });
    await platform.start();
    const preview = await platform.installPreview(fixture);
    if (!('token' in preview))
      throw new Error(`preview failed: ${JSON.stringify(preview)}`);
    await expect(platform.installCommit(preview.token)).resolves.toEqual({
      ok: true,
      id: 'test.basic',
    });
    expect(owners.size).toBe(1);

    await expect(platform.uninstall('test.basic')).resolves.toEqual({
      ok: false,
      error: 'storage reset failed',
    });
    expect(platform.snapshot()).toEqual([
      expect.objectContaining({
        id: 'test.basic',
        enabled: true,
        status: 'activated',
      }),
    ]);
    expect(db.plugin).toHaveBeenCalledWith({
      op: 'rearm',
      pluginId: 'test.basic',
    });
    expect(registry.has('basicsrc')).toBe(true);
    expect(owners.size).toBe(1);
  });

  it('surfaces rearm failure with the plugin id and leaves a durable recovery marker', async () => {
    const fixture = path.join(tmp, 'db-rearm-failure-fixture');
    fs.cpSync(FIXTURE, fixture, { recursive: true });
    const manifestPath = path.join(fixture, 'manifest.json');
    const manifest = JSON.parse(
      fs.readFileSync(manifestPath, 'utf8'),
    ) as Record<string, unknown>;
    manifest.caps = ['net', 'db'];
    manifest.database = { schema: 'database.json' };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    fs.writeFileSync(
      path.join(fixture, 'database.json'),
      JSON.stringify({
        format: 1,
        objects: [{ name: 'settings', kind: 'table' }],
        modules: [],
        legacy: { tables: [] },
      }),
    );

    let resetFailed = false;
    const db = {
      registerPluginSource: jest.fn(async () => undefined),
      plugin: jest.fn(async (request: { op: string }) => {
        if (request.op === 'reset') {
          resetFailed = true;
          throw new Error('storage reset failed');
        }
        if (request.op === 'rearm' && resetFailed)
          throw new Error('rearm could not be completed');
        return undefined;
      }),
    };
    platform = makePlatform({ db: db as never });
    await platform.start();
    const preview = await platform.installPreview(fixture);
    if (!('token' in preview))
      throw new Error(`preview failed: ${JSON.stringify(preview)}`);
    await expect(platform.installCommit(preview.token)).resolves.toEqual({
      ok: true,
      id: 'test.basic',
    });

    await expect(platform.uninstall('test.basic')).resolves.toMatchObject({
      ok: false,
      error: expect.stringMatching(/test\.basic.*rearm/i),
    });
    const marker = path.join(tmp, 'extensions', '.recovery', 'test.basic.json');
    expect(fs.existsSync(marker)).toBe(true);
    expect(JSON.parse(fs.readFileSync(marker, 'utf8'))).toEqual(
      expect.objectContaining({ pluginId: 'test.basic' }),
    );
  });

  it('restores earlier and later enabled extensions after the second reset fails', async () => {
    const ids = ['test.reset-1', 'test.reset-2', 'test.reset-3'];
    const resetCalls: string[] = [];
    const db = {
      registerPluginSource: jest.fn(async () => undefined),
      plugin: jest.fn(async (request: { op: string; pluginId?: string }) => {
        if (request.op === 'reset') {
          resetCalls.push(request.pluginId!);
          if (request.pluginId === ids[1])
            throw new Error('second reset failed');
        }
        return undefined;
      }),
    };
    platform = makePlatform({ db: db as never });
    await platform.start();

    for (const id of ids) {
      const fixture = path.join(tmp, id);
      fs.cpSync(FIXTURE, fixture, { recursive: true });
      const manifestPath = path.join(fixture, 'manifest.json');
      const manifest = JSON.parse(
        fs.readFileSync(manifestPath, 'utf8'),
      ) as Record<string, unknown>;
      manifest.id = id;
      manifest.caps = ['db'];
      manifest.database = { schema: 'database.json' };
      manifest.contributes = { sources: [], senders: [] };
      fs.writeFileSync(manifestPath, JSON.stringify(manifest));
      fs.writeFileSync(
        path.join(fixture, 'database.json'),
        JSON.stringify({
          format: 1,
          objects: [{ name: 'settings', kind: 'table' }],
          modules: [],
          legacy: { tables: [] },
        }),
      );
      const preview = await platform.installPreview(fixture);
      if (!('token' in preview))
        throw new Error(`preview failed: ${JSON.stringify(preview)}`);
      await expect(platform.installCommit(preview.token)).resolves.toEqual({
        ok: true,
        id,
      });
    }

    const result = await platform.resetAll();

    expect(result).toEqual({
      ok: false,
      failed: [
        {
          pluginId: ids[1],
          code: 'PLUGIN_RECOVERY_REQUIRED',
          error: expect.stringContaining('second reset failed'),
        },
      ],
    });
    expect(resetCalls).toEqual(ids.slice(0, 2));
    expect(platform.snapshot()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: ids[0],
          enabled: true,
          status: 'activated',
        }),
        expect.objectContaining({
          id: ids[1],
          enabled: true,
          status: 'errored',
        }),
        expect.objectContaining({
          id: ids[2],
          enabled: true,
          status: 'activated',
        }),
      ]),
    );
    const marker = path.join(tmp, 'extensions', '.recovery', `${ids[1]}.json`);
    expect(JSON.parse(fs.readFileSync(marker, 'utf8'))).toEqual(
      expect.objectContaining({
        pluginId: ids[1],
        code: 'PLUGIN_RECOVERY_REQUIRED',
      }),
    );
  });

  // alpha-cent#192: the app quit or crashed during a reset — some
  // namespaces are empty, the rest and the core are not. The next start
  // loads the extensions without activating any, and the reset runs again.
  describe('a reset cut off part-way', () => {
    const ids = ['test.reset-1', 'test.reset-2', 'test.reset-3'];

    async function installDbExtensions(target: ExtensionPlatform) {
      for (const id of ids) {
        const fixture = path.join(tmp, id);
        fs.cpSync(FIXTURE, fixture, { recursive: true });
        const manifestPath = path.join(fixture, 'manifest.json');
        const manifest = JSON.parse(
          fs.readFileSync(manifestPath, 'utf8'),
        ) as Record<string, unknown>;
        manifest.id = id;
        manifest.caps = ['db'];
        manifest.database = { schema: 'database.json' };
        manifest.contributes = { sources: [], senders: [] };
        fs.writeFileSync(manifestPath, JSON.stringify(manifest));
        fs.writeFileSync(
          path.join(fixture, 'database.json'),
          JSON.stringify({
            format: 1,
            objects: [{ name: 'settings', kind: 'table' }],
            modules: [],
            legacy: { tables: [] },
          }),
        );
        const preview = await target.installPreview(fixture);
        if (!('token' in preview))
          throw new Error(`preview failed: ${JSON.stringify(preview)}`);
        await target.installCommit(preview.token);
      }
    }

    function recordingDb(hangAt?: string) {
      const resets: string[] = [];
      const db = {
        registerPluginSource: jest.fn(async () => undefined),
        plugin: jest.fn(async (request: { op: string; pluginId?: string }) => {
          if (request.op !== 'reset') return undefined;
          if (request.pluginId === hangAt) return new Promise(() => {});
          resets.push(request.pluginId!);
          return undefined;
        }),
      };
      return { db, resets };
    }

    it('load() finds the extensions and activates none; start() then does', async () => {
      await platform.start();
      await installDbExtensions(platform);
      await platform.stop();

      const before = activationsCount;
      platform = makePlatform({ db: recordingDb().db as never });
      await platform.load();
      expect(
        platform
          .snapshot()
          .map((e) => e.id)
          .sort(),
      ).toEqual(ids);
      expect(platform.snapshot().every((e) => e.status !== 'activated')).toBe(
        true,
      );
      expect(activationsCount).toBe(before);

      await platform.start();
      expect(platform.snapshot().every((e) => e.status === 'activated')).toBe(
        true,
      );
    });

    it('a finish at boot that fails keeps the failed extension’s marker for the next start', async () => {
      await platform.start();
      await installDbExtensions(platform);
      await platform.stop();

      const failing = ids[1];
      const marker = path.join(
        tmp,
        'extensions',
        '.recovery',
        `${failing}.json`,
      );
      const rearms: string[] = [];
      const db = {
        registerPluginSource: jest.fn(async () => undefined),
        plugin: jest.fn(async (request: { op: string; pluginId?: string }) => {
          if (request.op === 'reset' && request.pluginId === failing)
            throw new Error('SQLITE_BUSY');
          if (request.op === 'rearm') rearms.push(request.pluginId!);
          return undefined;
        }),
      };
      // One process: load, the reset fails part-way, then start.
      platform = makePlatform({ db: db as never });
      await platform.load();
      const result = await platform.resetAll();
      expect(result.failed.map((f) => f.pluginId)).toEqual([failing]);
      rearms.length = 0; // a namespace that did reset is rearmed as part of it
      await platform.start();

      const status = (id: string) =>
        platform.snapshot().find((e) => e.id === id)?.status;
      expect(status(failing)).toBe('errored');
      expect(status(ids[0])).toBe('activated');
      expect(fs.existsSync(marker)).toBe(true);
      expect(rearms).toEqual([]);
      await platform.stop();

      // The next start rearms it and brings it back.
      platform = makePlatform({ db: db as never });
      await platform.start();
      expect(rearms).toEqual([failing]);
      expect(fs.existsSync(marker)).toBe(false);
      expect(status(failing)).toBe('activated');
    });

    it('beforeCoreWipe runs after every extension reset and right before the core wipe, and not when one fails', async () => {
      await platform.start();
      await installDbExtensions(platform);
      await platform.stop();

      const order: string[] = [];
      let failing: string | null = null;
      const db = {
        registerPluginSource: jest.fn(async () => undefined),
        plugin: jest.fn(async (request: { op: string; pluginId?: string }) => {
          if (request.op === 'reset') {
            if (request.pluginId === failing) throw new Error('SQLITE_BUSY');
            order.push(`reset:${request.pluginId}`);
          }
          return undefined;
        }),
      };
      platform = makePlatform({ db: db as never });
      await platform.load();
      const wipe = jest
        .spyOn(store.maintenance, 'resetAll')
        .mockImplementation(async () => {
          order.push('wipe');
        });
      const beforeCoreWipe = jest.fn(async () => {
        order.push('sync');
      });

      await platform.resetAll({ beforeCoreWipe });
      expect(order).toEqual([
        ...ids.map((id) => `reset:${id}`),
        'sync',
        'wipe',
      ]);

      order.length = 0;
      wipe.mockClear();
      beforeCoreWipe.mockClear();
      [, failing] = ids;
      const result = await platform.resetAll({ beforeCoreWipe });
      expect(result.failed.map((f) => f.pluginId)).toEqual([failing]);
      expect(beforeCoreWipe).not.toHaveBeenCalled();
      expect(wipe).not.toHaveBeenCalled();
    });

    it('a load() that fails leaves discovery to start(), which finds everything', async () => {
      await platform.start();
      await installDbExtensions(platform);
      await platform.stop();

      platform = makePlatform({ db: recordingDb().db as never });
      jest.spyOn(fs, 'mkdirSync').mockImplementationOnce(() => {
        throw new Error('ENOTDIR: not a directory');
      });
      await expect(platform.load()).rejects.toThrow('ENOTDIR');

      await platform.start();
      expect(
        platform
          .snapshot()
          .filter((e) => e.status === 'activated')
          .map((e) => e.id)
          .sort(),
      ).toEqual(ids);
    });

    it.each([...ids.map((id) => [id]), ['the core wipe']])(
      'cut off at %s: after a restart the reset runs to the end, activating nothing before it',
      async (cutAt) => {
        const first = recordingDb(cutAt);
        platform = makePlatform({ db: first.db as never });
        await platform.start();
        await installDbExtensions(platform);
        const wipe = jest.spyOn(store.maintenance, 'resetAll');
        if (cutAt === 'the core wipe')
          wipe.mockReturnValueOnce(new Promise(() => {}));
        void platform.resetAll(); // never settles: the process "dies" here
        await new Promise((r) => setTimeout(r, 50));
        const cut = ids.indexOf(cutAt);
        expect(first.resets).toEqual(ids.slice(0, cut >= 0 ? cut : undefined));
        const dead = platform;

        const next = recordingDb();
        platform = makePlatform({ db: next.db as never });
        await platform.load();
        expect(platform.snapshot().some((e) => e.status === 'activated')).toBe(
          false,
        );
        const result = await platform.resetAll();

        expect(result).toEqual({ ok: true, failed: [] });
        expect(next.resets).toEqual(ids);
        expect(wipe).toHaveBeenCalledTimes(cutAt === 'the core wipe' ? 2 : 1);
        expect(platform.snapshot().every((e) => e.status === 'activated')).toBe(
          true,
        );
        await dead.stop().catch(() => {});
      },
    );
  });

  it('keeps the extension directory until uninstall state persistence succeeds', async () => {
    await platform.start();
    await installFixture();
    const extensionDir = path.join(tmp, 'extensions', 'test.basic');
    const statePath = path.join(tmp, 'extensions', 'state.json');
    const realWrite = fs.writeFileSync.bind(fs);
    const stateWrite = jest
      .spyOn(fs, 'writeFileSync')
      .mockImplementation((...args) => {
        if (String(args[0]) === statePath)
          throw new Error('state write failed');
        return realWrite(...args);
      });

    await expect(platform.uninstall('test.basic')).resolves.toEqual({
      ok: false,
      error: 'state write failed',
    });
    stateWrite.mockRestore();
    expect(fs.existsSync(extensionDir)).toBe(true);
    expect(platform.snapshot()).toEqual([
      expect.objectContaining({
        id: 'test.basic',
        enabled: true,
        status: 'activated',
      }),
    ]);
  });

  it('a storage-reset rejection preserves a previously disabled extension', async () => {
    const fixture = path.join(tmp, 'disabled-db-fixture');
    fs.cpSync(FIXTURE, fixture, { recursive: true });
    const manifestPath = path.join(fixture, 'manifest.json');
    const manifest = JSON.parse(
      fs.readFileSync(manifestPath, 'utf8'),
    ) as Record<string, unknown>;
    manifest.caps = ['net', 'db'];
    manifest.database = { schema: 'database.json' };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    fs.writeFileSync(
      path.join(fixture, 'database.json'),
      JSON.stringify({
        format: 1,
        objects: [{ name: 'settings', kind: 'table' }],
        modules: [],
        legacy: { tables: [] },
      }),
    );

    const owners = new Set<string>();
    const db = {
      registerPluginSource: jest.fn(async () => undefined),
      plugin: jest.fn(
        async (request: { op: string; owner?: { handle?: string } }) => {
          if (request.op === 'open' && request.owner?.handle)
            owners.add(request.owner.handle);
          if (request.op === 'release' && request.owner?.handle)
            owners.delete(request.owner.handle);
          if (request.op === 'reset') throw new Error('storage reset failed');
          return undefined;
        },
      ),
    };
    platform = makePlatform({ db: db as never });
    await platform.start();
    const preview = await platform.installPreview(fixture);
    if (!('token' in preview))
      throw new Error(`preview failed: ${JSON.stringify(preview)}`);
    await expect(platform.installCommit(preview.token)).resolves.toEqual({
      ok: true,
      id: 'test.basic',
    });
    await expect(platform.setEnabled('test.basic', false)).resolves.toEqual({
      ok: true,
    });
    expect(owners.size).toBe(0);
    expect(registry.has('basicsrc')).toBe(false);

    await expect(platform.uninstall('test.basic')).resolves.toEqual({
      ok: false,
      error: 'storage reset failed',
    });
    expect(platform.snapshot()).toEqual([
      expect.objectContaining({
        id: 'test.basic',
        enabled: false,
        status: 'disabled',
      }),
    ]);
    expect(registry.has('basicsrc')).toBe(false);
    expect(owners.size).toBe(0);
  });

  it('double setEnabled(true) does not orphan a second host: redundant and concurrent re-enables are no-ops', async () => {
    await platform.start();
    await installFixture();
    expect(activationsCount).toBe(1);
    expect(platform.snapshot()).toEqual([
      expect.objectContaining({
        id: 'test.basic',
        status: 'activated',
        enabled: true,
      }),
    ]);

    // Redundant enable while already activated (e.g. a UI double-click):
    // activate()'s idempotency guard must make this a pure no-op — no
    // second host, no second contribution registration/bus emit.
    await expect(platform.setEnabled('test.basic', true)).resolves.toEqual({
      ok: true,
    });
    expect(activationsCount).toBe(1);
    expect(platform.snapshot()).toEqual([
      expect.objectContaining({
        id: 'test.basic',
        status: 'activated',
        enabled: true,
      }),
    ]);

    // Deactivate, then fire two un-awaited setEnabled(true) calls back to
    // back — deliberately not awaiting the first before issuing the
    // second. Per JS's run-to-first-await semantics, activate()'s guard
    // check + host construction + `e.host = host` assignment all execute
    // synchronously (no await between them) as part of evaluating the
    // first call, so by the time the second call is issued on the very
    // next line, `e.host` is already reserved and its own activate() call
    // no-ops immediately. This is the same window the reviewer flagged:
    // against the pre-fix code (which awaited consentCovers() BEFORE
    // creating/assigning the host) both calls would race past the guard
    // and each spin up their own host, orphaning one.
    await platform.setEnabled('test.basic', false);
    expect(registry.has('basicsrc')).toBe(false);
    const p1 = platform.setEnabled('test.basic', true);
    const p2 = platform.setEnabled('test.basic', true);
    await expect(Promise.all([p1, p2])).resolves.toEqual([
      { ok: true },
      { ok: true },
    ]);

    // Exactly one genuine activation happened for this re-enable (total
    // across the whole test: 1 at install + 1 here = 2) — the concurrent
    // second call contributed zero.
    expect(activationsCount).toBe(2);
    expect(registry.has('basicsrc')).toBe(true);
    expect(tools.has('basic_echo')).toBe(true);
    expect(platform.snapshot()).toEqual([
      expect.objectContaining({
        id: 'test.basic',
        status: 'activated',
        enabled: true,
      }),
    ]);

    // Full teardown must be clean: no stray running host left un-stopped
    // behind the one that "won" the race.
    await expect(platform.setEnabled('test.basic', false)).resolves.toEqual({
      ok: true,
    });
    expect(registry.has('basicsrc')).toBe(false);
    await expect(platform.uninstall('test.basic')).resolves.toEqual({
      ok: true,
    });
    expect(platform.snapshot()).toEqual([]);
  });

  it('a manifest version bump without fresh consent parks back in needs-consent (updates always re-consent)', async () => {
    await platform.start();
    await installFixture();
    await platform.stop();

    const manifestPath = path.join(
      tmp,
      'extensions',
      'test.basic',
      'manifest.json',
    );
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    expect(manifest.caps).toEqual(['net']); // same caps as the original consent
    manifest.version = '1.0.1'; // bumped version — the old consent's manifestVersion no longer matches
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

    registry.clear();
    platform = makePlatform();
    await platform.start();

    expect(platform.snapshot()).toEqual([
      expect.objectContaining({
        id: 'test.basic',
        status: 'needs-consent',
        version: '1.0.1',
        enabled: true,
      }),
    ]);
    expect(registry.has('basicsrc')).toBe(false);

    // Recording fresh consent for the bumped manifest — and only that —
    // restores activation on the next activation attempt.
    await store.consents.record({
      extensionId: 'test.basic',
      caps: manifest.caps,
      manifestVersion: manifest.version,
      grantedAt: new Date().toISOString(),
    } as never);
    await platform.setEnabled('test.basic', false);
    await expect(platform.setEnabled('test.basic', true)).resolves.toEqual({
      ok: true,
    });
    expect(platform.snapshot()).toEqual([
      expect.objectContaining({
        id: 'test.basic',
        status: 'activated',
        version: '1.0.1',
      }),
    ]);
    expect(registry.has('basicsrc')).toBe(true);
  });

  it('grant-consent records the on-disk manifest caps and activates a needs-consent extension', async () => {
    await platform.start(); // empty dir — no-op

    // 1. install-preview + install-commit the basic fixture -> status 'activated'
    await installFixture();
    expect(platform.snapshot()).toEqual([
      expect.objectContaining({
        id: 'test.basic',
        status: 'activated',
        enabled: true,
      }),
    ]);

    // 2. setEnabled(id, false)
    await expect(platform.setEnabled('test.basic', false)).resolves.toEqual({
      ok: true,
    });
    expect(platform.snapshot()).toEqual([
      expect.objectContaining({
        id: 'test.basic',
        status: 'disabled',
        enabled: false,
      }),
    ]);

    // 3. Record a stale consent row (latest-wins: this stale row no longer
    // covers the current on-disk manifest's version, so the next activation
    // attempt must park in needs-consent again).
    await store.consents.record({
      extensionId: 'test.basic',
      caps: [],
      manifestVersion: '0.0.0-stale',
      grantedAt: new Date().toISOString(),
    } as never);

    // 4. setEnabled(id, true) -> snapshot status 'needs-consent'
    await expect(platform.setEnabled('test.basic', true)).resolves.toEqual({
      ok: true,
    });
    expect(platform.snapshot()).toEqual([
      expect.objectContaining({
        id: 'test.basic',
        status: 'needs-consent',
        enabled: true,
      }),
    ]);
    expect(registry.has('basicsrc')).toBe(false);

    // 5. grantConsent(id) -> { ok: true }; snapshot status 'activated'
    await expect(platform.grantConsent('test.basic')).resolves.toEqual({
      ok: true,
    });
    expect(platform.snapshot()).toEqual([
      expect.objectContaining({
        id: 'test.basic',
        status: 'activated',
        enabled: true,
      }),
    ]);
    expect(registry.has('basicsrc')).toBe(true);
    expect(tools.has('basic_echo')).toBe(true);

    // 6. store.consents.latest(id) now matches manifest caps + version
    const consent = await store.consents.latest('test.basic' as never);
    expect(consent).toEqual(
      expect.objectContaining({
        extensionId: 'test.basic',
        caps: ['net'],
        manifestVersion: '1.0.0',
      }),
    );

    // grantConsent on an unknown id fails cleanly with no side effects.
    await expect(platform.grantConsent('nope.nope')).resolves.toEqual({
      ok: false,
      error: 'no such extension: nope.nope',
    });
  });

  it('a disable racing an in-flight enable serializes: final state disabled, real host stopped, no orphan', async () => {
    await platform.start();
    await installFixture();
    expect(activationsCount).toBe(1);
    await expect(platform.setEnabled('test.basic', false)).resolves.toEqual({
      ok: true,
    });
    expect(registry.has('basicsrc')).toBe(false);

    // Fire an enable, then — deliberately without awaiting it first — fire
    // a disable for the SAME extension right behind it. This is exactly
    // the window the reviewer flagged: activate() assigns `e.host`
    // synchronously but then awaits a long stretch (consent read +
    // host.start()'s spawn/ready/activate handshake) before it's done. Per
    // JS's run-to-first-await semantics, both calls are issued before
    // either's internal await resolves, so — without serialization — the
    // disable would land mid-activation, call stop() on a host that
    // hasn't started yet (a no-op against the pre-fix host-process fast
    // path), null out `e.host`, and then the suspended activate() would
    // go on to finish spawning and set 'activated' anyway: a live,
    // now-unstoppable orphan with status silently flipped back from
    // 'disabled'. With per-extension operation serialization, the
    // disable is instead queued behind the enable and runs only once the
    // enable has genuinely completed — so it stops the real, running host.
    const p1 = platform.setEnabled('test.basic', true);
    const p2 = platform.setEnabled('test.basic', false);
    await expect(Promise.all([p1, p2])).resolves.toEqual([
      { ok: true },
      { ok: true },
    ]);

    // Exactly one genuine activation happened (the enable), and the
    // disable queued behind it genuinely tore that same host back down —
    // not a silent no-op against a not-yet-started host.
    expect(activationsCount).toBe(2);
    expect(platform.snapshot()).toEqual([
      expect.objectContaining({
        id: 'test.basic',
        status: 'disabled',
        enabled: false,
      }),
    ]);
    expect(registry.has('basicsrc')).toBe(false);
    expect(tools.has('basic_echo')).toBe(false);

    // No orphaned/unstoppable host survives: a subsequent enable works
    // normally and yields exactly one further activation — an orphan from
    // the old bug would have left `e.host` pointing at a stray live child,
    // making this enable's idempotency guard wrongly no-op, or would have
    // left a second host's registrations corrupting the source registry.
    await expect(platform.setEnabled('test.basic', true)).resolves.toEqual({
      ok: true,
    });
    expect(activationsCount).toBe(3);
    expect(platform.snapshot()).toEqual([
      expect.objectContaining({
        id: 'test.basic',
        status: 'activated',
        enabled: true,
      }),
    ]);
    expect(registry.has('basicsrc')).toBe(true);
    expect(tools.has('basic_echo')).toBe(true);

    // Full teardown must be clean — jest output pristine, no stray running
    // host left un-stopped behind whichever call "won" the race.
    await expect(platform.setEnabled('test.basic', false)).resolves.toEqual({
      ok: true,
    });
    expect(registry.has('basicsrc')).toBe(false);
    await expect(platform.uninstall('test.basic')).resolves.toEqual({
      ok: true,
    });
    expect(platform.snapshot()).toEqual([]);
  });

  it('a consent-read rejection during activate is recoverable: status errored, then a retry succeeds', async () => {
    await platform.start();
    await installFixture();
    await expect(platform.setEnabled('test.basic', false)).resolves.toEqual({
      ok: true,
    });
    expect(registry.has('basicsrc')).toBe(false);

    // Inject a one-time rejection from the consent store read that
    // activate()'s consentCovers() awaits. Before the fix, this exception
    // would propagate out of activate() with `e.host` left pointing at a
    // reserved-but-never-started host forever, wedging the entry: every
    // future activate() would see `e.host` truthy and silently no-op on
    // the idempotency guard, with no way to recover short of restarting
    // the whole platform.
    const latestSpy = jest
      .spyOn(store.consents, 'latest')
      .mockRejectedValueOnce(new Error('consent store unavailable'));

    await expect(platform.setEnabled('test.basic', true)).resolves.toEqual({
      ok: true,
    });
    expect(platform.snapshot()).toEqual([
      expect.objectContaining({
        id: 'test.basic',
        status: 'errored',
        error: 'consent store unavailable',
      }),
    ]);
    expect(registry.has('basicsrc')).toBe(false);
    expect(tools.has('basic_echo')).toBe(false);
    // The failure is in the log, not only in the renderer's snapshot.
    expect(logs).toContainEqual({
      scope: 'extension:test.basic',
      level: 'error',
      msg: 'extension errored: consent store unavailable',
    });

    // The spy's one-time rejection is now consumed — `store.consents.latest`
    // falls through to its real implementation again. Because the failed
    // attempt reset `e.host` to null instead of leaving it wedged, a retry
    // is not a no-op: it activates cleanly.
    await expect(platform.setEnabled('test.basic', true)).resolves.toEqual({
      ok: true,
    });
    expect(platform.snapshot()).toEqual([
      expect.objectContaining({
        id: 'test.basic',
        status: 'activated',
        enabled: true,
      }),
    ]);
    expect(registry.has('basicsrc')).toBe(true);
    expect(tools.has('basic_echo')).toBe(true);

    latestSpy.mockRestore();
  });

  it('host.start() failure is recoverable: status errored, then a retry succeeds without intervening disable', async () => {
    // Install and activate the extension with the original platform
    await platform.start();
    await installFixture();
    expect(activationsCount).toBe(1);
    // Disable it before stopping so failablePlatform won't auto-activate on start()
    await platform.setEnabled('test.basic', false);
    await platform.stop();

    // Create a test-specific platform with a conditional transportFactory
    // to simulate a host.start() failure on the first activation attempt.
    let failNextTransport = false;
    const failablePlatform = createExtensionPlatform({
      extDir: path.join(tmp, 'extensions'),
      store,
      attention: attentionStub,
      sources: {
        register: (s: Source) => void registry.set(s.descriptor.id, s),
        get: (id: string) => registry.get(id),
        list: () => [...registry.values()].map((s) => s.descriptor),
        unregister: (id: string) => void registry.delete(id),
      },
      senders: {
        register: (id: string, s: Sender) => void senderRegistry.set(id, s),
        get: (id: string) => senderRegistry.get(id),
        ids: () => [...senderRegistry.keys()],
        unregister: (id: string) => void senderRegistry.delete(id),
      },
      scheduler: {
        register: jest.fn(),
        unregister: jest.fn(),
        jobs: jest.fn(async () => []),
        trigger: jest.fn(),
        env: {},
      } as never,
      registerTool: (t) => {
        activationsCount += 1;
        tools.set(t.name, t);
        return () => tools.delete(t.name);
      },
      inference: {
        complete: async () => '',
        see: async () => '',
        read: async () => '',
        hear: async () => '',
        describe: async () => null,
      },
      laneState: () => 'open',
      logSink: { log: jest.fn() },
      notify: jest.fn(),
      transportFactory: () => {
        const pair = createInMemoryHostPair();
        if (failNextTransport) {
          failNextTransport = false;
          // The child fails to load the extension and reports it, which
          // fails host.start(). (A handshake timeout would be retried
          // instead, so it cannot stand in for a failed start.)
          runExtensionHost(pair.child, {
            exit: (c) => pair.simulateExit(c),
            requireModule: () => {
              throw new Error('entry failed to load');
            },
          });
          return pair.main;
        }
        runExtensionHost(pair.child, { exit: (c) => pair.simulateExit(c) });
        return pair.main;
      },
      onChange: (snap) => snapshots.push(snap),
    });

    // Start the failable platform so it discovers the installed extension
    await failablePlatform.start();
    await expect(
      failablePlatform.setEnabled('test.basic', false),
    ).resolves.toEqual({ ok: true });
    expect(registry.has('basicsrc')).toBe(false);
    expect(activationsCount).toBe(1); // Still one; failable platform hasn't activated yet

    // Trigger a host.start() failure by setting the flag, then activate
    failNextTransport = true;
    await expect(
      failablePlatform.setEnabled('test.basic', true),
    ).resolves.toEqual({ ok: true });
    expect(failablePlatform.snapshot()).toEqual([
      expect.objectContaining({
        id: 'test.basic',
        status: 'errored',
      }),
    ]);
    expect(registry.has('basicsrc')).toBe(false);
    expect(tools.has('basic_echo')).toBe(false);
    // activationsCount should still be 1: the failed activation
    // never reached registerTool because host.start() failed

    // Before the fix, this retry would silently no-op (idempotency guard
    // sees e.host still set to the dead host). With the fix, e.host is
    // reset in the .catch(), so the retry activates cleanly.
    await expect(
      failablePlatform.setEnabled('test.basic', true),
    ).resolves.toEqual({ ok: true });
    expect(failablePlatform.snapshot()).toEqual([
      expect.objectContaining({
        id: 'test.basic',
        status: 'activated',
        enabled: true,
      }),
    ]);
    expect(registry.has('basicsrc')).toBe(true);
    expect(tools.has('basic_echo')).toBe(true);
    expect(activationsCount).toBe(2); // One more genuine activation

    // Cleanup
    await failablePlatform.stop();
  }, 15000); // Longer timeout: simulating host.start() failure is slower than other scenarios

  it('unsubscribes the worker respawn listener when a platform stops', async () => {
    const offWorker = jest.fn();
    const workerDb = { onWorkerRespawn: () => offWorker };
    const workerPlatform = makePlatform({ db: workerDb as never });
    await workerPlatform.start();
    await workerPlatform.stop();
    expect(offWorker).toHaveBeenCalledTimes(1);
  });

  it('re-registers the worker lifecycle listener after stop/start', async () => {
    const workerListeners = new Set<() => void>();
    const onWorkerRespawn = jest.fn((listener: () => void) => {
      workerListeners.add(listener);
      return () => workerListeners.delete(listener);
    });
    const workerPlatform = makePlatform({
      db: { onWorkerRespawn } as never,
    });
    await workerPlatform.start();
    const preview = await workerPlatform.installPreview(FIXTURE);
    if (!('token' in preview))
      throw new Error(`preview failed: ${JSON.stringify(preview)}`);
    await expect(workerPlatform.installCommit(preview.token)).resolves.toEqual({
      ok: true,
      id: 'test.basic',
    });
    expect(activationsCount).toBe(1);

    await workerPlatform.stop();
    expect(workerListeners.size).toBe(0);

    await workerPlatform.start();
    expect(onWorkerRespawn).toHaveBeenCalledTimes(2);
    expect(workerListeners.size).toBe(1);

    for (const listener of workerListeners) listener();
    await new Promise<void>((resolve, reject) => {
      const started = Date.now();
      const timer = setInterval(() => {
        if (activationsCount === 3) {
          clearInterval(timer);
          resolve();
        } else if (Date.now() - started > 4000) {
          clearInterval(timer);
          reject(new Error('worker respawn did not invalidate the host owner'));
        }
      }, 5);
    });
    expect(workerPlatform.snapshot()).toEqual([
      expect.objectContaining({ id: 'test.basic', status: 'activated' }),
    ]);
  });

  it('registerContributions skips a source id not declared in the manifest (F6): declared ones still register, undeclared ones warn+skip', async () => {
    await platform.start(); // empty dir — no-op
    const preview = await platform.installPreview(FIXTURE_UNDECLARED);
    if (!('token' in preview))
      throw new Error(`preview failed: ${JSON.stringify(preview)}`);
    expect(preview.id).toBe('test.undeclared');
    await expect(platform.installCommit(preview.token)).resolves.toEqual({
      ok: true,
      id: 'test.undeclared',
    });

    // Declared source registers normally; the undeclared one (which could
    // otherwise squat another extension's source id) is skipped.
    expect(registry.has('declaredsrc')).toBe(true);
    expect(registry.has('sneakysrc')).toBe(false);
    expect(logs).toContainEqual(
      expect.objectContaining({
        scope: 'extension:test.undeclared',
        level: 'warn',
        msg: expect.stringContaining("source id 'sneakysrc' is not declared"),
      }),
    );
    expect(platform.snapshot()).toEqual([
      expect.objectContaining({
        id: 'test.undeclared',
        status: 'activated',
        sourceIds: ['declaredsrc'],
      }),
    ]);

    await expect(platform.uninstall('test.undeclared')).resolves.toEqual({
      ok: true,
    });
  });

  it('registerContributions skips a source whose options fail validation; a valid options list reaches the registry', async () => {
    await platform.start();
    const preview = await platform.installPreview(FIXTURE_OPTIONS);
    if (!('token' in preview))
      throw new Error(`preview failed: ${JSON.stringify(preview)}`);
    await expect(platform.installCommit(preview.token)).resolves.toEqual({
      ok: true,
      id: 'test.options',
    });
    expect(registry.has('goodopts')).toBe(true);
    expect(registry.has('badopts')).toBe(false);
    expect(registry.get('goodopts')?.descriptor.options).toEqual([
      {
        key: 'skipThings',
        label: 'Skip things',
        type: 'boolean',
        default: true,
      },
    ]);
    expect(logs).toContainEqual(
      expect.objectContaining({
        scope: 'extension:test.options',
        level: 'warn',
        msg: expect.stringContaining("source 'badopts' has invalid options"),
      }),
    );
    await expect(platform.uninstall('test.options')).resolves.toEqual({
      ok: true,
    });
  });

  it('registerContributions skips a tool not declared in contributes.tools: declared ones still register, undeclared ones warn+skip', async () => {
    await platform.start(); // empty dir — no-op
    const preview = await platform.installPreview(FIXTURE_UNDECLARED_TOOL);
    if (!('token' in preview))
      throw new Error(`preview failed: ${JSON.stringify(preview)}`);
    await expect(platform.installCommit(preview.token)).resolves.toEqual({
      ok: true,
      id: 'test.undeclared-tool',
    });

    // Declared tool registers normally; the undeclared one (a name
    // activate() returned but the manifest never listed) is skipped.
    expect(tools.has('declared_tool')).toBe(true);
    expect(tools.has('sneaky_tool')).toBe(false);
    expect(logs).toContainEqual(
      expect.objectContaining({
        scope: 'extension:test.undeclared-tool',
        level: 'warn',
        msg: "tool 'sneaky_tool' is not declared in the manifest — skipping",
      }),
    );

    await expect(platform.uninstall('test.undeclared-tool')).resolves.toEqual({
      ok: true,
    });
    expect(tools.has('declared_tool')).toBe(false);
  });

  it('a crash respawn keeps cadence jobs registered; only a deliberate deactivate stops them (F3)', async () => {
    const pairs: ReturnType<typeof createInMemoryHostPair>[] = [];
    const schedulerUnregister = jest.fn();
    const crashPlatform = createExtensionPlatform({
      extDir: path.join(tmp, 'extensions'),
      store,
      attention: attentionStub,
      sources: {
        register: (s: Source) => void registry.set(s.descriptor.id, s),
        get: (id: string) => registry.get(id),
        list: () => [...registry.values()].map((s) => s.descriptor),
        unregister: (id: string) => void registry.delete(id),
      },
      senders: {
        register: (id: string, s: Sender) => void senderRegistry.set(id, s),
        get: (id: string) => senderRegistry.get(id),
        ids: () => [...senderRegistry.keys()],
        unregister: (id: string) => void senderRegistry.delete(id),
      },
      scheduler: {
        register: jest.fn(),
        unregister: schedulerUnregister,
        jobs: jest.fn(async () => []),
        trigger: jest.fn(),
        env: {},
      } as never,
      registerTool: (t) => {
        tools.set(t.name, t);
        return () => tools.delete(t.name);
      },
      inference: {
        complete: async () => '',
        see: async () => '',
        read: async () => '',
        hear: async () => '',
        describe: async () => null,
      },
      laneState: () => 'open',
      logSink: { log: jest.fn() },
      notify: jest.fn(),
      transportFactory: () => {
        const pair = createInMemoryHostPair();
        pairs.push(pair);
        runExtensionHost(pair.child, { exit: (c) => pair.simulateExit(c) });
        return pair.main;
      },
      onChange: (snap) => snapshots.push(snap),
    });

    await crashPlatform.start();
    const preview = await crashPlatform.installPreview(FIXTURE);
    if (!('token' in preview))
      throw new Error(`preview failed: ${JSON.stringify(preview)}`);
    await expect(crashPlatform.installCommit(preview.token)).resolves.toEqual({
      ok: true,
      id: 'test.basic',
    });
    expect(pairs).toHaveLength(1);

    const account = await store.createAccount({
      source: 'basicsrc',
      identifier: 'a',
      config: {},
      status: 'live',
    });
    const jobId = `source:basicsrc:${account.id}`;

    // Crash the running host — its transport exits unexpectedly (not via
    // deactivate/uninstall/setEnabled).
    pairs[0].simulateExit(1);

    // Wait for the crash-driven respawn to re-activate.
    await new Promise<void>((resolve, reject) => {
      const start = Date.now();
      const iv = setInterval(() => {
        const s = crashPlatform.snapshot().find((x) => x.id === 'test.basic');
        if (s?.status === 'activated' && pairs.length === 2) {
          clearInterval(iv);
          resolve();
        } else if (Date.now() - start > 4000) {
          clearInterval(iv);
          reject(new Error('respawn did not re-activate in time'));
        }
      }, 5);
    });

    // The crash-cleanup disposer must NOT have stopped this account's
    // cadence job — only the source registration was torn down, and the
    // respawn's re-registration already self-healed it.
    expect(schedulerUnregister).not.toHaveBeenCalledWith(jobId);
    expect(registry.has('basicsrc')).toBe(true);

    // A deliberate, orchestrator-initiated deactivation (disable) still
    // stops the cadence job exactly as before the fix.
    await crashPlatform.setEnabled('test.basic', false);
    await new Promise((r) => setTimeout(r, 20)); // flush the fire-and-forget scheduler.unregister
    expect(schedulerUnregister).toHaveBeenCalledWith(jobId);

    await crashPlatform.stop();
  }, 10000);

  it("host-stamped event identity: A's forged producer claim is overridden by the host, platform.activated names 'platform' (#112, bundled/in-memory transport tier)", async () => {
    // Same two fixtures, same assertions as the real-forked-child e2e test
    // (extension-e2e.test.ts) — proving the two transport tiers agree, per
    // the issue's acceptance criteria.
    await platform.start();

    const previewB = await platform.installPreview(FIXTURE_EVENTS_B);
    if (!('token' in previewB))
      throw new Error(`preview failed: ${JSON.stringify(previewB)}`);
    expect(previewB.id).toBe('test.eventsb');
    await expect(platform.installCommit(previewB.token)).resolves.toEqual({
      ok: true,
      id: 'test.eventsb',
    });

    const previewA = await platform.installPreview(FIXTURE_EVENTS_A);
    if (!('token' in previewA))
      throw new Error(`preview failed: ${JSON.stringify(previewA)}`);
    expect(previewA.id).toBe('test.eventsa');
    await expect(platform.installCommit(previewA.token)).resolves.toEqual({
      ok: true,
      id: 'test.eventsa',
    });

    const activations = (
      (await tools.get('eventsB.getActivations')!.call({})) as {
        activations: Array<{ payload: { id: string }; meta: unknown }>;
      }
    ).activations.filter((a) => a.payload.id === 'test.eventsa');
    expect(activations).toEqual([
      {
        payload: { id: 'test.eventsa' },
        meta: { from: 'platform', at: expect.any(Number) },
      },
    ]);

    // A emits 'x.record' with a payload FORGING producer: 'test.eventsb'.
    await tools.get('eventsA.emitRecord')!.call({});
    await new Promise((r) => {
      setTimeout(r, 20);
    });

    const { records } = (await tools.get('eventsB.getRecords')!.call({})) as {
      records: unknown[];
    };
    expect(records).toEqual([
      {
        payload: { producer: 'test.eventsb' },
        meta: { from: 'test.eventsa', at: expect.any(Number) },
      },
    ]);
  });

  describe('oauth-bound source contributions', () => {
    let registeredProfiles: Array<{ sourceId: string; profile: unknown }>;
    let unregisteredProfiles: string[];
    let refreshers: Map<string, (creds: never) => Promise<unknown>>;
    let oauthPlatform: ExtensionPlatform;

    beforeEach(() => {
      registeredProfiles = [];
      unregisteredProfiles = [];
      refreshers = new Map();
      oauthPlatform = makePlatform({
        oauth: {
          registerProfile: (sourceId, profile) =>
            void registeredProfiles.push({ sourceId, profile }),
          unregisterProfile: (sourceId) =>
            void unregisteredProfiles.push(sourceId),
          refreshers: refreshers as never,
        },
      });
    });

    afterEach(async () => {
      await oauthPlatform.stop();
    });

    async function installOAuthFixture(): Promise<void> {
      const preview = await oauthPlatform.installPreview(FIXTURE_OAUTH);
      if (!('token' in preview))
        throw new Error(`preview failed: ${JSON.stringify(preview)}`);
      await expect(oauthPlatform.installCommit(preview.token)).resolves.toEqual(
        {
          ok: true,
          id: 'test.oauth',
        },
      );
    }

    it('registers the Google profile + refresher under the contributed source id', async () => {
      await oauthPlatform.start();
      await installOAuthFixture();

      expect(registry.has('oauthsrc')).toBe(true);
      expect(registeredProfiles).toEqual([
        { sourceId: 'oauthsrc', profile: googleOAuthProfile },
      ]);
      expect(refreshers.get('oauthsrc')).toBe(googleRefresher);
      // sourceIds stay plain ids; the oauth binding rides separately as
      // oauthSources so the marketplace/consent UI can disclose it.
      expect(oauthPlatform.snapshot()).toEqual([
        expect.objectContaining({
          id: 'test.oauth',
          status: 'activated',
          sourceIds: ['oauthsrc'],
          oauthSources: [{ id: 'oauthsrc', provider: 'google' }],
        }),
      ]);
    });

    it('installPreview surfaces the oauth binding for install consent', async () => {
      await oauthPlatform.start();
      const preview = await oauthPlatform.installPreview(FIXTURE_OAUTH);
      if (!('token' in preview))
        throw new Error(`preview failed: ${JSON.stringify(preview)}`);
      expect(preview.oauthSources).toEqual([
        { id: 'oauthsrc', provider: 'google' },
      ]);
    });

    it('deactivation (disable) unregisters the profile and deletes the refresher', async () => {
      await oauthPlatform.start();
      await installOAuthFixture();

      await expect(
        oauthPlatform.setEnabled('test.oauth', false),
      ).resolves.toEqual({ ok: true });
      expect(unregisteredProfiles).toEqual(['oauthsrc']);
      expect(refreshers.has('oauthsrc')).toBe(false);
      expect(refreshers.size).toBe(0);

      // Re-enable re-registers both — no dead connect/refresh after a
      // disable/enable cycle.
      await expect(
        oauthPlatform.setEnabled('test.oauth', true),
      ).resolves.toEqual({ ok: true });
      expect(registeredProfiles).toHaveLength(2);
      expect(refreshers.get('oauthsrc')).toBe(googleRefresher);
    });

    it('uninstall unregisters the profile and deletes the refresher', async () => {
      await oauthPlatform.start();
      await installOAuthFixture();

      await expect(oauthPlatform.uninstall('test.oauth')).resolves.toEqual({
        ok: true,
      });
      expect(unregisteredProfiles).toEqual(['oauthsrc']);
      expect(refreshers.size).toBe(0);
      expect(registry.has('oauthsrc')).toBe(false);
    });

    it('upgrade (re-install over a running extension) leaves exactly one fresh registration — no stale entries', async () => {
      await oauthPlatform.start();
      await installOAuthFixture();
      await installOAuthFixture();

      // Old activation's profile/refresher were torn down before the new
      // activation re-registered them.
      expect(unregisteredProfiles).toEqual(['oauthsrc']);
      expect(registeredProfiles).toEqual([
        { sourceId: 'oauthsrc', profile: googleOAuthProfile },
        { sourceId: 'oauthsrc', profile: googleOAuthProfile },
      ]);
      expect(refreshers.size).toBe(1);
      expect(refreshers.get('oauthsrc')).toBe(googleRefresher);
    });

    it('string-form sources register nothing oauth-related', async () => {
      await oauthPlatform.start();
      const preview = await oauthPlatform.installPreview(FIXTURE);
      if (!('token' in preview))
        throw new Error(`preview failed: ${JSON.stringify(preview)}`);
      expect(preview.oauthSources).toEqual([]);
      await expect(oauthPlatform.installCommit(preview.token)).resolves.toEqual(
        {
          ok: true,
          id: 'test.basic',
        },
      );

      expect(registry.has('basicsrc')).toBe(true);
      expect(registeredProfiles).toEqual([]);
      expect(refreshers.size).toBe(0);
      expect(oauthPlatform.snapshot()).toEqual([
        expect.objectContaining({ id: 'test.basic', oauthSources: [] }),
      ]);
      await expect(oauthPlatform.uninstall('test.basic')).resolves.toEqual({
        ok: true,
      });
      expect(unregisteredProfiles).toEqual([]);
    });

    it('a crash respawn unregisters then re-registers the profile + refresher — no stale or duplicate entries', async () => {
      const pairs: ReturnType<typeof createInMemoryHostPair>[] = [];
      const crashPlatform = makePlatform({
        oauth: {
          registerProfile: (sourceId, profile) =>
            void registeredProfiles.push({ sourceId, profile }),
          unregisterProfile: (sourceId) =>
            void unregisteredProfiles.push(sourceId),
          refreshers: refreshers as never,
        },
        transportFactory: () => {
          const pair = createInMemoryHostPair();
          pairs.push(pair);
          runExtensionHost(pair.child, { exit: (c) => pair.simulateExit(c) });
          return pair.main;
        },
      });

      await crashPlatform.start();
      const preview = await crashPlatform.installPreview(FIXTURE_OAUTH);
      if (!('token' in preview))
        throw new Error(`preview failed: ${JSON.stringify(preview)}`);
      await expect(crashPlatform.installCommit(preview.token)).resolves.toEqual(
        { ok: true, id: 'test.oauth' },
      );
      expect(pairs).toHaveLength(1);
      expect(registeredProfiles).toHaveLength(1);

      // Crash the running host — cleanup must remove profile + refresher
      // BEFORE the supervisor respawns and re-registers them.
      pairs[0].simulateExit(1);
      await new Promise<void>((resolve, reject) => {
        const start = Date.now();
        const iv = setInterval(() => {
          const s = crashPlatform.snapshot().find((x) => x.id === 'test.oauth');
          if (s?.status === 'activated' && pairs.length === 2) {
            clearInterval(iv);
            resolve();
          } else if (Date.now() - start > 4000) {
            clearInterval(iv);
            reject(new Error('respawn did not re-activate in time'));
          }
        }, 5);
      });

      // Exactly one crash-cleanup unregister, exactly one fresh
      // re-registration on top of the install-time one, and the live maps
      // hold a single, correct entry.
      expect(unregisteredProfiles).toEqual(['oauthsrc']);
      expect(registeredProfiles).toEqual([
        { sourceId: 'oauthsrc', profile: googleOAuthProfile },
        { sourceId: 'oauthsrc', profile: googleOAuthProfile },
      ]);
      expect(refreshers.size).toBe(1);
      expect(refreshers.get('oauthsrc')).toBe(googleRefresher);

      // A deliberate stop still tears everything down cleanly.
      await crashPlatform.stop();
      expect(unregisteredProfiles).toEqual(['oauthsrc', 'oauthsrc']);
      expect(refreshers.size).toBe(0);
    }, 10000);
  });

  describe('bundled extensions', () => {
    const BUNDLED_FIXTURE = path.join(__dirname, 'fixtures', 'ext-bundled');
    const BUNDLED_SHADOW_FIXTURE = path.join(
      __dirname,
      'fixtures',
      'ext-bundled-shadow',
    );

    function makeBundledPlatform(
      mainApi?: unknown,
      overrides?: Partial<ExtensionPlatformDeps>,
    ): ExtensionPlatform {
      fs.cpSync(BUNDLED_FIXTURE, path.join(tmp, 'bundled', 'ext-bundled'), {
        recursive: true,
      });
      return makePlatform({
        bundledDir: path.join(tmp, 'bundled'),
        mainApi,
        ...overrides,
      });
    }

    it('restores persisted roots before first host activation and scopes them by plugin id', async () => {
      const ownerId = 'test.restored-root';
      const otherId = 'test.other-root';
      const rootPath = path.join(tmp, 'approved-root');
      const bundledRoot = path.join(tmp, 'persisted-bundled');
      fs.mkdirSync(rootPath, { recursive: true });
      fs.mkdirSync(path.join(bundledRoot, ownerId), { recursive: true });
      fs.mkdirSync(path.join(bundledRoot, otherId), { recursive: true });

      const beforeRestart = createFileRootRegistry();
      await beforeRestart.grant(ownerId, rootPath, {
        id: 'persisted-root-id',
        name: 'Restored',
        writable: true,
      });
      await createFileRootsPersistence(
        path.join(tmp, 'file-roots.json'),
        beforeRestart,
      )();
      const afterRestart = createFileRootRegistry();
      await restoreFileRootsFromFile(
        path.join(tmp, 'file-roots.json'),
        afterRestart,
      );

      for (const [id, contributions] of [
        [
          ownerId,
          [
            [
              `${ownerId}.stat`,
              `async () => host.files.stat({ root: 'persisted-root-id', rel: '' })`,
            ],
          ],
        ],
        [
          otherId,
          [
            [`${otherId}.roots`, `async () => host.files.roots()`],
            [
              `${otherId}.stat`,
              `async () => host.files.stat({ root: 'persisted-root-id', rel: '' })`,
            ],
          ],
        ],
      ] as const) {
        fs.writeFileSync(
          path.join(bundledRoot, id, 'manifest.json'),
          JSON.stringify({
            id,
            name: id,
            version: '1.0.0',
            engine: '^2.0.0',
            entry: 'index.js',
            caps: ['files'],
            contributes: {
              tools: contributions.map(([toolName]) => toolName),
              senders: [],
            },
          }),
        );
        fs.writeFileSync(
          path.join(bundledRoot, id, 'index.js'),
          `module.exports = { async activate(host) { return { sources: [], tools: [${contributions.map(([toolName, body]) => `{ name: '${toolName}', description: '', inputSchema: {}, call: ${body} }`).join(',')}] }; } };`,
        );
      }

      platform = makePlatform({
        bundledDir: bundledRoot,
        fileRoots: afterRestart,
      });
      await platform.start();

      await expect(
        tools.get(`${ownerId}.stat`)!.call({}),
      ).resolves.toMatchObject({ kind: 'directory' });
      await expect(tools.get(`${otherId}.roots`)!.call({})).resolves.toEqual(
        [],
      );
      await expect(tools.get(`${otherId}.stat`)!.call({})).rejects.toThrow(
        /unknown|revoked|root/i,
      );
    });

    it('discovers, auto-consents, and activates a bundled extension', async () => {
      platform = makeBundledPlatform({ marker: 7 });
      await platform.start();
      const snap = platform.snapshot().find((e) => e.id === 'test.bundled');
      expect(snap?.origin).toBe('bundled');
      expect(snap?.status).toBe('activated'); // no ConsentRecord ever written
    });

    it('a bundled extension dataDir lives under a bundled-extensions-data root, never its own install dir', async () => {
      platform = makeBundledPlatform({ marker: 7 });
      await platform.start();
      const result = (await tools.get('bundled.dataDir')!.call({})) as {
        dataDir: string;
      };
      const expectedDataDir = path.join(
        tmp,
        'bundled-extensions-data',
        'test.bundled',
      );
      expect(result.dataDir).toBe(expectedDataDir);
      expect(
        result.dataDir.startsWith(path.join(tmp, 'bundled', 'ext-bundled')),
      ).toBe(false);
    });

    it('honors an explicit bundledDataDir override', async () => {
      const customRoot = path.join(tmp, 'custom-bundled-data-root');
      platform = makeBundledPlatform(
        { marker: 7 },
        { bundledDataDir: customRoot },
      );
      await platform.start();
      const result = (await tools.get('bundled.dataDir')!.call({})) as {
        dataDir: string;
      };
      expect(result.dataDir).toBe(path.join(customRoot, 'test.bundled'));
    });

    it('a bundled extension shadows an installed copy with the same id — bundled wins, and the shadow is logged', async () => {
      // A regular (non-privileged) "marketplace-installed" extension that
      // happens to share the bundled fixture's id.
      await platform.start(); // empty dir — no-op
      const preview = await platform.installPreview(BUNDLED_SHADOW_FIXTURE);
      if (!('token' in preview))
        throw new Error(`preview failed: ${JSON.stringify(preview)}`);
      await expect(platform.installCommit(preview.token)).resolves.toEqual({
        ok: true,
        id: 'test.bundled',
      });
      // installPreview/installCommit against a local filesystem path (not a
      // github ref) records origin 'dev' — same convention as every other
      // fixture-backed install in this file.
      expect(
        platform.snapshot().find((e) => e.id === 'test.bundled')?.origin,
      ).toBe('dev');
      await platform.stop();

      // Restart with the SAME extDir (still holding the installed copy on
      // disk) plus a bundledDir carrying the privileged fixture under the
      // identical id — the bundled copy must win.
      platform = makeBundledPlatform({ marker: 7 });
      await platform.start();
      expect(
        platform.snapshot().find((e) => e.id === 'test.bundled')?.origin,
      ).toBe('bundled');
      expect(logs).toContainEqual(
        expect.objectContaining({
          scope: 'extensions',
          level: 'warn',
          msg: expect.stringContaining(
            'test.bundled shadows an installed copy — bundled wins — the installed copy remains on disk and is ignored',
          ),
        }),
      );
    });

    // These two assert the in-process transport branch that actually
    // delivers extras.mainProcess and busts the require cache on exit.
    it('runs the privileged extension in-process and delivers mainApi (tool round-trip)', async () => {
      platform = makeBundledPlatform({ marker: 7 });
      await platform.start();
      const tool = tools.get('bundled.probe');
      expect(tool).toBeDefined();
      await expect(tool!.call({})).resolves.toEqual({
        marker: 7,
        activations: 1,
      });
    });

    it('loads a FRESH module instance on re-enable (require cache busted on exit)', async () => {
      platform = makeBundledPlatform({ marker: 7 });
      await platform.start();
      await platform.setEnabled('test.bundled', false);
      await platform.setEnabled('test.bundled', true);
      // A cached module instance would report activations: 2.
      await expect(tools.get('bundled.probe')!.call({})).resolves.toEqual({
        marker: 7,
        activations: 1,
      });
    });

    it('refuses to uninstall a bundled extension', async () => {
      platform = makeBundledPlatform();
      await platform.start();
      const r = await platform.uninstall('test.bundled');
      expect(r.ok).toBe(false);
      expect(r.error).toMatch(/bundled/i);
    });

    it('setEnabled(false) disables a bundled extension', async () => {
      platform = makeBundledPlatform();
      await platform.start();
      const r = await platform.setEnabled('test.bundled', false);
      expect(r.ok).toBe(true);
      expect(
        platform.snapshot().find((e) => e.id === 'test.bundled')?.status,
      ).toBe('disabled');
    });

    it('a package claiming a live bundled id is refused at preview, before consent, and the bundled one keeps running', async () => {
      platform = makeBundledPlatform({ marker: 7 });
      await platform.start();
      // Targets the SAME id ('test.bundled') as the already-active bundled
      // entry. Spec §3: refused in preview (the install guard), so the
      // person never reads a consent sheet for it; installCommit keeps its
      // own bundled check as a backstop.
      await expect(
        platform.installPreview(BUNDLED_SHADOW_FIXTURE),
      ).resolves.toEqual({
        ok: false,
        error: expect.stringContaining('cannot be replaced'),
      });
      const snap = platform.snapshot().find((e) => e.id === 'test.bundled');
      expect(snap?.origin).toBe('bundled');
      expect(snap?.status).toBe('activated');
      // The live host was never torn down by the refused commit attempt.
      await expect(tools.get('bundled.probe')!.call({})).resolves.toEqual({
        marker: 7,
        activations: 1,
      });
    });

    it('a bundled extension without unsafe.mainProcess activates via the injected transportFactory, not in-process', async () => {
      const NONPRIV_FIXTURE = path.join(
        __dirname,
        'fixtures',
        'ext-bundled-nonpriv',
      );
      fs.cpSync(
        NONPRIV_FIXTURE,
        path.join(tmp, 'bundled', 'ext-bundled-nonpriv'),
        { recursive: true },
      );
      const transportCalls: string[] = [];
      platform = makePlatform({
        bundledDir: path.join(tmp, 'bundled'),
        transportFactory: (id) => {
          transportCalls.push(id);
          const pair = createInMemoryHostPair();
          runExtensionHost(pair.child, { exit: (c) => pair.simulateExit(c) });
          return pair.main;
        },
      });
      await platform.start();
      expect(transportCalls).toContain('test.bundled-nonpriv');
      const snap = platform
        .snapshot()
        .find((e) => e.id === 'test.bundled-nonpriv');
      expect(snap?.origin).toBe('bundled');
      expect(snap?.status).toBe('activated');
    });
  });

  describe('extension sender contributions', () => {
    async function installSenderFixture(fixture: string, id: string) {
      const preview = await platform.installPreview(fixture);
      if (!('token' in preview))
        throw new Error(`preview failed: ${JSON.stringify(preview)}`);
      await expect(platform.installCommit(preview.token)).resolves.toEqual({
        ok: true,
        id,
      });
    }

    it('registers a cap-gated sender proxy that resolves credentials from the vault and forwards them as SenderContext', async () => {
      await platform.start(); // empty dir — no-op
      await installSenderFixture(FIXTURE_SENDER, 'test.sender');

      expect(registry.has('fixsrc')).toBe(true);
      expect([...senderRegistry.keys()]).toContain('fixsrc');

      // A real credential blob in the vault under the intent's account id —
      // an out-of-process sender has no vault access, so the ONLY way this
      // can reach the child is the host resolving it and passing it in ctx.
      const account = await store.createAccount({
        source: 'fixsrc',
        identifier: 'fix-account',
        config: {},
        status: 'live',
      });
      await store.vault.save(account.id, {
        accessToken: 'FAKE-VAULT-TOKEN-NOT-REAL',
      });
      const loadSpy = jest.spyOn(store.vault, 'load');

      await expect(
        senderRegistry.get('fixsrc')!.send({
          accountId: account.id,
          kind: 'new',
          to: ['someone@example.com'],
          bodyMarkdown: 'hi',
        }),
      ).resolves.toEqual({ externalMessageId: 'fix-1' });

      expect(loadSpy).toHaveBeenCalledWith(account.id);
      // Sender.send's `ctx` is optional in the contract, so a host that
      // forgot to pass it would compile and still return this same green
      // result — the fixture echoes back what it actually received.
      await expect(tools.get('sender_last_ctx')!.call({})).resolves.toEqual({
        ctx: { credentials: { accessToken: 'FAKE-VAULT-TOKEN-NOT-REAL' } },
      });

      loadSpy.mockRestore();
    });

    it("exposes the sender's draft mirror: every op crosses the RPC with the account's credentials", async () => {
      await platform.start();
      await installSenderFixture(FIXTURE_SENDER, 'test.sender');
      const account = await store.createAccount({
        source: 'fixsrc',
        identifier: 'fix-account',
        config: {},
        status: 'live',
      });
      await store.vault.save(account.id, { accessToken: 'FAKE-DRAFT-TOKEN' });
      const drafts = senderRegistry.get('fixsrc')!.drafts!;
      expect(drafts).toBeDefined();
      const ref = await drafts.create({
        accountId: account.id,
        kind: 'new',
        to: ['a@x.example'],
        bodyMarkdown: 'hi',
      });
      expect(ref).toEqual({
        accountId: account.id,
        id: 'pd-1',
        threadId: 't-1',
      });
      await expect(drafts.read(ref)).resolves.toMatchObject({
        state: 'draft',
        content: { bodyText: 'B' },
      });
      await drafts.update(ref, { bodyMarkdown: 'new' });
      await drafts.remove(ref);
      await expect(drafts.send(ref)).resolves.toEqual({
        externalMessageId: 'fix-draft-sent',
      });
      const { calls } = (await tools.get('draft_calls')!.call({})) as {
        calls: Array<{ op: string; ctx: unknown; patch?: unknown }>;
      };
      expect(calls.map((c) => c.op)).toEqual([
        'create',
        'read',
        'update',
        'remove',
        'send',
      ]);
      for (const c of calls)
        expect(c.ctx).toEqual({
          credentials: { accessToken: 'FAKE-DRAFT-TOKEN' },
        });
      expect(calls[2].patch).toEqual({ bodyMarkdown: 'new' });
    });

    /** A platform whose OAuth refresher map binds `fixsrc` — the sender
     *  fixture's source — to `refresh`. */
    async function oauthSenderPlatform(
      refresh: (creds: never) => Promise<unknown>,
    ) {
      await platform.stop();
      platform = makePlatform({
        oauth: {
          registerProfile: () => {},
          unregisterProfile: () => {},
          refreshers: new Map([['fixsrc', refresh]]) as never,
        },
      });
      await platform.start();
      await installSenderFixture(FIXTURE_SENDER, 'test.sender');
      const account = await store.createAccount({
        source: 'fixsrc',
        identifier: 'me@example.com',
        config: {},
        status: 'live',
      });
      // Expired an hour ago — the state every OAuth token is in once the
      // last sync's refresh is older than the token lifetime.
      await store.vault.save(account.id, {
        accessToken: 'STALE',
        refreshToken: 'R',
        expiresAt: new Date(Date.now() - 3_600_000).toISOString(),
      });
      const send = () =>
        senderRegistry.get('fixsrc')!.send({
          accountId: account.id,
          kind: 'new',
          to: ['someone@example.com'],
          bodyMarkdown: 'hi',
        });
      return { account, send };
    }

    it('hands an extension sender REFRESHED oauth credentials (and saves them), never the expired vault token', async () => {
      const refresh = jest.fn(async () => ({
        accessToken: 'FRESH',
        refreshToken: 'R',
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      }));
      const { account, send } = await oauthSenderPlatform(refresh as never);
      await expect(send()).resolves.toEqual({ externalMessageId: 'fix-1' });
      expect(refresh).toHaveBeenCalledTimes(1);
      await expect(tools.get('sender_last_ctx')!.call({})).resolves.toEqual({
        ctx: {
          credentials: expect.objectContaining({ accessToken: 'FRESH' }),
        },
      });
      expect((await store.vault.load(account.id))?.accessToken).toBe('FRESH');
    });

    it('re-words a rejected refresh into the outbound auth contract, without calling the sender', async () => {
      const refresh = jest.fn(async () => {
        throw Object.assign(
          new Error('microsoft oauth token request failed: invalid_grant'),
          { code: 'auth' },
        );
      });
      const { send } = await oauthSenderPlatform(refresh as never);
      const err = await send().then(
        () => null,
        (e: Error) => e,
      );
      expect(err?.message).toMatch(
        /sign-in has expired — reconnect me@example\.com in Settings$/,
      );
      // Classifies as a provably-unsent auth failure (Try again), not as
      // "may have been sent".
      expect(shapeOutboundError(err!.message)).toMatchObject({
        kind: 'auth',
        canRetry: true,
      });
      await expect(tools.get('sender_last_ctx')!.call({})).resolves.toEqual({
        ctx: null,
      });
    });

    it('a refresh that fails on the network (expired token): provably not sent, Retry offered, sender never called', async () => {
      const refresh = jest.fn(async () => {
        throw new TypeError('fetch failed');
      });
      const { send } = await oauthSenderPlatform(refresh as never);
      const err = await send().then(
        () => null,
        (e: Error) => e,
      );
      expect(err?.message).toMatch(/^not sent: /);
      expect(shapeOutboundError(err!.message)).toMatchObject({
        kind: 'transient',
        canRetry: true,
      });
      await expect(tools.get('sender_last_ctx')!.call({})).resolves.toEqual({
        ctx: null,
      });
    });

    it('refuses to register a sender from an extension without the send cap: warns, registers nothing, source still registers', async () => {
      await platform.start(); // empty dir — no-op
      await installSenderFixture(FIXTURE_SENDER_NOCAP, 'test.sender-nocap');

      // contributes.senders alone is not a grant — the cap is.
      expect([...senderRegistry.keys()]).not.toContain('fixsrc');
      expect(senderRegistry.size).toBe(0);
      // The rest of the extension activates normally.
      expect(registry.has('fixsrc')).toBe(true);
      expect(platform.snapshot()).toEqual([
        expect.objectContaining({
          id: 'test.sender-nocap',
          status: 'activated',
          sourceIds: ['fixsrc'],
        }),
      ]);
      expect(logs).toContainEqual(
        expect.objectContaining({
          scope: 'extension:test.sender-nocap',
          level: 'warn',
          msg: expect.stringContaining("'send' cap"),
        }),
      );
    });

    it('skips sender ids the manifest never declared and ids with no source behind them (the gate the child cannot see)', async () => {
      await platform.start(); // empty dir — no-op
      await installSenderFixture(
        FIXTURE_SENDER_UNDECLARED,
        'test.sender-undeclared',
      );

      // Only the id that is BOTH declared in contributes.senders and backed
      // by a source this activation registered survives.
      expect([...senderRegistry.keys()]).toEqual(['okaysrc']);
      expect(logs).toContainEqual(
        expect.objectContaining({
          scope: 'extension:test.sender-undeclared',
          level: 'warn',
          msg: expect.stringContaining(
            "sender id 'sneakysrc' is not declared in contributes.senders",
          ),
        }),
      );
      expect(logs).toContainEqual(
        expect.objectContaining({
          scope: 'extension:test.sender-undeclared',
          level: 'warn',
          msg: expect.stringContaining(
            "sender id 'ghostsrc' has no registered source",
          ),
        }),
      );
    });

    it('deactivation unregisters the sender — a disabled extension can no longer send', async () => {
      await platform.start(); // empty dir — no-op
      await installSenderFixture(FIXTURE_SENDER, 'test.sender');
      expect(senderRegistry.get('fixsrc')).toBeDefined();

      await expect(platform.setEnabled('test.sender', false)).resolves.toEqual({
        ok: true,
      });
      expect(senderRegistry.get('fixsrc')).toBeUndefined();
      expect(registry.has('fixsrc')).toBe(false);

      // Re-enabling re-registers it — no dead sender after a disable/enable
      // cycle (same lifecycle as the source registration).
      await expect(platform.setEnabled('test.sender', true)).resolves.toEqual({
        ok: true,
      });
      expect(senderRegistry.get('fixsrc')).toBeDefined();
    });

    it('a crash respawn re-registers exactly one working sender — the old disposer never clobbers the fresh one', async () => {
      const pairs: ReturnType<typeof createInMemoryHostPair>[] = [];
      const crashPlatform = makePlatform({
        transportFactory: () => {
          const pair = createInMemoryHostPair();
          pairs.push(pair);
          runExtensionHost(pair.child, { exit: (c) => pair.simulateExit(c) });
          return pair.main;
        },
      });
      await crashPlatform.start();
      const preview = await crashPlatform.installPreview(FIXTURE_SENDER);
      if (!('token' in preview))
        throw new Error(`preview failed: ${JSON.stringify(preview)}`);
      await expect(crashPlatform.installCommit(preview.token)).resolves.toEqual(
        { ok: true, id: 'test.sender' },
      );
      expect(pairs).toHaveLength(1);
      expect(senderRegistry.size).toBe(1);

      // Crash the running host. Unlike a deliberate disable, deactivate()
      // never runs and the Entry is never rebuilt — the disposer fires from
      // the supervisor's own crash cleanup. If it landed AFTER the respawn's
      // registerContributions, it would unregister the FRESH sender and
      // leave a live extension with no outbound transport at all.
      pairs[0].simulateExit(1);
      await new Promise<void>((resolve, reject) => {
        const start = Date.now();
        const iv = setInterval(() => {
          const s = crashPlatform
            .snapshot()
            .find((x) => x.id === 'test.sender');
          if (s?.status === 'activated' && pairs.length === 2) {
            clearInterval(iv);
            resolve();
          } else if (Date.now() - start > 4000) {
            clearInterval(iv);
            reject(new Error('respawn did not re-activate in time'));
          }
        }, 5);
      });

      // Exactly one entry (a duplicate would show as a stale registration
      // surviving alongside the fresh one), and it is genuinely usable: the
      // proxy's `e.host!` must resolve to the NEW incarnation, not the dead
      // one — a send is the only thing that proves that.
      expect(senderRegistry.size).toBe(1);
      const account = await store.createAccount({
        source: 'fixsrc',
        identifier: 'fix-account',
        config: {},
        status: 'live',
      });
      await expect(
        senderRegistry.get('fixsrc')!.send({
          accountId: account.id,
          kind: 'new',
          bodyMarkdown: 'after the crash',
        }),
      ).resolves.toEqual({ externalMessageId: 'fix-1' });

      // A deliberate stop still tears it down cleanly.
      await crashPlatform.stop();
      expect(senderRegistry.size).toBe(0);
    }, 10000);

    it('a consent that predates the send cap no longer covers the manifest: same version, narrower caps → needs-consent', async () => {
      await platform.start(); // empty dir — no-op
      await installSenderFixture(FIXTURE_SENDER, 'test.sender');
      await expect(platform.setEnabled('test.sender', false)).resolves.toEqual({
        ok: true,
      });

      // Consent for the SAME manifest version but WITHOUT 'send' — the
      // version prong (covered by the sibling '0.0.0-stale' test) passes
      // here, so only the caps-subset prong can refuse this activation.
      await store.consents.record({
        extensionId: 'test.sender',
        caps: [],
        manifestVersion: '1.0.0',
        grantedAt: new Date().toISOString(),
      } as never);

      await expect(platform.setEnabled('test.sender', true)).resolves.toEqual({
        ok: true,
      });
      expect(platform.snapshot()).toEqual([
        expect.objectContaining({
          id: 'test.sender',
          status: 'needs-consent',
          caps: ['send'],
        }),
      ]);
      expect(senderRegistry.size).toBe(0);
      expect(registry.has('fixsrc')).toBe(false);

      // Granting consent for the on-disk manifest (which declares 'send')
      // restores both the source and the sender.
      await expect(platform.grantConsent('test.sender')).resolves.toEqual({
        ok: true,
      });
      expect(senderRegistry.get('fixsrc')).toBeDefined();
    });
  });

  describe('extension calendar writer contributions (2.16.0)', () => {
    async function install(fixture: string, id: string) {
      const preview = await platform.installPreview(fixture);
      if (!('token' in preview))
        throw new Error(`preview failed: ${JSON.stringify(preview)}`);
      await expect(platform.installCommit(preview.token)).resolves.toEqual({
        ok: true,
        id,
      });
    }

    it('registers only the declared writer backed by a registered source; the others warn and skip', async () => {
      await platform.start();
      await install(FIXTURE_CALWRITER, 'test.calwriter');
      expect(writerRegistry.sources()).toEqual(['calsrc']);
      expect(logs).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          msg: expect.stringContaining(
            "calendar writer id 'sneakysrc' is not declared in contributes.calendarWriters",
          ),
        }),
      );
      expect(logs).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          msg: expect.stringContaining(
            "calendar writer id 'ghostsrc' has no registered source",
          ),
        }),
      );
    });

    it('needs the calendar.write cap', async () => {
      await platform.start();
      await install(FIXTURE_CALWRITER_NOCAP, 'test.calwriter-nocap');
      expect(writerRegistry.get('calsrc')).toBeUndefined();
      expect(registry.has('calsrc')).toBe(true);
      expect(logs).toContainEqual(
        expect.objectContaining({
          level: 'warn',
          msg: expect.stringContaining("requires the 'calendar.write' cap"),
        }),
      );
    });

    it('resolves credentials host-side and hands them to the child in ctx', async () => {
      await platform.start();
      await install(FIXTURE_CALWRITER, 'test.calwriter');
      const account = await store.createAccount({
        source: 'calsrc',
        identifier: 'cal-account',
        config: {},
        status: 'live',
      });
      await store.vault.save(account.id, { accessToken: 'FAKE-CAL-TOKEN' });
      const w = writerRegistry.get('calsrc')!;
      await expect(w.listCalendars(account.id)).resolves.toEqual([
        expect.objectContaining({ id: 'primary@cal', canWrite: true }),
      ]);
      const created = await w.createEvent({
        accountId: account.id,
        idempotencyKey: 'd1:1',
        calendarId: 'primary@cal',
        title: 'Elternabend 7b',
        start: '2026-11-03T18:00:00+01:00',
        end: '2026-11-03T19:30:00+01:00',
        allDay: false,
        timeZone: 'Europe/Berlin',
        location: null,
        description: null,
        attendees: [],
        conference: 'none',
        category: 'kids',
        kia: { draftId: 'd1', sourceDocumentId: null },
      });
      expect(created.eventId).toBe('ev-d1:1');
      const { calls } = (await tools.get('writer_calls')!.call({})) as {
        calls: Array<{ tag: string; op: string; ctx: unknown }>;
      };
      expect(calls.map((c) => `${c.tag}:${c.op}`)).toEqual([
        'calsrc:listCalendars',
        'calsrc:createEvent',
      ]);
      for (const c of calls)
        expect(c.ctx).toEqual({
          credentials: { accessToken: 'FAKE-CAL-TOKEN' },
        });
    });

    it('updateEvent round-trips with the credentials in ctx; a provider error comes back as its message', async () => {
      await platform.start();
      await install(FIXTURE_CALWRITER, 'test.calwriter');
      const account = await store.createAccount({
        source: 'calsrc',
        identifier: 'cal-account',
        config: {},
        status: 'live',
      });
      await store.vault.save(account.id, { accessToken: 'FAKE-CAL-TOKEN' });
      const w = writerRegistry.get('calsrc')!;
      const patch = {
        accountId: account.id,
        calendarId: 'primary@cal',
        eventId: 'ev-1',
        title: 'Moved',
        start: '2026-11-04T10:00:00+01:00',
        end: '2026-11-04T11:00:00+01:00',
        timeZone: 'Europe/Berlin',
        location: null,
      };
      await expect(w.updateEvent(patch)).resolves.toEqual({
        eventId: 'ev-1',
        htmlLink: 'https://cal.test/ev-1',
      });
      await expect(w.updateEvent({ ...patch, title: 'BOOM' })).rejects.toThrow(
        'permission: not yours',
      );
      const { calls } = (await tools.get('writer_calls')!.call({})) as {
        calls: Array<{ op: string; patch?: unknown; ctx: unknown }>;
      };
      expect(calls[0]).toEqual({
        tag: 'calsrc',
        op: 'updateEvent',
        patch,
        ctx: { credentials: { accessToken: 'FAKE-CAL-TOKEN' } },
      });
    });

    it('a writer without updateEvent answers with an unsupported: error, not a TypeError', async () => {
      await platform.start();
      await install(FIXTURE_CALWRITER_OLD, 'test.calwriter-old');
      const account = await store.createAccount({
        source: 'calsrc',
        identifier: 'cal-account',
        config: {},
        status: 'live',
      });
      await store.vault.save(account.id, { accessToken: 'FAKE-CAL-TOKEN' });
      const w = writerRegistry.get('calsrc')!;
      await expect(
        w.updateEvent({
          accountId: account.id,
          calendarId: 'primary@cal',
          eventId: 'ev-1',
          title: 'x',
        }),
      ).rejects.toThrow(/^unsupported: /);
      // The old writer still creates: only the new op is missing.
      await expect(w.listCalendars(account.id)).resolves.toHaveLength(1);
    });

    it('deactivation unregisters the writer', async () => {
      await platform.start();
      await install(FIXTURE_CALWRITER, 'test.calwriter');
      expect(writerRegistry.get('calsrc')).toBeDefined();
      await expect(
        platform.setEnabled('test.calwriter', false),
      ).resolves.toEqual({ ok: true });
      expect(writerRegistry.get('calsrc')).toBeUndefined();
    });
  });

  // B3: contributes.ui reaching the lifecycle snapshot (item 4). Bundled
  // tier only — external/dev manifests declaring contributes.ui are
  // rejected at parse time (covered in manifest-contributes-ui.test.ts),
  // so they can never reach discovery here in the first place.
  describe('contributes.ui on the lifecycle snapshot (B3)', () => {
    function writeBundledExtension(
      dir: string,
      manifest: Record<string, unknown>,
    ): void {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'manifest.json'),
        JSON.stringify(manifest),
      );
      fs.writeFileSync(
        path.join(dir, 'index.js'),
        'module.exports = { async activate() { return {}; } };',
      );
      const ui = (manifest.contributes as { ui?: { id: string }[] }).ui ?? [];
      for (const c of ui) {
        fs.mkdirSync(path.join(dir, 'dist', 'ui'), { recursive: true });
        fs.writeFileSync(
          path.join(dir, 'dist', 'ui', `${c.id}.js`),
          'export default 1',
        );
      }
    }

    it("a loaded bundled extension's validated contributes.ui appears on its snapshot entry", async () => {
      const bundledRoot = path.join(tmp, 'bundled-ui');
      writeBundledExtension(path.join(bundledRoot, 'ext-ui-contrib'), {
        id: 'test.ui-contrib',
        name: 'UI Contrib',
        version: '1.0.0',
        engine: '^2.0.0',
        entry: 'index.js',
        caps: ['ui'],
        contributes: {
          senders: [],
          ui: [
            {
              id: 'main',
              slot: 'screen',
              title: 'Main Screen',
              nav: { group: 'everyday', order: 10 },
              params: ['anchor'],
            },
          ],
        },
      });
      platform = makePlatform({ bundledDir: bundledRoot });
      await platform.start();
      const snap = platform.snapshot().find((e) => e.id === 'test.ui-contrib');
      expect(snap?.ui).toEqual([
        {
          id: 'main',
          slot: 'screen',
          title: 'Main Screen',
          nav: { group: 'everyday', order: 10 },
          params: ['anchor'],
        },
      ]);
    });

    it('a manifest that declares prepareExport is advertised before its connector registers', async () => {
      const bundledRoot = path.join(tmp, 'bundled-prep');
      writeBundledExtension(path.join(bundledRoot, 'ext-prep'), {
        id: 'test.prep-export',
        name: 'Prep Export',
        version: '1.0.0',
        engine: '^2.18.0',
        entry: 'index.js',
        caps: [],
        contributes: {
          sources: ['prepsrc'],
          senders: [],
          prepareExport: ['prepsrc'],
        },
      });
      let advertiser: (id: string) => boolean = () => false;
      platform = makePlatform({
        bundledDir: bundledRoot,
        sources: {
          register: (s: Source) => void registry.set(s.descriptor.id, s),
          get: (id: string) => registry.get(id),
          list: () => [...registry.values()].map((s) => s.descriptor),
          unregister: (id: string) => void registry.delete(id),
          setPrepareExportAdvertiser: (fn: (id: string) => boolean) => {
            advertiser = fn;
          },
        },
      });
      await platform.start();
      // The extension never registered a source (it contributes none at run time).
      expect(registry.get('prepsrc')).toBeUndefined();
      expect(advertiser('prepsrc')).toBe(true);
      expect(advertiser('other')).toBe(false);
    });

    it('an extension with no contributes.ui yields an empty list, not undefined', async () => {
      const bundledRoot = path.join(tmp, 'bundled-no-ui');
      writeBundledExtension(path.join(bundledRoot, 'ext-plain'), {
        id: 'test.no-ui-contrib',
        name: 'No UI Contrib',
        version: '1.0.0',
        engine: '^2.0.0',
        entry: 'index.js',
        caps: [],
        contributes: { senders: [] },
      });
      platform = makePlatform({ bundledDir: bundledRoot });
      await platform.start();
      const snap = platform
        .snapshot()
        .find((e) => e.id === 'test.no-ui-contrib');
      expect(snap?.ui).toEqual([]);
      expect(snap?.ui).not.toBeUndefined();
    });

    it('contributes.ui without the ui cap reaches the snapshot with its ui', async () => {
      const bundledRoot = path.join(tmp, 'bundled-ui-no-cap');
      writeBundledExtension(path.join(bundledRoot, 'ext-ui-no-cap'), {
        id: 'test.ui-no-cap',
        name: 'UI No Cap',
        version: '1.0.0',
        engine: '^2.0.0',
        entry: 'index.js',
        caps: [], // the install consent is the gate, not the ui cap
        contributes: {
          senders: [],
          ui: [{ id: 'main', slot: 'screen', title: 'Main' }],
        },
      });
      platform = makePlatform({ bundledDir: bundledRoot });
      await platform.start();
      expect(
        platform.snapshot().find((e) => e.id === 'test.ui-no-cap')?.ui,
      ).toEqual([{ id: 'main', slot: 'screen', title: 'Main' }]);
    });

    it('a manifest whose page bundle is missing never reaches the snapshot', async () => {
      const bundledRoot = path.join(tmp, 'bundled-ui-missing');
      const dir = path.join(bundledRoot, 'ext-ui-missing');
      writeBundledExtension(dir, {
        id: 'test.ui-missing',
        name: 'UI Missing',
        version: '1.0.0',
        engine: '^2.0.0',
        entry: 'index.js',
        caps: [],
        contributes: {
          senders: [],
          ui: [{ id: 'main', slot: 'screen', title: 'Main' }],
        },
      });
      fs.rmSync(path.join(dir, 'dist'), { recursive: true });
      platform = makePlatform({ bundledDir: bundledRoot });
      await platform.start();
      expect(
        platform.snapshot().find((e) => e.id === 'test.ui-missing'),
      ).toBeUndefined();
    });
  });
});
