import fs from 'node:fs';
import path from 'node:path';

import { decideFileIndexing } from '@shared/file-indexability';
import {
  caseInsensitiveLocalPaths,
  isWithinLocalPath,
} from '@main/local-paths';

import { DEFAULT_EXCLUDE_GLOBS } from './exclude-globs';
import { fileCreatedIso } from './file-date';
import {
  containerKindOf,
  type ContainerKind,
} from '../../core/converter/containers/types';
import { decideLocalFile, localCandidate } from './ingestible';
import {
  maildirDirectoryRole,
  maildirTmpDirectory,
  maildirExternalId,
  type MaildirRole,
} from './maildir';
import { resolvePathMime } from './mime';
import {
  inspectNumbersPackage,
  isNumbersPackage,
  numbersPackageAncestor,
  readNumbersPackage,
  type NumbersPackage,
} from './numbers-package';
import type { LocalFileItem } from './to-document';

/** The container kind of a local path the policy routes to `container`,
 *  else null. */
export function containerOf(
  absPath: string,
  maildir: MaildirRole = null,
): ContainerKind | null {
  if (maildir) return null;
  const candidate = localCandidate(absPath);
  const d = decideFileIndexing(candidate);
  if (d.kind !== 'index' || d.pipeline !== 'container') return null;
  return containerKindOf(candidate.filename, candidate.mime ?? '');
}

/** `buildItem`'s answer for a container file: no document and no read —
 *  the source records it for expansion instead. */
export interface ContainerMarker {
  container: ContainerKind;
}

/** ~50 files per yielded Batch — matches the porting brief's chunk size. */
export const BATCH_SIZE = 50;

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size)
    out.push(items.slice(i, i + size));
  return out;
}

/** Absolute directory paths this source must leave alone (the shared
 *  folders: another source owns their files). */
export type ExcludedDirs = readonly string[];

/** THE predicate for the shared subtrees: the walk (it does not descend), the
 *  watcher's `ignored`, the event batch filter and `fetchBytes` all ask it.
 *  True for a path that is one of `dirs` or lies anywhere under one. */
export function isExcluded(
  abs: string,
  dirs: ExcludedDirs | undefined,
): boolean {
  return (
    dirs?.some((dir) =>
      isWithinLocalPath(abs, dir, caseInsensitiveLocalPaths),
    ) ?? false
  );
}

/** Set by a walk that skipped a directory it could not read (or that
 *  vanished mid-read): its listing is not proof that something is gone. */
export interface WalkTrouble {
  incomplete: boolean;
}

function noteTrouble(trouble: WalkTrouble | undefined, e: unknown): void {
  if (trouble && (e as NodeJS.ErrnoException)?.code !== 'ENOENT')
    trouble.incomplete = true;
}

export interface ScannedEntry {
  absPath: string;
  stats: fs.Stats;
  maildir?: MaildirRole;
  numbers?: NumbersPackage;
  legacyNumbersMember?: boolean;
}

/**
 * A count-only chunk of `BATCH_SIZE` entries can still hold up to
 * `BATCH_SIZE * MAX_LOCAL_BINARY_BYTES` (~1 GiB, `@shared/file-indexability`)
 * of file bytes at once if every entry happens to be a near-cap
 * `converter`-pipeline file — the whole batch is built (bytes attached) and
 * held before it's yielded, so bounding read *concurrency* alone wouldn't
 * help. This is the second, byte-budget cap `chunkBySize` enforces alongside
 * `BATCH_SIZE`. Sized well above what an ordinary batch of ~50 everyday files
 * would cost, while keeping the worst case a small, predictable fraction of
 * memory rather than unbounded.
 */
export const MAX_BATCH_READ_BYTES = 64 * 1024 * 1024; // 64 MiB

/**
 * Bytes `buildItem` will actually read off disk for one entry — mirrors
 * `decideLocalFile`'s routing so the chunker's byte budget lines up exactly
 * with real read cost. Only EAGER `inline-text` and `converter` entries read
 * bytes (see `buildItem`); `deferred`/`none` rows and `vision`/`audio` commit
 * metadata-only, and an `ignore`d entry costs 0 too (defensive — it should
 * never reach here, since `walkRoot` already filters those out).
 */
export function entryReadCost(entry: ScannedEntry): number {
  if (entry.legacyNumbersMember) return 0;
  const size = entry.numbers?.readCost ?? entry.stats.size;
  const decision = decideLocalFile(entry.absPath, size, entry.maildir);
  if (decision.kind !== 'index' || decision.bytes !== 'eager') return 0;
  return decision.pipeline === 'inline-text' ||
    decision.pipeline === 'converter'
    ? size
    : 0;
}

