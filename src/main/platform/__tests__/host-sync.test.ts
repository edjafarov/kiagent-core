/** @jest-environment node */
import fs from 'fs';
import os from 'os';
import path from 'path';

import { openDb } from '@main/db/app-db';
import { openStore, type CoreStore } from '@main/core/store/store';

import { SYNC_SURFACE_METHODS } from '@shared/contracts';
import { PLATFORM_API_VERSION } from '@shared/extension-rpc';

import {
  createExtensionPlatform,
  type ExtensionPlatform,
} from '../extension-platform';
import { parseManifest } from '../manifest';
import { runExtensionHost } from '../extension-host-entry';
import { createInMemoryHostPair, type HostTransport } from '../transport';

import { waitFor } from './helpers/platform-harness';

const LEASE = {
  isMaster: true,
  reason: 'holder',
  multiDevice: true,
  approved: true,
  holder: 'dev',
  epoch: 2,
  priorRenewedAt: null,
};
const FIXTURE = path.join(__dirname, 'fixtures', 'ext-sync');

const manifest = JSON.parse(
  fs.readFileSync(path.join(FIXTURE, 'manifest.json'), 'utf8'),
);

it('the platform API is 2.26.0: 2.18.0 added the join methods, 2.19.0 the queued-settings methods, 2.20.0 host.role and the sync.role event, 2.21.0 CalendarWriter.updateEvent, 2.22.0 the corpus.changed event, removedPage and missing, 2.23.0 host.jobs and the power events, 2.24.0 the phase and the step-down in the sync status, 2.25.0 plugin tables by logical name in sync.applied and sync.retained, 2.26.0 lookout blocks and recipes and host.lookouts', () => {
  expect(PLATFORM_API_VERSION).toBe('2.26.0');
});

it('a marketplace extension declaring sync is refused, a bundled one is accepted', () => {
  expect(() => parseManifest(manifest, { tier: 'external' })).toThrow(
    /only extensions bundled/,
  );
  expect(parseManifest(manifest, { tier: 'bundled' }).caps).toContain('sync');
});

/** The in-memory pair with the process boundary's one property that matters
 *  here: every message is structured-cloned on the way across, so an argument
 *  or a result that would not survive a real IPC hop fails here too. (A real
 *  forked child is exercised by extension-e2e.test.ts.) */
function clonedHostPair(): HostTransport {
  const pair = createInMemoryHostPair();
  const { send: mainSend } = pair.main;
  const { send: childSend } = pair.child;
  pair.main.send = (m) => mainSend(structuredClone(m));
  pair.child.send = (m) => childSend(structuredClone(m));
  runExtensionHost(pair.child, {
    // eslint-disable-next-line @typescript-eslint/no-var-requires, global-require, import/no-dynamic-require
    requireModule: (p: string) => require(p),
    exit: (code) => pair.simulateExit(code),
  });
  return pair.main;
}

