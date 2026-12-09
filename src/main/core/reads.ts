/**
 * The foreground read plane: a read-only DB worker (Task 3) behind a thin
 * proxy, with the writer as the answer to every reader failure (spec §3.5).
 * `bootCore` opens it AFTER the writer's `openDbInWorker` resolved — the writer
 * migrates, readers never do.
 */
import type { Query } from '@shared/contracts';

import type { AppDb } from '../db/app-db';
import { openDbInWorker } from '../db/worker-client';
import {
  createReadProxy,
  createReadStats,
  withWriterFallback,
  type ReadCaller,
  type ReadMode,
  type ReadStats,
} from './store/read-proxy';
import { createSearchGuard } from './store/search-guard';

export const READ_CACHE_KIB = 8192;
/** SQLite's own default (-2000 KiB): weak hosts keep their memory. */
export const READ_CACHE_KIB_WEAK = 2048;

export const readCacheKiB = (weak: boolean): number =>
  weak ? READ_CACHE_KIB_WEAK : READ_CACHE_KIB;

export interface Reads {
  /** The foreground read path, attributed to caller 'other'. */
  reads: Query;
  readsFor(caller: ReadCaller): Query;
  stats: ReadStats;
  mode(): ReadMode;
  close(): Promise<void>;
}

export async function openReads(deps: {
  dbPath: string;
  workerFile: string;
  execArgv?: string[];
  writer: Query;
  weak: boolean;
  log(level: 'info' | 'warn' | 'error', msg: string): void;
  /** The store's one search-index repair (`repairSyncSearchIndex`). `bootCore`
   *  always passes it; without it a damaged index is never repaired from here. */
  repair?: () => Promise<'repaired' | 'skipped'>;
  /** The store's `searchIndexRepairState`. */
  repairState?: () => { running: boolean; lastRepairedAt: number | null };
  /** Tests only: the search guard's timer (returns its cancel function). */
  searchTimer?: (fn: () => void, ms: number) => () => void;
}): Promise<Reads> {
  const stats = createReadStats();
  let readDb: AppDb | null = null;
  let openError: string | undefined;
  try {
    readDb = await openDbInWorker(deps.dbPath, deps.workerFile, {
      role: 'read',
      cacheKiB: readCacheKiB(deps.weak),
      execArgv: deps.execArgv,
    });
  } catch (e) {
    openError = e instanceof Error ? e.message : String(e);
  }
  const opened = readDb;
  const guard = createSearchGuard({
    reader:
      opened?.setAside && opened.onWorkerRespawn
        ? {
            isOpen: () => opened.isOpen(),
            onWorkerRespawn: (l) => opened.onWorkerRespawn!(l),
            setAside: () => opened.setAside!(),
            isDead: () => opened.isDead?.() ?? false,
            onWorkerDead: (l) => opened.onWorkerDead?.(l) ?? (() => {}),
          }
        : null,
    repair: deps.repair ?? (async () => 'skipped'),
    repairState:
      deps.repairState ?? (() => ({ running: false, lastRepairedAt: null })),
    log: deps.log,
    now: () => Date.now(),
    setTimer:
      deps.searchTimer ??
      ((fn, ms) => {
        const t = setTimeout(fn, ms);
        t.unref();
        return () => clearTimeout(t);
      }),
  });
  const router = withWriterFallback({
    proxy: opened
      ? (caller) => guard.guardReader(createReadProxy(opened, stats, caller))
      : null,
    writer: guard.guardWriter(deps.writer),
    stats,
    log: deps.log,
    openError,
  });
  return {
    reads: guard.guardRoute(router.for('other')),
    readsFor: (caller) => guard.guardRoute(router.for(caller)),
    stats,
    mode: router.mode,
    close: async () => {
      guard.close();
      if (opened) await opened.close();
    },
  };
}