/**
 * Greedy size-aware batching over a stream: closes the current batch before
 * adding an item that would push it past `maxCount` entries or `maxBytes` of
 * total cost. An item whose own cost already exceeds `maxBytes` still gets a
 * batch of exactly one — never dropped, just isolated so it doesn't inflate
 * whatever batch it would otherwise have landed in. Pulls from `items` only
 * as far as the batch it is filling.
 */
export async function* chunkBySize<T>(
  items: AsyncIterable<T>,
  maxCount: number,
  maxBytes: number,
  costOf: (item: T) => number,
): AsyncGenerator<T[]> {
  let batch: T[] = [];
  let batchBytes = 0;
  for await (const item of items) {
    const cost = costOf(item);
    if (
      batch.length > 0 &&
      (batch.length >= maxCount || batchBytes + cost > maxBytes)
    ) {
      yield batch;
      batch = [];
      batchBytes = 0;
    }
    batch.push(item);
    batchBytes += cost;
  }
  if (batch.length > 0) yield batch;
}

/**
 * DEFAULT_EXCLUDE_GLOBS as the walk applies them — the list itself stays the
 * one source of truth (the watcher hands it to chokidar verbatim). The rules
 * are fast-glob's, which this source used to walk with. Every glob is `**`
 * followed by one of three tails: `/NAME/**` skips a directory and everything
 * below it; `/NAME` skips a file or a directory of that name; `/*SUFFIX`
 * skips a file only (fast-glob descends into a directory called `x.tmp`).
 * Any other shape throws at load, so a new glob cannot silently stop
 * applying.
 */
function excludeRules(globs: readonly string[]) {
  const subtrees = new Set<string>();
  const names = new Set<string>();
  const suffixes: string[] = [];
  for (const glob of globs) {
    const m = /^\*\*\/(?:([^*/]+)\/\*\*|([^*/]+)|\*([^*/]+))$/.exec(glob);
    if (!m) throw new Error(`local-folder: unsupported exclude glob "${glob}"`);
    if (m[1]) subtrees.add(m[1]);
    else if (m[2]) names.add(m[2]);
    else suffixes.push(m[3]);
  }
  return {
    dir: (name: string) => subtrees.has(name) || names.has(name),
    file: (name: string, opaque = false) =>
      names.has(name) ||
      (!opaque && suffixes.some((suffix) => name.endsWith(suffix))),
  };
}

const EXCLUDED = excludeRules(DEFAULT_EXCLUDE_GLOBS);

/** A dirent whose type the filesystem did not report (DT_UNKNOWN, e.g. some
 *  network and FUSE mounts): every predicate is false. */
function typeUnknown(d: fs.Dirent): boolean {
  return !(
    d.isFile() ||
    d.isDirectory() ||
    d.isSymbolicLink() ||
    d.isFIFO() ||
    d.isSocket() ||
    d.isCharacterDevice() ||
    d.isBlockDevice()
  );
}

interface ScanMode {
  mirror?: boolean;
  recoverMaildir?: boolean;
  recoverNumbers?: boolean;
  onMaildir?: (mailbox: string) => void;
  directFilesOnly?: boolean;
}
type WalkedPath = {
  absPath: string;
  maildir: MaildirRole;
  packageDir?: true;
  legacyNumbersMember?: boolean;
};

/**
 * Every path under `rootPath` that could be a document, depth-first and
 * pulled one at a time: the only state is the open directory handles along
 * the current path (`opendir` reads a directory a few entries at a time), so
 * memory grows with the tree's DEPTH, never its size, and nothing is read
 * ahead of the consumer. This is why the walk is not fast-glob: its stream
 * ignores backpressure and queues the whole remaining tree as soon as the
 * consumer slows down (29,999 of 30,000 entries, measured).
 *
 * Kept from the fast-glob walk it replaces (`dot: true`, `onlyFiles`,
 * `followSymbolicLinks: false`, `suppressErrors`): dotfiles are walked —
 * DEFAULT_EXCLUDE_GLOBS keeps junk out, not a dotfile ban; every symlink is
 * skipped, to a file or a directory (watch.ts's `isSymlink` says why that
 * matters); anything that is not a regular file is skipped; an unreadable or
 * vanished directory is skipped silently. Paths on Windows keep fast-glob's
 * forward slashes: `metadata.absPath` and `url` feed the content hash, and a
 * spelling change would rewrite every document once.
 *
 * Only the path and layout gate applies here. `scanRoot` applies the file
 * size limit once it has stats.
 */