describe('through an in-memory extension host (messages cloned across the hop)', () => {
  let tmp: string;
  let store: CoreStore;
  let platform: ExtensionPlatform;
  const seen: Record<string, unknown[]> = {};
  const note =
    <T>(m: string, r: T) =>
    (...args: unknown[]) => {
      seen[m] = args;
      return Promise.resolve(r);
    };

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kia-sync-e2e-'));
    const bundled = path.join(tmp, 'bundled');
    fs.cpSync(FIXTURE, path.join(bundled, 'test.sync'), { recursive: true });
    process.env.KIA_SYNC_FIXTURE_OUT = path.join(tmp, 'calls.json');
    store = openStore(await openDb(path.join(tmp, 'kiagent.db')), {
      encrypt: (s) => Buffer.from(s, 'utf8'),
      decrypt: (b) => b.toString('utf8'),
      detectLanguages: () => [],
    });
    platform = createExtensionPlatform({
      extDir: path.join(tmp, 'extensions'),
      bundledDir: bundled,
      store,
      attention: {} as never,
      sync: {
        status: note('status', { role: 'normal' }),
        buildDelta: note('buildDelta', { status: 'too-large' }),
        buildSnapshot: note('buildSnapshot', { bytes: 1 }),
        applyDelta: note('applyDelta', { applied: 2 }),
        repairSearchIndex: note('repairSearchIndex', 'repaired'),
        prepareSwap: note('prepareSwap', 'ready'),
        prepareRestore: note('prepareRestore', 'no-archive'),
        swapStatus: note('swapStatus', {
          pending: null,
          outcome: null,
          markId: null,
          attempt: null,
        }),
        discardForeignPending: note('discardForeignPending', 'none'),
        clearSwapStatus: note('clearSwapStatus', undefined),
        setDeviceId: note('setDeviceId', undefined),
        beginJoin: note('beginJoin', undefined),
        exportSources: note('exportSources', [{ source: 'gmail' }]),
        hasMoveableLogins: note('hasMoveableLogins', true),
        exportSettings: note('exportSettings', {
          prefs: { 'a.b': 1 },
          extensions: {},
        }),
        importSettings: note('importSettings', {
          prefs: ['a.b'],
          extensions: [],
        }),
        finishJoin: note('finishJoin', undefined),
        leaveJoin: note('leaveJoin', undefined),
        forgetMoved: note('forgetMoved', undefined),
        canAcceptSources: note('canAcceptSources', true),
        importSources: note('importSources', {
          created: ['a'],
          existing: [],
          needsConnector: [],
        }),
        isBusy: note('isBusy', null),
        exportSecrets: note('exportSecrets', [
          { accountId: 'a', epoch: 1, n: 3, value: null },
        ]),
        importSecrets: note('importSecrets', { applied: 1 }),
        setLease: note('setLease', undefined),
        lead: note('lead', undefined),
        open: note('open', undefined),
        demote: note('demote', undefined),
        readOnly: note('readOnly', true),
        deleteArchive: note('deleteArchive', undefined),
        queuedSettings: note('queuedSettings', [
          { rowId: 3, key: 'core.theme', value: 'dark', stuck: false },
        ]),
        discardQueued: note('discardQueued', undefined),
        setDeviceNames: note('setDeviceNames', undefined),
        setForwarder: note('setForwarder', undefined),
        runForwarded: note('runForwarded', { ok: true }),
        drainOutbound: note('drainOutbound', { sent: 0, waiting: 0 }),
        retained: note('retained', ['x']),
        setAiLender: note('setAiLender', undefined),
        setPuller: note('setPuller', undefined),
        aiFitness: note('aiFitness', { weak: false }),
        runAiCall: note('runAiCall', { value: 'x' }),
        setWorkLender: note('setWorkLender', undefined),
        runLentWork: note('runLentWork', {
          outcome: 'done',
          docs: [],
          enrich: [],
        }),
        close: async () => undefined,
      } as never,
      sources: {
        register: () => {},
        get: () => undefined,
        list: () => [],
        unregister: () => {},
      },
      senders: {
        register: () => {},
        get: () => undefined,
        ids: () => [],
        unregister: () => {},
      },
      scheduler: {
        register: jest.fn(),
        unregister: jest.fn(),
        jobs: jest.fn(async () => []),
        trigger: jest.fn(),
        env: {},
      } as never,
      registerTool: () => () => {},
      inference: {
        complete: async () => '',
        see: async () => '',
        read: async () => '',
        hear: async () => '',
      },
      laneState: () => 'open',
      logSink: { log: () => {} },
      notify: () => {},
      transportFactory: clonedHostPair,
      onChange: () => {},
      hostTimeouts: { readyTimeoutMs: 30_000, activateTimeoutMs: 30_000 },
    } as never);
    await platform.start();
  });

  afterAll(async () => {
    await platform.stop();
    await store.close();
    delete process.env.KIA_SYNC_FIXTURE_OUT;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('every method reaches the service from an activated extension', async () => {
    const out = process.env.KIA_SYNC_FIXTURE_OUT!;
    await waitFor(() => fs.existsSync(out), 10_000);
    expect(JSON.parse(fs.readFileSync(out, 'utf8'))).toMatchObject({
      status: { role: 'normal' },
      buildDelta: { status: 'too-large' },
      applyDelta: { applied: 2 },
      repairSearchIndex: 'repaired',
      prepareSwap: 'ready',
      exportSources: [{ source: 'gmail' }],
      exportSettings: { prefs: { 'a.b': 1 }, extensions: {} },
      importSettings: { prefs: ['a.b'], extensions: [] },
      importSources: { created: ['a'], existing: [], needsConnector: [] },
      canAcceptSources: true,
      hasMoveableLogins: true,
      exportSecrets: [{ accountId: 'a', epoch: 1, n: 3, value: null }],
      importSecrets: { applied: 1 },
      readOnly: true,
      queuedSettings: [
        { rowId: 3, key: 'core.theme', value: 'dark', stuck: false },
      ],
    });
    // onQueueChange and enqueue are core-internal: no extension can reach them.
    expect(seen.discardQueued).toEqual([7]);
    expect(seen.applyDelta).toEqual(['stage', { pullStartedAt: 5 }]);
    expect(seen.setLease).toEqual([LEASE]);
    expect(seen.lead).toEqual([{ epoch: 2 }]);
    expect(seen.open).toEqual(['head-acked']);
    expect(seen.demote).toEqual(['m1']);
    expect(seen.exportSecrets).toEqual([{ epoch: 1, n: 2 }]);
    expect(seen.importSources).toEqual(['offer', [], 'from']);
    expect(seen.importSettings).toEqual([
      'offer',
      { prefs: { 'a.b': 1 }, extensions: {} },
    ]);
    expect(seen.buildDelta).toEqual([{ seq: 1, cursor: 2 }, 'out', 5, 3]);
    expect(seen.prepareSwap).toEqual([
      'f',
      'h',
      'm',
      { markId: 'k', attempt: 1 },
    ]);
    expect(seen.discardForeignPending).toEqual(['k', 1]);
    expect(seen.clearSwapStatus).toEqual(['k', 1]);
    expect(Object.keys(seen).sort()).toEqual([...SYNC_SURFACE_METHODS].sort());
  });
});
