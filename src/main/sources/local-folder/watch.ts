import fs from 'node:fs';
import path from 'node:path';

import chokidar from 'chokidar';

import { DEFAULT_EXCLUDE_GLOBS } from './exclude-globs';
import { decideLocalFile, isIngestible } from './ingestible';
import {
  isInsideMaildirTmp,
  isMaildirMessagePath,
  MAILDIR_DIRECTORIES,
  maildirDirectoryRole,
  maildirFileRole,
} from './maildir';
import {
  isNumbersIndexFile,
  isNumbersIndexSubpath,
  isNumbersPackage,
  isNumbersPath,
  numbersPackageAncestor,
} from './numbers-package';
import { isExcluded, type ExcludedDirs } from './scanner';

export type FileEvent =
  | { kind: 'add' | 'change'; absPath: string }
  | { kind: 'unlink'; absPath: string };

export type NumbersEvent = {
  kind: 'numbers';
  absPath: string;
  retireMembers?: true;
};

export type FsEvent =
  | FileEvent
  | NumbersEvent
  | { kind: 'maildir-unlinks'; absPaths: string[] }
  | { kind: 'maildir-layout'; absPath: string; removed: boolean };

const MAILDIR_UNLINK_WINDOW_MS = 25;
const MAX_MAILDIR_UNLINKS = 128;
const NUMBERS_REFRESH_WINDOW_MS = 50;
const MAX_PENDING_NUMBERS = 128;

function numbersRelativePath(parent: string, child: string): string {
  return path.relative(parent, child).split(path.sep).join('/');
}

/**
 * Symlink guard — the watcher's half of "watcher and scanner enumerate the
 * same set".
 *
 * The scanner walks with fast-glob's `followSymbolicLinks: false` + `onlyFiles`,
 * which drops EVERY symlink, to a directory or a file. chokidar does not have
 * an equivalent: its `followSymlinks: false` only makes it report the link
 * itself instead of its target — readdirp still descends through a symlinked
 * directory either way (measured: a self-referential link yields 17 phantom
 * adds with the option on and 32 with it off, the walk ending only when macOS
 * returns ELOOP). So the exclusion has to be ours.
 *
 * This is not hypothetical. A CrossOver bottle under a user's Documents root
 * symlinked `…/crossover/Documents` back to `~/Documents`; the watcher walked
 * the cycle and turned ~9.9k real files into 3.7M documents, each a distinct
 * `externalId` under a different nesting of the same loop. Reconcile then saw
 * millions of docs the scanner would never list again — which is how a
 * symlink became two out-of-memory crashes.
 *
 * `lstat` (never `stat`): the whole point is to see the link, not its target.
 * An unreadable/vanished path is ignored — chokidar will fail it anyway, and
 * this must never throw inside the matcher.
 */
export function isSymlink(absPath: string): boolean {
  try {
    return fs.lstatSync(absPath).isSymbolicLink();
  } catch {
    return false;
  }
}

/** The watcher's enumeration rules. Exported so the parity test can drive a
 *  real chokidar with the SAME object this ships — a test that restated the
 *  options would pass while the shipped ones drifted. `ignoreInitial` is NOT
 *  here: it is a startWatcher concern, and the parity check needs the initial
 *  walk it suppresses. The live watcher also handles Maildir boundaries. */
export const WATCH_ENUMERATION_OPTIONS: chokidar.WatchOptions = {
  ignored: [...DEFAULT_EXCLUDE_GLOBS, isSymlink],
  // Belt to the braces above: keeps chokidar from RESOLVING a link it somehow
  // still reaches. It is not sufficient on its own — see isSymlink.
  followSymlinks: false,
};

/**
 * The ongoing "delta" for local-folder: kiagent-ref has
 * `supportsDelta: false` and relies entirely on a chokidar watcher for live
 * updates (kiagent-ref instance.ts:86-105). One watcher covers every
 * configured root (chokidar takes an array of paths natively).
 *
 * The watcher only QUEUES events; `pull()` drains them (see its driving
 * loop) one at a time, alternating with container expansion steps. It is
 * started BEFORE the backfill/rescan: it runs with `ignoreInitial`, so one
 * started after a long expansion would miss everything changed meanwhile.
 * Events that arrive during the scan re-emit a file the scan may already
 * have emitted — harmless, the store's same-hash short-circuit absorbs it.
 */
export interface Watcher {
  /** The oldest queued event, or undefined. */
  take(): FsEvent | undefined;
  /** Resolves on the next event, after `ms` (when given), or on abort. */
  wait(ms?: number): Promise<void>;
  close(): Promise<void>;
}