async function* scanPaths(
  rootPath: string,
  trouble: WalkTrouble | undefined,
  excluded: ExcludedDirs | undefined,
  mode: ScanMode,
): AsyncGenerator<WalkedPath> {
  // A root that is, or lies inside, an excluded folder lists nothing.
  if (isExcluded(rootPath, excluded)) return;
  const root = path.resolve(rootPath);
  const tmp = mode.mirror ? null : maildirTmpDirectory(root);
  const inTemporary = tmp !== null;
  if (tmp) mode.onMaildir?.(path.dirname(tmp));
  if (inTemporary && !mode.recoverMaildir) return;
  let rootInsidePackage = false;
  if (!mode.mirror) {
    const ancestor = numbersPackageAncestor(root);
    const rootIsPackage = !ancestor && isNumbersPackage(root);
    if (rootIsPackage && decideLocalFile(root).kind === 'index')
      yield {
        absPath: toAbsPosix(root),
        maildir: inTemporary ? 'temporary' : null,
        packageDir: true,
      };
    rootInsidePackage = Boolean(ancestor) || rootIsPackage;
    if (rootInsidePackage && !mode.recoverNumbers) return;
  }
  const open: Array<{
    dir: fs.Dir;
    maildir: MaildirRole;
    legacyNumbersMember: boolean;
  }> = [];
  const descend = async (
    dir: string,
    temporary: boolean,
    legacyNumbersMember: boolean,
  ): Promise<void> => {
    const maildir = mode.mirror
      ? null
      : temporary
        ? 'temporary'
        : maildirDirectoryRole(dir);
    if (maildir && !temporary && !legacyNumbersMember)
      mode.onMaildir?.(path.dirname(dir));
    if (maildir === 'temporary' && !mode.recoverMaildir) return;
    try {
      open.push({
        dir: await fs.promises.opendir(dir),
        maildir,
        legacyNumbersMember,
      });
    } catch {
      // unreadable or vanished — skipped, as suppressErrors did
      if (trouble) trouble.incomplete = true;
    }
  };
  await descend(root, inTemporary, rootInsidePackage);
  try {
    while (open.length > 0) {
      const { dir, maildir, legacyNumbersMember } = open[open.length - 1];
      let dirent: fs.Dirent | null;
      try {
        // eslint-disable-next-line no-await-in-loop
        dirent = await dir.read();
      } catch {
        dirent = null; // the directory went away mid-read
        if (trouble) trouble.incomplete = true;
      }
      if (dirent === null) {
        open.pop();
        // eslint-disable-next-line no-await-in-loop
        await dir.close().catch(() => {});
        continue;
      }
      const absPath = path.join(dir.path, dirent.name);
      let isDir = dirent.isDirectory();
      let isFile = dirent.isFile();
      if (typeUnknown(dirent)) {
        // eslint-disable-next-line no-await-in-loop
        const st = await fs.promises.lstat(absPath).catch((e) => {
          // Not gone but unstat-able (EACCES…): possibly a directory whose
          // subtree is unseen.
          noteTrouble(trouble, e);
          return null;
        });
        isDir = st?.isDirectory() ?? false;
        isFile = st?.isFile() ?? false;
      }
      if (isDir) {
        if (
          mode.directFilesOnly ||
          EXCLUDED.dir(dirent.name) ||
          isExcluded(absPath, excluded)
        )
          continue;
        if (!mode.mirror && !legacyNumbersMember && isNumbersPackage(absPath)) {
          if (decideLocalFile(absPath).kind === 'index')
            yield {
              absPath: toAbsPosix(absPath),
              maildir: maildir === 'temporary' ? maildir : null,
              packageDir: true,
            };
          if (mode.recoverNumbers)
            await descend(absPath, maildir === 'temporary', true);
        } else {
          await descend(absPath, maildir === 'temporary', legacyNumbersMember);
        }
      } else if (
        isFile &&
        !EXCLUDED.file(dirent.name, maildir === 'message') &&
        decideLocalFile(
          absPath,
          undefined,
          maildir === 'temporary' ? null : maildir,
        ).kind === 'index' &&
        !isExcluded(absPath, excluded)
      ) {
        yield {
          absPath: path.sep === '/' ? absPath : toAbsPosix(absPath),
          maildir,
          ...(legacyNumbersMember ? { legacyNumbersMember: true } : {}),
        };
      }
    }
  } finally {
    // The consumer stopped early (abort, error): release what is still open.
    await Promise.allSettled(open.map(({ dir }) => dir.close()));
  }
}

