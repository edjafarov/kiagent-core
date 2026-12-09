/**
 * Entry point for the DB worker thread (webpack entry `dbWorker`). Owns the
 * one writable better-sqlite3 connection so its synchronous calls block THIS
 * thread, never the main process event loop. The main process talks to it
 * through the bridge protocol (see ./bridge.ts) via openDbInWorker.
 */
import { parentPort, workerData } from 'node:worker_threads';
import path from 'node:path';
import type { CommitBatch, ExternalRef, Seq } from '@shared/contracts';
import { detectLanguages } from '@main/core/language';
import {
  repairSearchIndex,
  repopulateSearchIndex,
} from '@main/core/store/schema';
import { ATTENTION_ACTION_POLICY } from '@main/attention/action-policy';
import { createAttentionTx } from '@main/attention/attention-tx';
import { createLookoutPass } from '@main/lookouts/pass';
import { lookoutPassProcs } from '@main/lookouts/pass-client';
import { createLookoutStore } from '@main/lookouts/store';
import { lookoutStoreProcs } from '@main/lookouts/store-client';
import {
  createWriteTx,
  type AccountWriteOp,
  type FolderScopeInput,
  type ImportSecretEntry,
  type ImportSourcesInput,
} from '@main/core/store/write-tx';
import {
  createCorpusQuery,
  QUERY_METHODS,
} from '@main/core/store/corpus-query';
import { bootPhase, gateFrom, readGateSync } from '../core/sync/role';
import { demote, lead, promote } from '../core/sync/promote';
import {
  type RecoverySwapOpts,
  prepareRestore,
  prepareSwap,
} from '../core/sync/swap';
import { readSyncStatus } from '../core/sync/status';
import { buildSnapshot } from '../core/sync/snapshot';
import { buildDelta, type SyncCursor } from '../core/sync/delta';
import { openCorpusReadConnection, openDb } from './app-db';
import { attachDbHost } from './bridge';
import { createDbCoordinator } from './coordinator';
import { openPluginConnection } from './plugin-connections';
import { importLegacyPluginStorage } from './plugin-import';
import {
  closePluginConnectionForOwner,
  createPluginOperationHandler,
  type PluginDbRequest,
} from './plugin-operations';
import { createPluginRegistry } from './plugin-registry';

if (!parentPort) {
  throw new Error('db worker-entry must run inside a worker thread');
}

const { dbPath, pluginSources, role, cacheKiB } = workerData as {
  dbPath: string;
  pluginSources?: Record<string, string>;
  role?: 'write' | 'read' | 'sync';
  cacheKiB?: number;
};
const trustedPluginSources = new Map(
  Object.entries(pluginSources ?? {}).map(([pluginId, source]) => [
    pluginId,
    path.resolve(source),
  ]),
);

function trustedLegacyPath(pluginId: string): string {
  const source = trustedPluginSources.get(pluginId);
  if (!source || path.basename(source) !== 'private.db') {
    throw Object.assign(
      new Error(`no trusted legacy source is registered for ${pluginId}`),
      { code: 'PLUGIN_DB_LEGACY_SOURCE_UNAVAILABLE' },
    );
  }
  return source;
}

/** Read role: a query-only connection, no migrations, no write procedures, no
 *  plugin registry, no coordinator (one statement at a time on this thread).
 *  The whole read surface runs HERE — SQL, stemming, fusion, folding, snippets
 *  — and main only sees the finished rows. */
async function runReadRole(): Promise<void> {
  const db = await openCorpusReadConnection(dbPath, {
    cacheKiB: cacheKiB ?? 2048,
    queryOnly: true,
  });
  const corpus = createCorpusQuery(db, { languageCache: 'data-version' });
  const { query } = corpus;
  const methods = new Set<string>(QUERY_METHODS);
  const table = query as unknown as Record<
    string,
    (...a: unknown[]) => Promise<unknown>
  >;
  attachDbHost(parentPort!, db, () => process.exit(0), {
    read: async (args) => {
      const { method, args: callArgs } = args as {
        method: string;
        args: unknown[];
      };
      if (!methods.has(method)) {
        throw new Error(`unknown read method: ${method}`);
      }
      const started = performance.now();
      const value = await table[method](...callArgs);
      return {
        value,
        execMs: performance.now() - started,
        fuzzyRuns: corpus.fuzzyRuns(),
      };
    },
  });
}