/** Recovery cadence for a file Windows reported busy (see the 'error'
 *  handler): probe every `ms`, at most `max` probes per path over the
 *  watcher's life. The seams are for tests. */
export interface BusyRecheck {
  ms: number;
  max: number;
  /** false only when the file is observably free (default:
   *  heldByAnotherProgram). */
  locked?(absPath: string): boolean;
  stat?(absPath: string): { size: number };
}
const BUSY_RECHECK: BusyRecheck = { ms: 2000, max: 90 };

/** A sharing-conflict probe: opening for writing fails with EBUSY while a
 *  writer that denies write-sharing (Explorer's copy, most downloaders)
 *  holds the file. It cannot see a writer that shares writes, so callers
 *  also wait for the size to hold still. Any failure (EBUSY, a read-only
 *  file's EPERM/EACCES) is "not known to be free". Opening r+ writes
 *  nothing. */
export function heldByAnotherProgram(absPath: string): boolean {
  let fd: number | undefined;
  try {
    fd = fs.openSync(absPath, 'r+');
    return false;
  } catch {
    return true;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function startWatcher(
  rootPaths: string[],
  signal: AbortSignal,
  // eslint-disable-next-line default-param-last -- public signature: callers pass positionally, so the order cannot change
  busy: BusyRecheck = BUSY_RECHECK,
  /** The shared subtrees, read on every path (they can change while the
   *  watcher runs): another source owns what lies under them. */
  excluded?: () => ExcludedDirs,
): Watcher {
  // Keep the normal scratch suffix exclusions except for opaque delivery
  // names in real Maildirs. The event gate below also ignores their tmp tree.
  const suffixGlobs = DEFAULT_EXCLUDE_GLOBS.filter((g) => g.startsWith('**/*'));
  const hasScratchSuffix = (p: string): boolean =>
    suffixGlobs.some((g) => p.endsWith(g.slice('**/*'.length)));
  // Populate during chokidar's initial walk too. Removal notifications may
  // arrive after the package's index and directory have both disappeared.
  const knownPackages = new Set<string>();
  const ordinaryNumbersDirs = new Set<string>();
  const retireNumbersMembers = new Set<string>();
  const rememberPackage = (p: string): boolean => {
    if (!isNumbersPackage(p)) return false;
    knownPackages.add(p);
    if (ordinaryNumbersDirs.delete(p)) retireNumbersMembers.add(p);
    return true;
  };
  const isSharedDirectory = (p: string, stats?: fs.Stats): boolean => {
    if (!isExcluded(p, excluded?.())) return false;
    if (process.platform === 'win32') return true;
    // Chokidar 3's glob matcher normalizes function predicates' paths too.
    // On POSIX, only prune when the supplied stat identifies that directory.
    // Events also check ownership using their original native paths.
    if (!stats?.isDirectory()) return false;
    try {
      const native = fs.lstatSync(p, { throwIfNoEntry: false });
      return native?.dev === stats.dev && native.ino === stats.ino;
    } catch {
      return false;
    }
  };
  const watcher = chokidar.watch(rootPaths, {
    ...WATCH_ENUMERATION_OPTIONS,
    ignored: [
      ...DEFAULT_EXCLUDE_GLOBS.filter((g) => !suffixGlobs.includes(g)),
      isSymlink,
      (p: string, stats?: fs.Stats) =>
        hasScratchSuffix(p) &&
        (stats?.isDirectory() || !isMaildirMessagePath(p)),
      // Observe the scratch directory itself: it can complete a Maildir.
      // Nothing below it can be delivered mail.
      (p: string) => isInsideMaildirTmp(path.dirname(p)),
      isSharedDirectory,
      (p: string, stats?: fs.Stats) => {
        const workbook = numbersPackageAncestor(p, rememberPackage);
        if (
          !workbook &&
          stats?.isDirectory() &&
          isNumbersPath(p) &&
          !rememberPackage(p)
        )
          ordinaryNumbersDirs.add(p);
        if (!workbook) return false;
        const relative = numbersRelativePath(workbook, p);
        return (
          !isNumbersIndexSubpath(relative) ||
          (stats?.isFile() === true && !isNumbersIndexFile(relative))
        );
      },
    ],
    ignoreInitial: true,
  });
  const queue: FsEvent[] = [];
  const pendingUnlinks = new Set<string>();
  let unlinkTimer: ReturnType<typeof setTimeout> | undefined;
  const pendingNumbers = new Set<string>();
  const queuedNumbers = new Set<string>();
  let numbersTimer: ReturnType<typeof setTimeout> | undefined;
  let wake: (() => void) | null = null;
  const fire = (): void => {
    const w = wake;
    wake = null;
    w?.();
  };
  const clearUnlinkTimer = (): void => {
    clearTimeout(unlinkTimer);
    unlinkTimer = undefined;
  };
  const flushUnlinks = (): void => {
    clearUnlinkTimer();
    queue.push({ kind: 'maildir-unlinks', absPaths: [...pendingUnlinks] });
    pendingUnlinks.clear();
    fire();
  };
  const flushNumbers = (): void => {
    clearTimeout(numbersTimer);
    numbersTimer = undefined;
    for (const absPath of pendingNumbers) {
      queuedNumbers.add(absPath);
      queue.push({ kind: 'numbers', absPath });
    }
    pendingNumbers.clear();
    fire();
  };
  const refreshNumbers = (absPath: string): void => {
    if (
      signal.aborted ||
      isExcluded(absPath, excluded?.()) ||
      queuedNumbers.has(absPath) ||
      isInsideMaildirTmp(absPath)
    )
      return;
    pendingNumbers.add(absPath);
    if (pendingNumbers.size >= MAX_PENDING_NUMBERS) flushNumbers();
    else numbersTimer ??= setTimeout(flushNumbers, NUMBERS_REFRESH_WINDOW_MS);
  };
  const onAbort = (): void => {
    clearUnlinkTimer();
    pendingUnlinks.clear();
    clearTimeout(numbersTimer);
    pendingNumbers.clear();
    queuedNumbers.clear();
    knownPackages.clear();
    ordinaryNumbersDirs.clear();
    retireNumbersMembers.clear();
    fire();
  };
  // The type allowlist is applied HERE, at the event, not in chokidar's
  // `ignored`: `ignored` is consulted for directories too, and a directory has
  // no ingestible extension — putting it there would prune the entire tree on
  // the first subdirectory. `isSymlink` can live in `ignored` precisely
  // because pruning a symlinked directory is the intent.
  //
  // `unlink` is filtered on the same rule: emitting a deletion for a file that
  // was never ingested would ask the store to archive a document that does not
  // exist. Filtering all three keeps the watcher's view of the tree identical
  // to the scanner's (`walkPaths`), which is the invariant reconcile depends on.
  const onEvent = (kind: FileEvent['kind']) => (p: string) => {
    // chokidar's `ignored` is not asked again for a folder already watched.
    if (signal.aborted || isExcluded(p, excluded?.())) return;
    const workbook = numbersPackageAncestor(p, (candidate) => {
      if (rememberPackage(candidate)) return true;
      if (kind !== 'unlink') ordinaryNumbersDirs.add(candidate);
      return (
        kind === 'unlink' &&
        knownPackages.has(candidate) &&
        isNumbersIndexFile(numbersRelativePath(candidate, p))
      );
    });
    if (workbook) {
      if (isNumbersIndexFile(numbersRelativePath(workbook, p)))
        refreshNumbers(workbook);
      return;
    }
    // A removed mailbox no longer matches the layout. Keep lexical cur/new
    // unlinks and let a short window collect enough to share a directory
    // pass. Non-unlink events still wake the consumer immediately.
    if (kind === 'unlink' && isMaildirMessagePath(p)) {
      pendingUnlinks.add(p);
      if (pendingUnlinks.size >= MAX_MAILDIR_UNLINKS) flushUnlinks();
      else unlinkTimer ??= setTimeout(flushUnlinks, MAILDIR_UNLINK_WINDOW_MS);
      return;
    }
    // A Thunderbird mailbox is admitted by its `.msf` sibling. If the
    // mailbox was written first, its own event was filtered; the index's
    // arrival is what admits it.
    const maildir = maildirFileRole(p);
    if (!maildir && isNumbersPath(p)) {
      refreshNumbers(p);
      return;
    }
    if (kind !== 'unlink' && maildir !== 'message' && hasScratchSuffix(p))
      return;
    if (!maildir && kind === 'add' && p.endsWith('.msf')) {
      const mailbox = p.slice(0, -'.msf'.length);
      if (
        !path.extname(mailbox) &&
        fs.existsSync(mailbox) &&
        isIngestible(mailbox)
      )
        queue.push({ kind: 'add', absPath: mailbox });
    }
    if (decideLocalFile(p, undefined, maildir).kind === 'index')
      queue.push({ kind, absPath: p });
    fire();
  };
  watcher.on('add', onEvent('add'));
  watcher.on('change', onEvent('change'));
  watcher.on('unlink', onEvent('unlink'));
  const onDirectory =
    (kind: 'add' | 'unlink') =>
    (p: string): void => {
      if (isExcluded(p, excluded?.())) return;
      const workbook = numbersPackageAncestor(
        p,
        (candidate) =>
          rememberPackage(candidate) ||
          (kind === 'unlink' &&
            knownPackages.has(candidate) &&
            isNumbersIndexSubpath(numbersRelativePath(candidate, p))),
      );
      if (workbook) {
        if (isNumbersIndexSubpath(numbersRelativePath(workbook, p)))
          refreshNumbers(workbook);
      } else if (kind === 'unlink') {
        ordinaryNumbersDirs.delete(p);
        if (knownPackages.delete(p)) refreshNumbers(p);
      } else if (isNumbersPath(p)) {
        if (rememberPackage(p)) refreshNumbers(p);
        else ordinaryNumbersDirs.add(p);
      }
      if (
        !workbook &&
        MAILDIR_DIRECTORIES.some((name) => name === path.basename(p)) &&
        (kind === 'unlink' || maildirDirectoryRole(p)) &&
        !isInsideMaildirTmp(path.dirname(p))
      ) {
        queue.push({
          kind: 'maildir-layout',
          absPath: path.dirname(p),
          removed: kind === 'unlink',
        });
        fire();
      }
    };
  watcher.on('addDir', onDirectory('add'));
  watcher.on('unlinkDir', onDirectory('unlink'));
  // Windows refuses fs.watch on a file another program still has open
  // (EBUSY; EPERM for some locks) — a copy, a download, an scp in flight.
  // chokidar reports that as an 'error' event; with no listener the emit
  // THROWS out of its add path, so the file's 'add' was never emitted and
  // the throw surfaced as an unhandled rejection. Listening lets chokidar go
  // on and emit 'add' (the file may still be mid-write), but it leaves the
  // file without a native watch, so later edits would go unseen.
  //
  // Recovery, one chain per path: probe until two successful stats agree
  // and the file is observably free, then re-watch it (unwatch + add
  // rebuilds chokidar's fs.watch) and queue one 'change' so the finished
  // content replaces a partial read. If the re-watch hits EBUSY again (the
  // writer reopened it) a new chain starts, but the probe budget is per path
  // for the watcher's life: once spent, the file gets one last re-watch +
  // 'change' and its later busy errors are ignored — a file held forever
  // (Outlook keeps its .pst open) cannot loop. A vanished file ends its
  // chain; a failed stat is "unknown", never "stable". Other errors
  // (ENOSPC, …) have nothing to retry; the next rescan reconciles.
  const locked = busy.locked ?? heldByAnotherProgram;
  const statOf = busy.stat ?? ((p: string) => fs.statSync(p));
  const recovering = new Map<string, ReturnType<typeof setTimeout>>();
  const spent = new Map<string, number>(); // probes used, per path
  const settle = (p: string): void => {
    recovering.delete(p);
    watcher.unwatch(p);
    watcher.add(p);
    onEvent('change')(p);
  };
  const probe = (p: string, lastSize: number): void => {
    recovering.set(
      p,
      setTimeout(() => {
        if (signal.aborted) return;
        const used = (spent.get(p) ?? 0) + 1;
        spent.set(p, used);
        let size = -1; // unknown
        try {
          size = statOf(p).size;
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            recovering.delete(p); // gone: its unlink event covers it
            return;
          }
        }
        const stable = size >= 0 && size === lastSize;
        if (used >= busy.max || (stable && !locked(p))) settle(p);
        else probe(p, size);
      }, busy.ms),
    );
  };
  watcher.on('error', (err: unknown) => {
    const e = err as NodeJS.ErrnoException;
    if (
      (e?.code === 'EBUSY' || e?.code === 'EPERM') &&
      typeof e.path === 'string' &&
      !recovering.has(e.path) &&
      (spent.get(e.path) ?? 0) < busy.max
    ) {
      const workbook = numbersPackageAncestor(e.path, rememberPackage);
      if (
        workbook
          ? isNumbersIndexFile(numbersRelativePath(workbook, e.path))
          : decideLocalFile(e.path, undefined, maildirFileRole(e.path)).kind ===
            'index'
      )
        probe(e.path, -1);
    }
  });
  signal.addEventListener('abort', onAbort, { once: true });

  return {
    take: () => {
      const event = queue.shift();
      if (event?.kind !== 'numbers') return event;
      queuedNumbers.delete(event.absPath);
      if (retireNumbersMembers.delete(event.absPath))
        return { ...event, retireMembers: true };
      return event;
    },
    wait: (ms) =>
      queue.length > 0 || signal.aborted
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            const timer =
              ms === undefined ? undefined : setTimeout(fire, Math.max(0, ms));
            wake = () => {
              if (timer) clearTimeout(timer);
              resolve();
            };
          }),
    close: async () => {
      signal.removeEventListener('abort', onAbort);
      recovering.forEach(clearTimeout);
      recovering.clear();
      onAbort();
      await watcher.close();
    },
  };
}