export async function* walkPaths(
  rootPath: string,
  trouble?: WalkTrouble,
  excluded?: ExcludedDirs,
): AsyncGenerator<string> {
  for await (const { absPath } of scanPaths(rootPath, trouble, excluded, {}))
    yield absPath;
}

/**
 * Every indexable file under `rootPath`, with its stats, in the path walk's
 * order and just as lazily. `lstat` (the link, never its target — the walk
 * already skipped links; a path swapped for one since is dropped) supplies
 * size/mtime/ctime/birthtime for the SIZE-aware `decideLocalFile` check, so a
 * file whose extension passes but whose real on-disk size is over its
 * pipeline's cap (including the outer edge of the local PDF ladder) never
 * enters the listing at all. Sync, reconcile and `countFiles` all enumerate
 * through here, so the preview count can never drift from what a folder
 * would actually index.
 */
async function* scanRoot(
  rootPath: string,
  trouble: WalkTrouble | undefined,
  excluded: ExcludedDirs | undefined,
  mode: ScanMode,
): AsyncGenerator<ScannedEntry> {
  for await (const {
    absPath,
    maildir,
    packageDir,
    legacyNumbersMember,
  } of scanPaths(rootPath, trouble, excluded, mode)) {
    let stats: fs.Stats;
    try {
      // eslint-disable-next-line no-await-in-loop
      stats = await fs.promises.lstat(absPath);
      if (packageDir && stats.isDirectory()) {
        if (maildir === 'temporary') {
          yield { absPath, stats, maildir };
          continue;
        }
        const numbers = await inspectNumbersPackage(
          absPath,
          stats,
          (candidate) => isExcluded(candidate, excluded),
        );
        if (numbers) yield { absPath, stats, numbers };
        continue;
      }
    } catch (e) {
      // Vanished since the directory was read — or unstat-able (a directory
      // listable but not searchable), which hides the file.
      noteTrouble(trouble, e);
      continue;
    }
    const policyRole = maildir === 'temporary' ? null : maildir;
    if (
      stats.isFile() &&
      decideLocalFile(absPath, stats.size, policyRole).kind === 'index'
    )
      yield {
        absPath,
        stats,
        ...(maildir ? { maildir } : {}),
        ...(legacyNumbersMember ? { legacyNumbersMember: true } : {}),
      };
  }
}

export function walkRoot(
  rootPath: string,
  trouble?: WalkTrouble,
  excluded?: ExcludedDirs,
  options?: Omit<ScanMode, 'mirror'>,
): AsyncGenerator<ScannedEntry> {
  return scanRoot(rootPath, trouble, excluded, options ?? {});
}

/** The shared leader treats each legacy eligible entry as a physical file.
 * Local package and Maildir boundaries do not apply to peer file transfer. */
export function walkMirrorRoot(
  rootPath: string,
  trouble: WalkTrouble,
): AsyncGenerator<ScannedEntry> {
  return scanRoot(rootPath, trouble, undefined, { mirror: true });
}

export interface FileCount {
  count: number;
  capped: boolean;
}

/**
 * Recursive file count for the folder-picker preview, through `walkRoot` —
 * the enumeration sync uses, size-aware gate included — so the number shown
 * is the number of documents adding this folder would index. Caps at `cap`
 * and stops the walk early (capped: true). Never throws — unreadable or
 * nonexistent roots count as 0.
 */
export async function countFiles(
  rootPath: string,
  cap = 50_000,
): Promise<FileCount> {
  let count = 0;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  for await (const _entry of walkRoot(rootPath)) {
    count += 1;
    if (count >= cap) return { count, capped: true };
  }
  return { count, capped: false };
}

/** ABSOLUTE posix-style path — this IS the document's `externalId` (see
 *  to-document.ts). Collision-free across multiple configured roots, unlike
 *  the single-root scheme's root-relative path. `watch.ts`'s deletion events
 *  must use this exact same formula. */
export function toAbsPosix(absPath: string): string {
  return absPath.split(path.sep).join('/');
}