/** Sync role: long reads and hashing, away from the reader foreground search
 *  uses. Query-only; a snapshot opens its own connection. */
async function runSyncRole(): Promise<void> {
  const db = await openCorpusReadConnection(dbPath, {
    cacheKiB: cacheKiB ?? 2048,
    queryOnly: true,
  });
  const conn = db._conn!;
  attachDbHost(parentPort!, db, () => process.exit(0), {
    status: () => readSyncStatus(conn),
    buildDelta: (args) => {
      const a = args as {
        after: SyncCursor;
        out: string;
        capBytes: number;
        fromEpoch: number;
      };
      return buildDelta(conn, a.after, a.fromEpoch, a.out, a.capBytes);
    },
    buildSnapshot: (args) =>
      buildSnapshot(dbPath, (args as { out: string }).out),
    prepareRestore: () => prepareRestore(dbPath),
    prepareSwap: (args) => {
      const a = args as {
        file: string;
        sha256: string;
        masterDeviceId: string;
        opts?: RecoverySwapOpts;
      };
      return prepareSwap(dbPath, a.file, a.sha256, a.masterDeviceId, a.opts);
    },
  });
}

(async () => {
  try {
    if (role === 'sync') {
      await runSyncRole();
      parentPort!.postMessage({ t: 'ready' });
      return;
    }
    if (role === 'read') {
      await runReadRole();
      parentPort!.postMessage({ t: 'ready' });
      return;
    }
    const db = await openDb(dbPath);
    // The corpus `commit` is procedural with read-your-own-writes, so it runs
    // as a host procedure on the worker's RAW connection — the SAME
    // createWriteTx the in-process store builds — not as a static batch().
    // `sync_state` decides at boot, the same read main makes (`bootPhase`): a
    // tracking leader wakes fenced, a seed or a follower never does. Main
    // moves it afterwards with `syncFence`.
    let fenced = bootPhase(readGateSync(db._conn!)) === 'leader-fenced';
    const writeTx = createWriteTx(db._conn!, {
      detectLanguages,
      now: () => new Date().toISOString(),
      fenced: () => fenced,
    });
    // Construct only after openDb has migrated the v4 schema. The worker and
    // in-process service both use the same real policy module (design §6 R6).
    const copyIsReadOnly = () => fenced || gateFrom(readGateSync(db._conn!));
    const attentionTx = createAttentionTx(db._conn!, {
      policy: ATTENTION_ACTION_POLICY,
      now: Date.now,
      readOnly: copyIsReadOnly,
    });
    // Lookout passes: three transactions that decide and write where the
    // connection is. A read-only copy refuses them (SyncReadOnly travels back
    // as data).
    const lookoutProcs = {
      ...lookoutPassProcs(
        createLookoutPass(db._conn!, {
          readOnly: copyIsReadOnly,
          now: Date.now,
        }),
      ),
      ...lookoutStoreProcs(
        createLookoutStore(db._conn!, {
          readOnly: copyIsReadOnly,
          now: Date.now,
        }),
      ),
    };
    const pluginConnections = new Map<
      string,
      Awaited<ReturnType<typeof openPluginConnection>>
    >();
    const registry = createPluginRegistry(db._conn!, { filename: dbPath });
    const coordinator = createDbCoordinator({
      onOwnerFailure: (owner) =>
        closePluginConnectionForOwner(owner, pluginConnections),
    });
    const pluginHandler = createPluginOperationHandler(
      coordinator,
      pluginConnections,
      { registry },
    );
    const preparations = new Map<string, Promise<unknown>>();
    let shutdownPromise: Promise<void> | undefined;
    attachDbHost(
      parentPort!,
      db,
      () => process.exit(0),
      {
        commit: (args) => writeTx.commit(args as CommitBatch),
        accountWrite: (args) => writeTx.accountWrite(args as AccountWriteOp),
        syncApply: (args) =>
          writeTx.applyDelta((args as { stagePath: string }).stagePath),
        syncRepairSearchIndex: () => repairSearchIndex(db._conn!, Date.now()),
        syncImportSources: (args) =>
          writeTx.importSources(args as ImportSourcesInput),
        syncImportSecrets: (args) =>
          writeTx.importSecrets(
            (args as { entries: ImportSecretEntry[] }).entries,
          ),
        syncFence: (args) => {
          fenced = (args as { on: boolean }).on;
          return null;
        },
        syncPromote: (args) => {
          const a = args as { epoch: number; relayImported?: boolean };
          promote(db._conn!, a.epoch, { relayImported: a.relayImported });
          return null;
        },
        syncLead: (args) => {
          const a = args as { epoch: number; relayImported?: boolean };
          return lead(db._conn!, a.epoch, { relayImported: a.relayImported });
        },
        syncOpen: () => {
          db._conn!.prepare(`UPDATE sync_state SET head_pending = 0`).run();
          return null;
        },
        syncDemote: (args) => {
          demote(
            db._conn!,
            (args as { masterDeviceId: string }).masterDeviceId,
          );
          return null;
        },
        // The reconcile pass runs entirely on this connection: its staging
        // table is TEMP (connection-scoped), and the point of the whole
        // procedure set is that neither the listing nor the deletion set ever
        // crosses back over this boundary. See core/store/write-tx.ts.
        reconcileBegin: (args) => {
          writeTx.reconcileBegin((args as { accountId: string }).accountId);
          return null;
        },
        reconcileStage: (args) => {
          const a = args as { accountId: string; refs: ExternalRef[] };
          writeTx.reconcileStage(a.accountId, a.refs);
          return null;
        },
        reconcileDiff: (args) => {
          const a = args as {
            accountId: string;
            startSeq: Seq;
            countMissing?: boolean;
          };
          return writeTx.reconcileDiff(
            a.accountId,
            a.startSeq,
            a.countMissing === true,
          );
        },
        reconcileArchiveChunk: (args) => {
          const a = args as {
            accountId: string;
            startSeq: Seq;
            limit?: number;
          };
          return writeTx.reconcileArchiveChunk(
            a.accountId,
            a.startSeq,
            a.limit,
          );
        },
        reconcileEnd: (args) => {
          writeTx.reconcileEnd((args as { accountId: string }).accountId);
          return null;
        },
        // ONE transaction: config + cursor + archival. Counts only come back —
        // the whole point of hosting it here (see core/store/write-tx.ts).
        applyFolderScope: (args) =>
          writeTx.applyFolderScope(args as FolderScopeInput),
        // #59 §0: one page of the re-key repair = one transaction here.
        rekeyLedgerPage: (args) =>
          writeTx.rekeyLedgerPage((args as { limit: number }).limit),
        rebuildSearchIndex: () => {
          repopulateSearchIndex(db._conn!);
          return null;
        },
        'attention.publish': (args) =>
          attentionTx.publish(
            args as Parameters<typeof attentionTx.publish>[0],
          ),
        'attention.add': (args) =>
          attentionTx.add(args as Parameters<typeof attentionTx.add>[0]),
        'attention.resolve': (args) =>
          attentionTx.resolve(
            args as Parameters<typeof attentionTx.resolve>[0],
          ),
        'attention.dismiss': (args) =>
          attentionTx.dismiss(
            args as Parameters<typeof attentionTx.dismiss>[0],
          ),
        'attention.tick': (args) =>
          attentionTx.tick(args as Parameters<typeof attentionTx.tick>[0]),
        'attention.list': (args) =>
          attentionTx.list(args as Parameters<typeof attentionTx.list>[0]),
        ...lookoutProcs,
      },
      {
        coordinator,
        coreOwner: { kind: 'core', handle: 'core' },
        onShutdown: async () => {
          if (!shutdownPromise)
            shutdownPromise = (async () => {
              for (const key of [...pluginConnections.keys()]) {
                const [extensionId] = key.split(':', 1);
                await closePluginConnectionForOwner(
                  { kind: 'plugin', extensionId, handle: key },
                  pluginConnections,
                );
              }
              await registry.close();
            })();
          await shutdownPromise;
        },
        plugin: async (request: PluginDbRequest, signal?: AbortSignal) => {
          if (request.op === 'reset' || request.op === 'rearm') {
            if (request.op === 'reset') {
              for (const key of [...pluginConnections.keys()]) {
                if (
                  key !== request.pluginId &&
                  !key.startsWith(`${request.pluginId}:`)
                )
                  continue;
                const owner = {
                  kind: 'plugin' as const,
                  extensionId: request.pluginId,
                  handle: key,
                };
                await coordinator.release(owner);
                await closePluginConnectionForOwner(owner, pluginConnections);
              }
            }
            return coordinator.run(
              { kind: 'core', handle: 'core' },
              undefined,
              () =>
                request.op === 'reset'
                  ? registry.reset(request.pluginId)
                  : registry.rearm(request.pluginId),
              signal,
              `core.plugin.${request.op}`,
            );
          }
          if (request.op === 'register-source') {
            const source = path.resolve(request.legacyPath);
            if (path.basename(source) !== 'private.db')
              throw Object.assign(
                new Error('trusted legacy source must end in private.db'),
                { code: 'PLUGIN_DB_LEGACY_PATH_INVALID' },
              );
            trustedPluginSources.set(request.pluginId, source);
            return coordinator.run(
              { kind: 'core', handle: 'core' },
              undefined,
              () =>
                registry.register({
                  pluginId: request.pluginId,
                  descriptor: request.descriptor,
                  legacyPath: source,
                }),
              signal,
              'core.plugin.register-source',
            );
          }
          if (request.op === 'register') {
            const legacyPath = trustedLegacyPath(request.pluginId);
            return coordinator.run(
              { kind: 'core', handle: 'core' },
              undefined,
              () =>
                registry.register({
                  pluginId: request.pluginId,
                  descriptor: request.descriptor,
                  legacyPath,
                }),
              signal,
              'core.plugin.register',
            );
          }
          if (request.op === 'prepare') {
            const prior = preparations.get(request.pluginId);
            if (prior) {
              await coordinator.run(
                { kind: 'core', handle: 'core' },
                undefined,
                () =>
                  registry.preparePluginStorage({
                    pluginId: request.pluginId,
                    descriptor: request.descriptor,
                  }),
                signal,
                'core.plugin.prepare',
              );
              return prior;
            }
            const task = (async () => {
              const metadata = await coordinator.run(
                { kind: 'core', handle: 'core' },
                undefined,
                () =>
                  registry.preparePluginStorage({
                    pluginId: request.pluginId,
                    descriptor: request.descriptor,
                  }),
                signal,
                'core.plugin.prepare',
              );
              // A reset tombstone is a deliberate import barrier. The host
              // may rearm this empty namespace explicitly, but a worker
              // restart must never copy a retained legacy private.db back in.
              if (
                metadata.state === 'active' ||
                metadata.state === 'tombstoned'
              )
                return metadata;
              const descriptor = await coordinator.run(
                { kind: 'core', handle: 'core' },
                undefined,
                () => registry.descriptor(request.pluginId),
                signal,
                'core.plugin.descriptor',
              );
              const legacyPath = trustedLegacyPath(request.pluginId);
              return importLegacyPluginStorage(
                registry,
                { pluginId: request.pluginId, descriptor, legacyPath },
                {
                  admit: (work) =>
                    coordinator.run(
                      { kind: 'core', handle: 'core' },
                      undefined,
                      work,
                      signal,
                      'core.plugin.import',
                    ),
                },
              ).then(() =>
                coordinator.run(
                  { kind: 'core', handle: 'core' },
                  undefined,
                  () => registry.diagnostics(request.pluginId),
                  signal,
                  'core.plugin.diagnostics',
                ),
              );
            })();
            preparations.set(request.pluginId, task);
            try {
              return await task;
            } finally {
              if (preparations.get(request.pluginId) === task)
                preparations.delete(request.pluginId);
            }
          }
          if (request.op === 'open') {
            if (request.owner.kind !== 'plugin')
              throw new Error('plugin owner required');
            const registration = await coordinator.run(
              { kind: 'core', handle: 'core' },
              undefined,
              () =>
                registry.open({
                  pluginId: request.pluginId,
                  owner: request.owner,
                }),
              signal,
              'core.plugin.open',
            );
            // Only a plugin with synced tables is ever refused by role. The
            // authorizer may not run SQL, so the gate is read before each
            // statement and the authorizer asks the cached answer.
            let gateReadOnly = false;
            const connection = await openPluginConnection(
              dbPath,
              registration.synced?.length
                ? {
                    ...registration,
                    readOnly: () => fenced || gateReadOnly,
                    beforeStatement: () => {
                      gateReadOnly = gateFrom(readGateSync(db._conn!));
                    },
                  }
                : registration,
            );
            pluginConnections.set(
              request.owner.handle ?? request.owner.extensionId,
              connection,
            );
            return { opened: true };
          }
          return pluginHandler(request, signal);
        },
      },
    );
    parentPort!.postMessage({ t: 'ready' });
  } catch (e) {
    parentPort!.postMessage({
      t: 'open-error',
      message: (e as Error).message ?? String(e),
    });
  }
})();