/**
 * Build a pull() Item for one file, or `null` if it turns out this file
 * produces no document at all. Reads bytes HERE — the only place in this
 * Source allowed fs access for content — so `toDocument` stays pure/sync.
 *
 * Routes on `decideLocalFile`'s pipeline (size-aware — the same decision
 * `walkRoot` already applied at enumeration, recomputed here because a
 * watcher event calls this directly without going through `walkRoot`):
 *  - `container` → a `ContainerMarker` (see expansion.ts); nothing read.
 *  - `ignore` → `null`. `unsupported` and `too-large` are no longer document
 *    outcomes — a file this policy rejects produces no row at all, not a
 *    metadata-only one.
 *  - `inline-text` → decoded inline as markdown, no engine conversion
 *    needed.
 *  - `converter` → raw bytes carried on the item for `toDocument` to attach
 *    as `DocumentInput.binary`; the ENGINE's converter does the extraction.
 *  - `vision` / `audio` → metadata-only (no eager markdown/binary): every
 *    image/audio/video candidate commits this way, with the vision/audio
 *    WORKER pulling bytes back later through `fetchBytes`.
 *  - `bytes: 'deferred'` → metadata-only: a document over the read-eagerly
 *    cap (a 20-100 MiB PDF) that the convert worker fetches later.
 *  - `bytes: 'none'` → metadata-only, and nothing ever fetches it: the row
 *    exists so the file is findable by name.
 *  - unreadable (vanished between listing and read) or NUL-byte-containing
 *    "text" (an extension that lied — see below) → `null`, same as `ignore`.
 *    A file that passed the cheap metadata gate but failed this final
 *    read/sniff must not leave a stale row behind; callers are responsible
 *    for archiving any prior document at this path when they get `null`
 *    back (see `local-folder-source.ts`'s backfill/incremental map sites and
 *    `watch.ts`'s add/change handling).
 *
 * Bytes are read EAGERLY here (not deferred to the engine's converter, the
 * way kiagent-ref's shared Converter did it) because this Source's
 * `toDocument` must stay pure/synchronous — a cap-bounded read in `pull()`
 * is the only place left to do it.
 *
 * `stats` is passed in (rather than re-stat'd here) so callers that already
 * have it from a directory walk or an fs-watch event don't pay for it twice.
 */
export async function buildItem(
  absPath: string,
  stats: fs.Stats,
  maildir?: MaildirRole,
  numbers?: NumbersPackage,
): Promise<LocalFileItem | ContainerMarker | null> {
  const size = numbers?.size ?? stats.size;
  const decision = decideLocalFile(absPath, numbers?.readCost ?? size, maildir);
  if (decision.kind === 'ignore') return null;
  if (decision.pipeline === 'container') {
    const kind = containerOf(absPath);
    return kind ? { container: kind } : null;
  }

  const externalId =
    maildir === 'message' ? maildirExternalId(absPath) : toAbsPosix(absPath);
  const ext =
    maildir === 'message'
      ? 'eml'
      : path.extname(absPath).slice(1).toLowerCase();
  const mt =
    maildir === 'message' ? 'message/rfc822' : resolvePathMime(absPath);
  const mtimeIso = numbers
    ? new Date(numbers.mtimeMs).toISOString()
    : stats.mtime.toISOString();
  const createdIso = fileCreatedIso(stats);

  let markdownText: string | null = null;
  let binary: LocalFileItem['binary'] = null;

  try {
    if (decision.bytes === 'eager' && decision.pipeline === 'inline-text') {
      const bytes = await fs.promises.readFile(absPath);
      // The text extension set routes by extension, and an extension can
      // lie: `.ts` is TypeScript almost always and an MPEG transport stream
      // occasionally. A NUL byte means this is not text, whatever it is
      // called — decoding it would push megabytes of mojibake into markdown
      // and the search index. No document is the honest answer.
      if (bytes.includes(0)) return null;
      markdownText = bytes.toString('utf-8');
    } else if (
      decision.bytes === 'eager' &&
      decision.pipeline === 'converter'
    ) {
      const bytes = numbers
        ? await readNumbersPackage(absPath, numbers)
        : await fs.promises.readFile(absPath);
      binary = {
        bytes: new Uint8Array(bytes),
        mime: mt,
        filename:
          maildir === 'message' ? 'message.eml' : path.basename(absPath),
      };
    }
    // deferred / none / vision / audio: metadata-only pending candidate,
    // no eager read.
  } catch {
    // Vanished or unreadable between listing and read — no document rather
    // than a metadata-only fallback (see the doc comment above).
    return null;
  }

  return {
    absPath,
    externalId,
    size,
    mtimeIso,
    createdIso,
    ext,
    mime: mt,
    ...(maildir === 'message' ? { maildir: true } : {}),
    markdownText,
    binary,
  };
}
