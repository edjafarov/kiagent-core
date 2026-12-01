/**
 * @jest-environment node
 *
 * Real fs walks and chokidar watchers, which jsdom (the project's default
 * jest testEnvironment) cannot host — same fix as
 * src/main/core/mcp/__tests__/server.test.ts.
 */
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import JSZip from 'jszip';

import type {
  Account,
  AuthChannel,
  DocumentInput,
  FolderPickerSpec,
  FolderRootSelection,
  FolderSelectionChannel,
  Session,
} from '@shared/contracts';
import {
  FILE_POLICY_VERSION,
  MAX_LOCAL_AUDIO_BYTES,
  MAX_LOCAL_BINARY_BYTES,
} from '@shared/file-indexability';

import { parse } from '../../../core/converter/parsers';
import { createConverter } from '../../../core/engine/convert';
import {
  BATCH_SIZE,
  buildItem,
  chunk,
  countFiles as countLocalFiles,
  walkMirrorRoot,
} from '../scanner';
import {
  connect,
  createLocalFolderSource,
  fetchBytes,
  localFolderSource,
  pull,
  reconcile,
} from '../local-folder-source';
import type { LocalFolderCursor } from '../cursor';
import {
  toDocument,
  type LocalFileItem,
  type LocalFolderItem,
} from '../to-document';

const NO_ROOTS_ERROR =
  'Local-folder account has no tracked folders — remove this source and re-add its folder.';

type RootsCursor = { roots: Record<string, { completedAt: string }> };

function mkTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'local-folder-source-'));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function writeFile(dir: string, rel: string, content: string): string {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  return abs;
}

const maildirMessage =
  'Subject: Garden roster\r\n\r\nGreenhouse volunteers.\r\n';

function makeMaildir(dir: string): void {
  for (const name of ['cur', 'new', 'tmp'])
    fs.mkdirSync(path.join(dir, name), { recursive: true });
}

function toExternalId(abs: string): string {
  return abs.split(path.sep).join('/');
}

function makeAccount(
  paths: string[],
  config: Record<string, unknown> = {},
): Account {
  return {
    id: 'acct-local-folder-1',
    source: 'local-folder',
    identifier: 'this-machine',
    // Canonical scope, exactly the shape connect()/manageFolders() write.
    // The legacy `paths` mirror is CORE's (A-2) and deliberately absent here;
    // the pre-migration read path is covered by the makeSessionWithConfig
    // ({ paths: [dir] }) test in `canonical folderRoots config` above.
    config: {
      folderRoots: paths.map((p) => ({
        id: p,
        name: path.basename(p) || p,
      })),
      ...config,
    },
    status: 'connecting',
    cursor: null,
    createdAt: new Date().toISOString(),
  };
}

function makeSession(
  paths: string[],
  signal: AbortSignal,
  watch?: boolean,
): Session {
  return {
    saveCredentials: async () => {},
    account: makeAccount(paths, watch === undefined ? {} : { watch }),
    signal,
    credentials: async () => null,
    log: () => {},
  };
}

function makeSessionWithConfig(
  config: Record<string, unknown>,
  signal: AbortSignal,
): Session {
  return {
    saveCredentials: async () => {},
    account: {
      id: 'acct-no-roots',
      source: 'local-folder',
      identifier: 'this-machine',
      config,
      status: 'connecting',
      cursor: null,
      createdAt: new Date().toISOString(),
    },
    signal,
    credentials: async () => null,
    log: () => {},
  };
}

/** A batch's ordinary file items (container rows and children are
 *  prebuilt documents, tested in local-folder-containers.test.ts). */
const fileItems = (b: { items: LocalFolderItem[] }): LocalFileItem[] =>
  b.items.filter((i): i is LocalFileItem => !('prebuilt' in i));

/** `pullFn(session, null)` advanced past the scan of an empty root (its
 *  backfill batch and the policy stamp), so the next `next()` waits on the
 *  live watcher. */
async function pastScan<B extends { cursor: unknown }>(
  iter: AsyncIterable<B>,
): Promise<AsyncIterator<B>> {
  const it = iter[Symbol.asyncIterator]();
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const r = await it.next();
    if (r.done) throw new Error('pull ended during the scan');
    if ((r.value.cursor as { policyVersion?: number }).policyVersion) return it;
  }
}

async function collect<T>(iter: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const v of iter) out.push(v);
  return out;
}

/** An AuthChannel whose picker returns `ids`, records every spec it was
 *  handed, and FAILS if anyone still reaches for the deleted
 *  `format:'folder-paths'` prompt fast path. */
function pickerAuth(ids: string[]): {
  auth: AuthChannel;
  specs: FolderPickerSpec[];
} {
  const specs: FolderPickerSpec[] = [];
  const auth: AuthChannel = {
    oauth: async () => ({}),
    showQr: () => {},
    status: () => {},
    prompt: async () => {
      throw new Error('local-folder must not use auth.prompt any more');
    },
    pickFolders: async (spec) => {
      specs.push(spec);
      return ids.map((id) => ({
        id,
        name: path.basename(id) || id,
        hasChildren: false,
      }));
    },
  };
  return { auth, specs };
}

describe('connect', () => {
  it('opens the shared picker with the local tabs and an empty connect selection', async () => {
    const dirA = mkTmpDir();
    const dirB = mkTmpDir();
    const { auth, specs } = pickerAuth([dirA, dirB]);
    const result = await connect(auth);

    expect(specs).toHaveLength(1);
    expect(specs[0].purpose).toBe('connect');
    expect(specs[0].selected).toEqual([]);
    expect(specs[0].multiSelect).toBe(true);
    expect(specs[0].modes).toEqual([
      { key: 'quick', label: 'Quick links' },
      { key: 'drives', label: 'Browse from drive root…' },
    ]);

    expect(result.identifier).toBe('this-machine');
    expect(
      (result.config.folderRoots as FolderRootSelection[])
        .map((r) => r.id)
        .sort(),
    ).toEqual([path.resolve(dirA), path.resolve(dirB)].sort());
  });

  it('normalizes a nested path out via coveringRoots', async () => {
    const dirA = mkTmpDir();
    const dirB = mkTmpDir();
    const nested = path.join(dirA, 'nested');
    fs.mkdirSync(nested);
    const { auth } = pickerAuth([dirA, dirB, nested]);
    const result = await connect(auth);
    expect(
      (result.config.folderRoots as FolderRootSelection[])
        .map((r) => r.id)
        .sort(),
    ).toEqual([path.resolve(dirA), path.resolve(dirB)].sort());
  });

  it('throws a clear error naming the offending nonexistent path', async () => {
    const dirA = mkTmpDir();
    const missing = path.join(
      os.tmpdir(),
      'definitely-does-not-exist-kiagent-xyz',
    );
    const { auth } = pickerAuth([dirA, missing]);
    await expect(connect(auth)).rejects.toThrow(missing);
    await expect(connect(auth)).rejects.toThrow(/does not exist/);
  });

  it('throws when a picked path is a file, not a directory', async () => {
    const dir = mkTmpDir();
    const filePath = writeFile(dir, 'not-a-dir.txt', 'x');
    const { auth } = pickerAuth([filePath]);
    await expect(connect(auth)).rejects.toThrow(/not a directory/);
  });

  it('throws when nothing is picked', async () => {
    const { auth } = pickerAuth([]);
    await expect(connect(auth)).rejects.toThrow(/folder path is required/);
  });
});

describe('pull — backfill (cursor === null)', () => {
  it('walks the tree, excludes legacy junk paths, and chunks batches of 50', async () => {
    const dir = mkTmpDir();

    // Indexable files.
    writeFile(dir, 'readme.txt', 'hello plain text');
    writeFile(dir, 'notes.md', '# heading');
    writeFile(dir, 'report.csv', 'a,b\n1,2');
    writeFile(dir, 'photo.png', 'not-a-real-png-but-unsupported-mime');
    writeFile(dir, 'subdir/inner.txt', 'nested file');
    // Bulk files to force multiple ~50-file batches.
    for (let i = 0; i < 58; i += 1)
      writeFile(dir, `bulk/file-${i}.txt`, `content ${i}`);

    // Legacy exclusions (kiagent-ref exclude-globs.ts:8-17) — must NOT appear.
    writeFile(dir, '.git/HEAD', 'ref: refs/heads/main');
    writeFile(dir, 'node_modules/pkg/index.js', 'module.exports = {};');
    writeFile(dir, '.DS_Store', 'junk');
    writeFile(dir, 'Thumbs.db', 'junk');
    writeFile(dir, '.Trash/deleted.txt', 'junk');
    writeFile(dir, '.cache/tmp.bin', 'junk');
    writeFile(dir, 'scratch.tmp', 'junk');
    writeFile(dir, 'backup.swp', 'junk');

    const controller = new AbortController();
    const session = makeSession([dir], controller.signal, false);
    const batches = await collect(pull(session, null));

    // Every item-bearing batch is backfill; the trailing cursor-only live
    // batch is the status flip (see the dedicated test below).
    expect(
      batches
        .filter((b) => b.items.length > 0)
        .every((b) => b.phase === 'backfill'),
    ).toBe(true);

    const allItems = batches.flatMap(fileItems);
    const externalIds = allItems.map((i) => i.externalId).sort();

    // 58 bulk + readme + notes + report + photo + subdir/inner = 63
    expect(allItems).toHaveLength(63);
    expect(externalIds).toContain(toExternalId(path.join(dir, 'readme.txt')));
    expect(externalIds).toContain(
      toExternalId(path.join(dir, 'subdir/inner.txt')),
    );
    expect(externalIds.every((id) => path.isAbsolute(id))).toBe(true);
    expect(externalIds.some((p) => p.includes('.git'))).toBe(false);
    expect(externalIds.some((p) => p.includes('node_modules'))).toBe(false);
    expect(externalIds.some((p) => p.endsWith('.DS_Store'))).toBe(false);
    expect(externalIds.some((p) => p.endsWith('Thumbs.db'))).toBe(false);
    expect(externalIds.some((p) => p.includes('.Trash'))).toBe(false);
    expect(externalIds.some((p) => p.includes('.cache'))).toBe(false);
    expect(externalIds.some((p) => p.endsWith('scratch.tmp'))).toBe(false);
    expect(externalIds.some((p) => p.endsWith('backup.swp'))).toBe(false);

    // Chunking: 63 items / 50 per batch => 2 backfill batches, plus the
    // trailing status-flip live batch; every backfill batch but the last
    // keeps the whole-account cursor `null` (this is the very first root
    // ever backfilled — nothing has completed yet), only the last carries
    // this root's { completedAt }.
    expect(batches).toHaveLength(3);
    expect(batches[0].cursor).toBeNull();
    expect(batches[0].estimateTotal).toBe(63);
    const finalCursor = batches[1].cursor as RootsCursor;
    expect(finalCursor.roots[dir].completedAt).toEqual(
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    );
  });

  it('maps items to DocumentInput per the text/binary/unsupported buckets', async () => {
    const dir = mkTmpDir();
    writeFile(dir, 'readme.txt', 'plain text body');
    writeFile(dir, 'report.csv', 'a,b\n1,2\n');
    writeFile(dir, 'photo.png', 'binary-ish-but-unsupported');

    const controller = new AbortController();
    const session = makeSession([dir], controller.signal, false);
    const batches = await collect(pull(session, null));
    const items = batches.flatMap(fileItems);
    const byAbs = new Map(items.map((i) => [i.absPath, i]));

    const textItem = byAbs.get(path.join(dir, 'readme.txt'))!;
    const textDoc = localFolderSource.toDocument(textItem)! as DocumentInput;
    expect(textDoc.externalId).toBe(toExternalId(textItem.absPath));
    expect(path.isAbsolute(textDoc.externalId)).toBe(true);
    expect(textDoc.type).toBe('file');
    expect(textDoc.title).toBe('readme.txt');
    expect(textDoc.markdown).toBe('plain text body');
    expect(textDoc.binary).toBeUndefined();
    expect(textDoc.url).toBe(`file://${encodeURI(textItem.absPath)}`);
    expect(textDoc.metadata).toMatchObject({
      ext: 'txt',
      absPath: textItem.absPath,
    });
    expect(typeof textDoc.createdAt).toBe('string');

    const csvItem = byAbs.get(path.join(dir, 'report.csv'))!;
    const csvDoc = localFolderSource.toDocument(csvItem)! as DocumentInput;
    expect(csvDoc.markdown).toBeNull();
    expect(csvDoc.binary).toBeDefined();
    expect(csvDoc.binary?.mime).toBe('text/csv');
    expect(csvDoc.binary?.filename).toBe('report.csv');
    expect(new TextDecoder().decode(csvDoc.binary!.bytes)).toBe('a,b\n1,2\n');

    const pngItem = byAbs.get(path.join(dir, 'photo.png'))!;
    const pngDoc = localFolderSource.toDocument(pngItem)! as DocumentInput;
    expect(pngDoc.markdown).toBeNull();
    expect(pngDoc.binary).toBeUndefined();
    // The vision worker's classifier and the store's pending-OCR stat key on
    // this trio — a local image must carry the same metadata shape as a mail
    // attachment, not just ext/absPath.
    expect(pngDoc.metadata).toMatchObject({
      ext: 'png',
      mime: 'image/png',
      filename: 'photo.png',
      sizeBytes: pngItem.size,
    });
    expect(textDoc.metadata).toMatchObject({
      mime: 'text/plain',
      filename: 'readme.txt',
      sizeBytes: textItem.size,
    });
  });

  it('yields an empty completed batch (plus the status flip) for an empty root', async () => {
    const dir = mkTmpDir();
    const controller = new AbortController();
    const session = makeSession([dir], controller.signal, false);
    const batches = await collect(pull(session, null));
    expect(batches).toHaveLength(2);
    expect(batches[0].phase).toBe('backfill');
    expect(batches[0].items).toEqual([]);
    expect(batches[0].estimateTotal).toBe(0);
    const cursor = batches[0].cursor as RootsCursor;
    expect(cursor.roots[dir].completedAt).toEqual(
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    );
    expect(batches[1].phase).toBe('live');
    expect(batches[1].items).toEqual([]);
  });

  it('stops after backfill without watching when config.watch is false, even if not aborted', async () => {
    const dir = mkTmpDir();
    writeFile(dir, 'a.txt', 'a');
    const controller = new AbortController();
    const session = makeSession([dir], controller.signal, false);
    const it = pull(session, null);
    const result = await collect(it);
    expect(result.length).toBeGreaterThan(0);
    expect(controller.signal.aborted).toBe(false); // generator ended on its own
  });
});

describe('pull — unavailable roots', () => {
  // The pull-side half of the "empty ≠ missing" guard (see reconcile's
  // sibling test below): the walk skips what it cannot read, so a
  // missing/unmounted root enumerates as ZERO entries with no error. Without
  // an up-front stat, backfill would stamp a bogus { completedAt } off that
  // empty listing and the root would take the incremental path forever —
  // its pre-existing files (mtime older than the bogus watermark) would
  // never be indexed, with no recovery short of remove+re-add.
  it('throws (naming the root) when a configured root is missing at first sync — no cursor entry stamped for it', async () => {
    const dirA = mkTmpDir();
    writeFile(dirA, 'a.txt', 'a');
    const dirB = mkTmpDir();
    fs.rmSync(dirB, { recursive: true, force: true });

    const controller = new AbortController();
    const session = makeSession([dirA, dirB], controller.signal, false);

    const seen: { cursor: unknown }[] = [];
    let err: Error | null = null;
    try {
      for await (const b of pull(session, null)) seen.push(b);
    } catch (e) {
      err = e as Error;
    }
    expect(err).not.toBeNull();
    expect(err!.message).toContain(dirB);
    expect(err!.message).toMatch(/missing or unreadable/);
    // Whatever was yielded before the throw, none of it may carry a
    // watermark for the unavailable root.
    for (const b of seen) {
      const c = b.cursor as RootsCursor | null;
      expect(c?.roots?.[dirB]).toBeUndefined();
    }
  });

  it('an incremental rescan of a root that has vanished also throws instead of silently no-opping', async () => {
    const dir = mkTmpDir();
    writeFile(dir, 'a.txt', 'a');
    const controller = new AbortController();
    const session = makeSession([dir], controller.signal, false);
    const backfillBatches = await collect(pull(session, null));
    const cursor = backfillBatches[backfillBatches.length - 1]
      .cursor as LocalFolderCursor;

    fs.rmSync(dir, { recursive: true, force: true });
    await expect(collect(pull(session, cursor))).rejects.toThrow(dir);
  });

  // The legitimate-empty counterpart (present-but-empty directory MUST still
  // backfill to completion and stamp { completedAt }) is covered by
  // 'yields a single empty completed batch for an empty root' above.
});

describe('pull — multi-root backfill', () => {
  it('backfills every configured root with absolute posix externalIds — a same-named file in both roots yields two distinct docs', async () => {
    const dirA = mkTmpDir();
    const dirB = mkTmpDir();
    writeFile(dirA, 'notes.txt', 'from A');
    writeFile(dirB, 'notes.txt', 'from B');

    const controller = new AbortController();
    const session = makeSession([dirA, dirB], controller.signal, false);
    const batches = await collect(pull(session, null));
    const items = batches.flatMap(fileItems);

    expect(items).toHaveLength(2);
    const externalIds = items.map((i) => i.externalId).sort();
    const expected = [
      toExternalId(path.join(dirA, 'notes.txt')),
      toExternalId(path.join(dirB, 'notes.txt')),
    ].sort();
    expect(externalIds).toEqual(expected);
    expect(externalIds.every((id) => path.isAbsolute(id))).toBe(true);

    const finalCursor = batches[batches.length - 1].cursor as RootsCursor;
    expect(Object.keys(finalCursor.roots).sort()).toEqual([dirA, dirB].sort());
  });

  it("every backfill batch reports the whole-account estimateTotal, not the current root's count", async () => {
    // Regression: the engine accumulates `done` across roots, so per-root
    // estimates displayed "242 / ~107 (100%)" once the second root started.
    const dirA = mkTmpDir();
    const dirB = mkTmpDir();
    writeFile(dirA, 'a1.txt', 'a1');
    writeFile(dirA, 'a2.txt', 'a2');
    writeFile(dirB, 'b1.txt', 'b1');
    writeFile(dirB, 'b2.txt', 'b2');
    writeFile(dirB, 'b3.txt', 'b3');

    const controller = new AbortController();
    const session = makeSession([dirA, dirB], controller.signal, false);
    const batches = await collect(pull(session, null));
    const backfill = batches.filter((b) => b.phase === 'backfill');

    expect(backfill.length).toBeGreaterThanOrEqual(2); // one per root at minimum
    expect(backfill.every((b) => b.estimateTotal === 5)).toBe(true);
    expect(backfill.reduce((n, b) => n + b.items.length, 0)).toBe(5);
  });

  it("yields a trailing cursor-only live batch after backfill so status leaves 'backfilling'", async () => {
    // Regression: with watch enabled the source sits silently in the watcher
    // after backfill, so without this flip the account showed
    // "Backfilling … (100%)" forever. Quiet steady-state cycles must NOT
    // emit it (covered by the yields-nothing incremental test below).
    const dir = mkTmpDir();
    writeFile(dir, 'a.txt', 'a');
    const controller = new AbortController();
    const session = makeSession([dir], controller.signal, false);
    const batches = await collect(pull(session, null));

    const last = batches[batches.length - 1];
    expect(last.phase).toBe('live');
    expect(last.items).toEqual([]);
    expect(last.estimateTotal).toBeUndefined();
    // Carries the completed cursor so the flip commit persists it verbatim.
    expect(Object.keys((last.cursor as RootsCursor).roots)).toEqual([dir]);
  });
});

describe('pull — per-root incremental rescan', () => {
  it('touching a file in one root only re-emits that root; the other root stays silent', async () => {
    const dirA = mkTmpDir();
    const dirB = mkTmpDir();
    writeFile(dirA, 'a.txt', 'a');
    writeFile(dirB, 'b.txt', 'b');
    // A real gap before the first backfill's watermark is captured — without
    // it, a file's on-disk mtime (filesystem-rounded) can occasionally land
    // a millisecond AHEAD of a `Date.now()` sampled a few microseconds later
    // within the same tick, which would make the incremental rescan below
    // misread this root's own untouched file as "changed". Same reasoning as
    // the existing single-root tests' `sleep(20)` before capturing `since`.
    await sleep(20);

    const controller = new AbortController();
    const session = makeSession([dirA, dirB], controller.signal, false);
    const backfillBatches = await collect(pull(session, null));
    const cursorAfterBackfill = backfillBatches[backfillBatches.length - 1]
      .cursor as LocalFolderCursor;

    await sleep(20);
    fs.writeFileSync(path.join(dirB, 'b.txt'), 'b updated');

    const rescanBatches = await collect(pull(session, cursorAfterBackfill));
    const items = rescanBatches.flatMap(fileItems);
    expect(items).toHaveLength(1);
    expect(items[0].externalId).toBe(toExternalId(path.join(dirB, 'b.txt')));
    expect(rescanBatches.every((b) => b.phase === 'live')).toBe(true);
  });

  it('a root added after an existing root already caught up backfills only itself', async () => {
    const dirA = mkTmpDir();
    writeFile(dirA, 'a.txt', 'a');
    // See the sibling test above for why a real gap is needed before the
    // first backfill's watermark is captured.
    await sleep(20);

    const controllerA = new AbortController();
    const sessionA = makeSession([dirA], controllerA.signal, false);
    const backfillBatches = await collect(pull(sessionA, null));
    const cursorAfterA = backfillBatches[backfillBatches.length - 1]
      .cursor as RootsCursor;
    expect(Object.keys(cursorAfterA.roots)).toEqual([dirA]);

    const dirB = mkTmpDir();
    writeFile(dirB, 'b.txt', 'b');
    const controllerAB = new AbortController();
    const sessionAB = makeSession([dirA, dirB], controllerAB.signal, false);
    const batches = await collect(pull(sessionAB, cursorAfterA));
    const items = batches.flatMap(fileItems);

    expect(items).toHaveLength(1);
    expect(items[0].externalId).toBe(toExternalId(path.join(dirB, 'b.txt')));
    expect(
      batches
        .filter((b) => b.items.length > 0)
        .every((b) => b.phase === 'backfill'),
    ).toBe(true);
    // The new root's backfill reports the WHOLE-ACCOUNT estimate (dirA's
    // 1 file + dirB's 1 file), not its own count — the engine seeds `done`
    // with the already-indexed document count, so a root-local estimate
    // would immediately read over 100%.
    const readdBackfill = batches.filter((b) => b.phase === 'backfill');
    expect(readdBackfill.length).toBeGreaterThan(0);
    expect(readdBackfill.every((b) => b.estimateTotal === 2)).toBe(true);
    const finalCursor = batches[batches.length - 1].cursor as RootsCursor;
    expect(Object.keys(finalCursor.roots).sort()).toEqual([dirA, dirB].sort());
  });

  it('drops a removed root from the cursor once another root commits a batch', async () => {
    const dirA = mkTmpDir();
    const dirB = mkTmpDir();
    writeFile(dirA, 'a.txt', 'a');
    writeFile(dirB, 'b.txt', 'b');

    const controller = new AbortController();
    const session = makeSession([dirA, dirB], controller.signal, false);
    const backfillBatches = await collect(pull(session, null));
    const cursorAfterBackfill = backfillBatches[backfillBatches.length - 1]
      .cursor as LocalFolderCursor;
    expect(
      Object.keys((cursorAfterBackfill as RootsCursor).roots).sort(),
    ).toEqual([dirA, dirB].sort());

    // dirB is removed from config; touch dirA's file so a batch actually
    // commits (nothing is yielded, and so nothing persisted, for a cycle
    // where literally no configured root changed).
    await sleep(20);
    fs.writeFileSync(path.join(dirA, 'a.txt'), 'a updated');
    const controller2 = new AbortController();
    const sessionAOnly = makeSession([dirA], controller2.signal, false);
    const batches = await collect(pull(sessionAOnly, cursorAfterBackfill));

    expect(batches.length).toBeGreaterThan(0);
    const finalCursor = batches[batches.length - 1].cursor as RootsCursor;
    expect(Object.keys(finalCursor.roots)).toEqual([dirA]);
  });

  it('persists the cursor prune immediately so a quiet cycle still drops a removed root, letting a later re-add backfill it', async () => {
    const dirA = mkTmpDir();
    const dirB = mkTmpDir();
    writeFile(dirA, 'a.txt', 'a');
    writeFile(dirB, 'b.txt', 'b');

    const controller = new AbortController();
    const session = makeSession([dirA, dirB], controller.signal, false);
    const backfillBatches = await collect(pull(session, null));
    const cursorAfterBackfill = backfillBatches[backfillBatches.length - 1]
      .cursor as LocalFolderCursor;
    expect(
      Object.keys((cursorAfterBackfill as RootsCursor).roots).sort(),
    ).toEqual([dirA, dirB].sort());

    // dirB is removed from config. dirA is QUIET this cycle (no file
    // changes at all) — the exact scenario where, pre-fix, no batch commits
    // so the prune never persists (today: `removalBatches` is empty).
    await sleep(20);
    const controllerRemove = new AbortController();
    const sessionAOnly = makeSession([dirA], controllerRemove.signal, false);
    const removalBatches = await collect(
      pull(sessionAOnly, cursorAfterBackfill),
    );

    expect(removalBatches.length).toBeGreaterThan(0);
    const cursorAfterRemoval = removalBatches[removalBatches.length - 1]
      .cursor as RootsCursor;
    expect(Object.keys(cursorAfterRemoval.roots)).toEqual([dirA]);

    // Re-add dirB. Since the prune was persisted, dirB has no cursor entry
    // at the start of this cycle, so it must take the BACKFILL path and
    // re-emit its (unchanged, old-mtime) file as an item rather than being
    // silently skipped by an incremental rescan against a stale watermark.
    const controllerReadd = new AbortController();
    const sessionAB = makeSession([dirA, dirB], controllerReadd.signal, false);
    const readdBatches = await collect(pull(sessionAB, cursorAfterRemoval));
    const items = readdBatches.flatMap(fileItems);
    expect(items.map((i) => i.externalId)).toContain(
      toExternalId(path.join(dirB, 'b.txt')),
    );
    expect(readdBatches.some((b) => b.phase === 'backfill')).toBe(true);
  });

  it('yields nothing when no file changed since the cursor', async () => {
    const dir = mkTmpDir();
    writeFile(dir, 'stable.txt', 'unchanged');
    await sleep(20);
    const since: LocalFolderCursor = {
      roots: { [dir]: { completedAt: new Date().toISOString() } },
      policyVersion: FILE_POLICY_VERSION,
    };

    const controller = new AbortController();
    const session = makeSession([dir], controller.signal, false);
    const batches = await collect(pull(session, since));
    expect(batches).toEqual([]);
  });

  it('yields only files newer than the cursor watermark, as a live-phase batch', async () => {
    const dir = mkTmpDir();
    writeFile(dir, 'old.txt', 'old content');
    await sleep(20);
    const since: LocalFolderCursor = {
      roots: { [dir]: { completedAt: new Date().toISOString() } },
    };
    await sleep(20);
    writeFile(dir, 'new.txt', 'new content');

    const controller = new AbortController();
    const session = makeSession([dir], controller.signal, false);
    const batches = await collect(pull(session, since));

    const items = batches.flatMap(fileItems);
    expect(items.map((i) => i.externalId)).toEqual([
      toExternalId(path.join(dir, 'new.txt')),
    ]);
    expect(batches.every((b) => b.phase === 'live')).toBe(true);
    const cursor = batches[0].cursor as RootsCursor;
    expect(
      cursor.roots[dir].completedAt >=
        (since as RootsCursor).roots[dir].completedAt,
    ).toBe(true);
  });

  it('a file moved into the root after the watermark is emitted even though its mtime predates the watermark', async () => {
    const outside = mkTmpDir();
    const dir = mkTmpDir();
    const stalePath = writeFile(outside, 'stale.txt', 'stale content');
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
    fs.utimesSync(stalePath, oneHourAgo, oneHourAgo);

    const since: RootsCursor = {
      roots: { [dir]: { completedAt: new Date().toISOString() } },
    };
    await sleep(20);
    const movedPath = path.join(dir, 'stale.txt');
    fs.renameSync(stalePath, movedPath);

    expect(fs.statSync(movedPath).mtimeMs).toBeLessThan(
      Date.parse(since.roots[dir].completedAt),
    );

    const controller = new AbortController();
    const session = makeSession([dir], controller.signal, false);
    const batches = await collect(pull(session, since));
    const items = batches.flatMap(fileItems);

    expect(items.map((i) => i.externalId)).toEqual([toExternalId(movedPath)]);
    expect(batches.every((b) => b.phase === 'live')).toBe(true);
  });

  it('a file renamed within the root after the watermark is emitted under its new path only', async () => {
    const dir = mkTmpDir();
    const oldPath = writeFile(dir, 'old.txt', 'old content');
    await sleep(20);
    const since: RootsCursor = {
      roots: { [dir]: { completedAt: new Date().toISOString() } },
    };
    await sleep(20);
    const renamedPath = path.join(dir, 'renamed.txt');
    fs.renameSync(oldPath, renamedPath);

    const controller = new AbortController();
    const session = makeSession([dir], controller.signal, false);
    const batches = await collect(pull(session, since));
    const items = batches.flatMap(fileItems);

    expect(items.map((i) => i.externalId)).toEqual([toExternalId(renamedPath)]);
  });
});

describe('pull — strict indexability policy', () => {
  it('emits only files with an indexing pipeline; archives and unknown extensions are absent, with zero reads for either', async () => {
    const dir = mkTmpDir();
    writeFile(dir, 'notes.txt', '0123456789');
    writeFile(dir, 'report.pdf', '%PDF-1.4 fixture');
    writeFile(dir, 'meeting.mp3', '0123456789');
    writeFile(dir, 'movie.mp4', '0123456789');
    writeFile(dir, 'backup.7z', '0123456789');
    // 26 MiB sparse file — an archive is ignored at every size, so this must
    // never be read regardless of the byte-budget chunker's caps.
    const hugeZip = path.join(dir, 'huge.7z');
    const fd = fs.openSync(hugeZip, 'w');
    fs.ftruncateSync(fd, 26 * 1024 * 1024);
    fs.closeSync(fd);
    writeFile(dir, 'unknown.scache', '0123456789');

    const readFileSpy = jest.spyOn(fs.promises, 'readFile');
    const controller = new AbortController();
    const session = makeSession([dir], controller.signal, false);
    const batches = await collect(pull(session, null));
    const items = batches.flatMap(fileItems);
    const names = items.map((i) => path.basename(i.absPath)).sort();

    expect(names).toEqual(
      ['meeting.mp3', 'movie.mp4', 'notes.txt', 'report.pdf'].sort(),
    );

    const readPaths = readFileSpy.mock.calls.map((c) => String(c[0]));
    expect(readPaths.some((p) => p.endsWith('backup.7z'))).toBe(false);
    expect(readPaths.some((p) => p.endsWith('huge.7z'))).toBe(false);
    expect(readPaths.some((p) => p.endsWith('unknown.scache'))).toBe(false);

    readFileSpy.mockRestore();
  });
});

describe('buildItem — over-cap documents are name-only rows (nothing read)', () => {
  it('an oversized plain-text file is a row with no markdown, and is never read', async () => {
    const dir = mkTmpDir();
    const abs = writeFile(dir, 'big.txt', 'small content on disk');
    const oversizedStats = {
      size: 999_999_999,
      mtime: new Date(),
      birthtime: new Date(),
    } as fs.Stats;
    const readFileSpy = jest.spyOn(fs.promises, 'readFile');
    const item = (await buildItem(abs, oversizedStats)) as LocalFileItem | null;
    expect(item).not.toBeNull();
    expect(item!.markdownText).toBeNull();
    expect(item!.binary).toBeNull();
    expect(readFileSpy).not.toHaveBeenCalled();
    readFileSpy.mockRestore();
  });

  it('an oversized parseable file is a row with no bytes, and is never read', async () => {
    const dir = mkTmpDir();
    const abs = writeFile(dir, 'big.csv', 'a,b');
    const oversizedStats = {
      size: 999_999_999,
      mtime: new Date(),
      birthtime: new Date(),
    } as fs.Stats;
    const readFileSpy = jest.spyOn(fs.promises, 'readFile');
    const item = (await buildItem(abs, oversizedStats)) as LocalFileItem | null;
    expect(item).not.toBeNull();
    expect(item!.markdownText).toBeNull();
    expect(item!.binary).toBeNull();
    expect(readFileSpy).not.toHaveBeenCalled();
    readFileSpy.mockRestore();
  });
});

describe('fetchBytes', () => {
  it('reads bytes for a doc under any configured root', async () => {
    const dirA = mkTmpDir();
    const dirB = mkTmpDir();
    const absB = writeFile(dirB, 'b.txt', 'contents-in-b');
    const controller = new AbortController();
    const session = makeSession([dirA, dirB], controller.signal, false);
    const doc = {
      metadata: { absPath: absB },
    } as unknown as Parameters<typeof fetchBytes>[1];
    const bytes = await fetchBytes(session, doc);
    expect(bytes).not.toBeNull();
    expect(new TextDecoder().decode(bytes!)).toBe('contents-in-b');
  });

  it('refuses to read a path outside every configured root', async () => {
    const dirA = mkTmpDir();
    const dirB = mkTmpDir();
    const outside = mkTmpDir();
    const abs = writeFile(outside, 'secret.txt', 'nope');
    const controller = new AbortController();
    const session = makeSession([dirA, dirB], controller.signal, false);
    const doc = {
      metadata: { absPath: abs },
    } as unknown as Parameters<typeof fetchBytes>[1];
    expect(await fetchBytes(session, doc)).toBeNull();
  });

  it('rechecks the pipeline cap at fetch time — an mp3 grown past MAX_LOCAL_AUDIO_BYTES is refused, never read', async () => {
    const dir = mkTmpDir();
    const abs = writeFile(dir, 'meeting.mp3', 'small audio-shaped content');
    const controller = new AbortController();
    const session = makeSession([dir], controller.signal, false);
    const doc = {
      metadata: { absPath: abs },
    } as unknown as Parameters<typeof fetchBytes>[1];

    // Under cap: bytes come back as usual.
    expect(await fetchBytes(session, doc)).not.toBeNull();

    // Grow past MAX_LOCAL_AUDIO_BYTES — sparse, no real disk write.
    const fd = fs.openSync(abs, 'r+');
    fs.ftruncateSync(fd, MAX_LOCAL_AUDIO_BYTES + 1);
    fs.closeSync(fd);

    const readFileSpy = jest.spyOn(fs.promises, 'readFile');
    expect(await fetchBytes(session, doc)).toBeNull();
    expect(readFileSpy).not.toHaveBeenCalled();
    readFileSpy.mockRestore();
  });

  it('does NOT cap a 25 MiB PDF at the local read cap — a deferred file is fetched later by a worker', async () => {
    // This is the behavior fetchBytes must preserve: a PDF over the read cap
    // is committed metadata-only (bytes: deferred), and the convert/vision
    // workers pull its bytes back through exactly this function. A flat cap
    // here would silently kill that path.
    const dir = mkTmpDir();
    const abs = path.join(dir, 'mid.pdf');
    const fd = fs.openSync(abs, 'w');
    fs.ftruncateSync(fd, 25 * 1024 * 1024);
    fs.closeSync(fd);
    const controller = new AbortController();
    const session = makeSession([dir], controller.signal, false);
    const doc = {
      metadata: { absPath: abs },
    } as unknown as Parameters<typeof fetchBytes>[1];

    // Avoid materializing 25 MiB of real bytes in the test process.
    const readFileSpy = jest
      .spyOn(fs.promises, 'readFile')
      .mockResolvedValue(Buffer.from('fake-pdf-bytes'));
    const bytes = await fetchBytes(session, doc);
    expect(bytes).not.toBeNull();
    expect(readFileSpy).toHaveBeenCalled();
    readFileSpy.mockRestore();
  });

  it('fetchBytes refuses a bytes:none file', async () => {
    const dir = mkTmpDir();
    const abs = path.join(dir, 'huge.pdf');
    const fd = fs.openSync(abs, 'w');
    fs.ftruncateSync(fd, 150 * 1024 * 1024); // sparse, no real disk use
    fs.closeSync(fd);
    const controller = new AbortController();
    const session = makeSession([dir], controller.signal, false);
    const doc = {
      metadata: { absPath: abs },
    } as unknown as Parameters<typeof fetchBytes>[1];
    const readFileSpy = jest.spyOn(fs.promises, 'readFile');
    expect(await fetchBytes(session, doc)).toBeNull();
    expect(readFileSpy).not.toHaveBeenCalled();
    readFileSpy.mockRestore();
  });
});

describe('reconcile', () => {
  it('yields absolute, posix ExternalRefs for every file currently on disk, across every configured root', async () => {
    const dirA = mkTmpDir();
    const dirB = mkTmpDir();
    writeFile(dirA, 'a.txt', '1');
    writeFile(dirA, 'sub/b.txt', '2');
    writeFile(dirA, '.git/HEAD', 'ignored');
    writeFile(dirB, 'c.txt', '3');

    const controller = new AbortController();
    const session = makeSession([dirA, dirB], controller.signal, false);
    const chunks = await collect(reconcile(session));
    const refs = chunks.flat();

    const expected = [
      toExternalId(path.join(dirA, 'a.txt')),
      toExternalId(path.join(dirA, 'sub/b.txt')),
      toExternalId(path.join(dirB, 'c.txt')),
    ].sort();
    expect(refs.map((r) => r.externalId).sort()).toEqual(expected);
    expect(refs.every((r) => r.type === 'file')).toBe(true);
  });

  it('excludes archives and unknown extensions from the ref set — no second gate, the walk alone decides this', async () => {
    const dir = mkTmpDir();
    writeFile(dir, 'notes.txt', 'kept');
    writeFile(dir, 'backup.7z', 'excluded');
    writeFile(dir, 'unknown.scache', 'excluded');

    const controller = new AbortController();
    const session = makeSession([dir], controller.signal, false);
    const chunks = await collect(reconcile(session));
    const refs = chunks.flat();

    expect(refs.map((r) => r.externalId)).toEqual([
      toExternalId(path.join(dir, 'notes.txt')),
    ]);
  });

  it('throws instead of silently enumerating as empty when a configured root has been deleted', async () => {
    // This is the source-level half of the anti-mass-archival guard: the
    // engine's reconcile pass (engine.ts) archives every live document not
    // present in a COMPLETE listing — an unmounted/deleted root that
    // enumerated as empty would look identical to "this root's files are all
    // gone", wiping out a healthy account. Asserting the throw here is the
    // contract this layer owns; "docs stay live" is the engine's guarantee
    // (a partial/failed reconcile pass never diffs/archives — see engine.ts's
    // reconcilePass).
    const dir = mkTmpDir();
    writeFile(dir, 'a.txt', '1');
    fs.rmSync(dir, { recursive: true, force: true });

    const controller = new AbortController();
    const session = makeSession([dir], controller.signal, false);
    await expect(collect(reconcile(session))).rejects.toThrow();
  });
});

describe('accounts with no tracked roots (malformed config)', () => {
  it('pull() fails fast with a permanent error when neither folderRoots nor paths is present', async () => {
    const controller = new AbortController();
    const session = makeSessionWithConfig({}, controller.signal);
    await expect(collect(pull(session, null))).rejects.toThrow(NO_ROOTS_ERROR);
  });

  it('reconcile() also fails fast', async () => {
    const controller = new AbortController();
    const session = makeSessionWithConfig({}, controller.signal);
    await expect(collect(reconcile(session))).rejects.toThrow(NO_ROOTS_ERROR);
  });

  it('fetchBytes() also fails fast', async () => {
    const dir = mkTmpDir();
    const abs = writeFile(dir, 'a.txt', 'x');
    const controller = new AbortController();
    const session = makeSessionWithConfig({}, controller.signal);
    const doc = { metadata: { absPath: abs } } as unknown as Parameters<
      typeof fetchBytes
    >[1];
    await expect(fetchBytes(session, doc)).rejects.toThrow(NO_ROOTS_ERROR);
  });
});

describe('canonical folderRoots config', () => {
  it('pulls from an account whose config carries ONLY folderRoots', async () => {
    const dir = mkTmpDir();
    writeFile(dir, 'a.txt', 'a');
    const controller = new AbortController();
    const session = makeSessionWithConfig(
      { folderRoots: [{ id: dir, name: path.basename(dir) }], watch: false },
      controller.signal,
    );
    const items = (await collect(pull(session, null))).flatMap(fileItems);
    expect(items.map((i) => i.externalId)).toEqual([
      toExternalId(path.join(dir, 'a.txt')),
    ]);
  });

  it('still pulls from a pre-migration account carrying only legacy paths', async () => {
    // TODO(folder-scope-train-2): delete with the mirror.
    const dir = mkTmpDir();
    writeFile(dir, 'a.txt', 'a');
    const controller = new AbortController();
    const session = makeSessionWithConfig(
      { paths: [dir], watch: false },
      controller.signal,
    );
    const items = (await collect(pull(session, null))).flatMap(fileItems);
    expect(items).toHaveLength(1);
  });
});

describe('chunk (scanner helper)', () => {
  it('splits into fixed-size groups with a partial final group', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 2)).toEqual([]);
  });
});

describe('live watcher (pull after the scan)', () => {
  it('emits add/change/unlink as live batches with absolute externalIds, advancing the per-root cursor, and closes the watcher on abort', async () => {
    class FakeWatcher extends EventEmitter {
      closed = false;

      close = jest.fn(async () => {
        this.closed = true;
      });
    }
    const fakeWatcher = new FakeWatcher();

    jest.resetModules();
    jest.doMock('chokidar', () => ({ watch: jest.fn(() => fakeWatcher) }));
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { pull: livePull } =
      require('../local-folder-source') as typeof import('../local-folder-source');

    const dir = mkTmpDir();
    const controller = new AbortController();
    const session = makeSession([dir], controller.signal, true);

    const it = await pastScan(livePull(session, null));

    const addPath = writeFile(dir, 'added.txt', 'hello');
    const expectedExternalId = toExternalId(addPath);
    const p1 = it.next();
    fakeWatcher.emit('add', addPath);
    const r1 = await p1;
    expect(r1.done).toBe(false);
    expect(r1.value?.phase).toBe('live');
    expect(r1.value?.deletions).toBeUndefined();
    expect(r1.value?.items).toHaveLength(1);
    expect(r1.value?.items[0].externalId).toBe(expectedExternalId);
    expect(r1.value?.items[0].markdownText).toBe('hello');
    expect(r1.value?.items[0].scopeRootId).toBe(dir);
    const cursor1 = r1.value?.cursor as RootsCursor;
    expect(cursor1.roots[dir].completedAt).toEqual(
      expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    );

    fs.writeFileSync(addPath, 'hello again');
    const p2 = it.next();
    fakeWatcher.emit('change', addPath);
    const r2 = await p2;
    expect(r2.value?.items[0].markdownText).toBe('hello again');

    fs.unlinkSync(addPath);
    const p3 = it.next();
    fakeWatcher.emit('unlink', addPath);
    const r3 = await p3;
    expect(r3.value?.items).toEqual([]);
    expect(r3.value?.deletions).toEqual([
      { externalId: expectedExternalId, type: 'file' },
    ]);

    const p4 = it.next();
    controller.abort();
    const r4 = await p4;
    expect(r4.done).toBe(true);
    expect(fakeWatcher.closed).toBe(true);

    jest.dontMock('chokidar');
    jest.resetModules();
  });
});

describe('Numbers packages', () => {
  const nativeIndex = fs.readFileSync(
    path.join(
      __dirname,
      '../../../core/converter/__tests__/fixtures/formats/orchard-index.numbers',
    ),
  );

  it('leaves ordinary files inside a folder with a .numbers suffix indexable', async () => {
    const dir = mkTmpDir();
    const folder = path.join(dir, 'Project.numbers');
    const note = writeFile(folder, 'Index/notes.txt', 'Planning note');
    const sheet = writeFile(folder, 'budget.csv', 'Week,Cost\n1,2');
    const ids = [note, sheet].map(toExternalId).sort();
    try {
      const session = makeSession([dir], new AbortController().signal, false);
      const items = (await collect(pull(session, null))).flatMap(fileItems);
      expect(items.map((item) => item.externalId).sort()).toEqual(ids);
      expect(await countLocalFiles(dir)).toEqual({ count: 2, capped: false });
      expect(
        (await collect(reconcile(session)))
          .flat()
          .map((ref) => ref.externalId)
          .sort(),
      ).toEqual(ids);
      const doc = toDocument(
        items.find((item) => item.absPath === toExternalId(note))!,
      ) as Parameters<typeof fetchBytes>[1];
      expect(Buffer.from((await fetchBytes(session, doc))!).toString()).toBe(
        'Planning note',
      );
      const older: LocalFolderCursor = {
        roots: {
          [dir]: { completedAt: new Date(Date.now() + 60_000).toISOString() },
        },
        policyVersion: 11,
      };
      expect(
        (await collect(pull(session, older))).flatMap((b) => b.deletions ?? []),
      ).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps generic index.xml and Index.zip names from hiding ordinary documents', async () => {
    const dir = mkTmpDir();
    const plain = path.join(dir, 'Plain.numbers');
    const note = writeFile(plain, 'notes.txt', 'Planning note');
    writeFile(plain, 'index.xml', '<project>Generic index</project>');
    const index = await new JSZip()
      .file('readme.txt', 'Generic archive')
      .generateAsync({ type: 'nodebuffer' });
    fs.writeFileSync(path.join(plain, 'Index.zip'), index);
    try {
      const session = makeSession([dir], new AbortController().signal, false);
      expect(
        (await collect(pull(session, null)))
          .flatMap(fileItems)
          .map((item) => item.externalId),
      ).toContain(toExternalId(note));
      expect(
        (await collect(reconcile(session))).flat().map((ref) => ref.externalId),
      ).toContain(toExternalId(note));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(['direct IWA', 'Index.zip'])(
    'retires indexed previews and archives when the %s layout arrives',
    async (layout) => {
      const dir = mkTmpDir();
      const workbook = path.join(dir, 'Orchard.numbers');
      fs.mkdirSync(workbook);
      const ordinary = await new JSZip()
        .file('note.txt', 'Previously indexed ZIP child')
        .generateAsync({ type: 'nodebuffer' });
      const controller = new AbortController();
      const deadline = setTimeout(() => controller.abort(), 8_000);
      const session = makeSession([dir], controller.signal, true);
      const it = pull(session, null)[Symbol.asyncIterator]();
      try {
        await pastScan({ [Symbol.asyncIterator]: () => it });
        await sleep(600);
        const previewId = toExternalId(
          writeFile(workbook, 'preview.png', 'Image preview'),
        );
        const archive = path.join(workbook, 'archive.zip');
        const archiveId = toExternalId(archive);
        fs.writeFileSync(archive, ordinary);
        let previewIndexed = false;
        let archiveIndexed = false;
        for (
          let batch = await it.next();
          !batch.done;
          batch = await it.next()
        ) {
          previewIndexed ||= fileItems(batch.value).some(
            (item) => item.externalId === previewId,
          );
          archiveIndexed ||=
            batch.value.cursor?.expansions?.[archiveId]?.state === 'done';
          if (previewIndexed && archiveIndexed) break;
        }
        expect(previewIndexed).toBe(true);
        expect(archiveIndexed).toBe(true);
        if (layout === 'Index.zip') {
          fs.writeFileSync(path.join(workbook, 'Index.zip'), nativeIndex);
        } else {
          const parts = await JSZip.loadAsync(nativeIndex);
          await Promise.all(
            Object.values(parts.files).map(async (entry) => {
              if (entry.dir) return;
              const output = path.join(workbook, entry.name);
              fs.mkdirSync(path.dirname(output), { recursive: true });
              fs.writeFileSync(output, await entry.async('nodebuffer'));
            }),
          );
        }
        const deleted = new Set<string>();
        let workbookIndexed = false;
        for (
          let batch = await it.next();
          !batch.done;
          batch = await it.next()
        ) {
          batch.value.deletions?.forEach((ref) => deleted.add(ref.externalId));
          if (
            fileItems(batch.value).some(
              (item) => item.externalId === toExternalId(workbook),
            )
          ) {
            workbookIndexed = true;
            expect(batch.value.cursor?.expansions?.[archiveId]).toBeUndefined();
            break;
          }
        }
        expect(workbookIndexed).toBe(true);
        expect(deleted).toContain(previewId);
        expect(deleted).toContain(archiveId);
      } finally {
        clearTimeout(deadline);
        controller.abort();
        await it.return?.();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    12_000,
  );

  it('indexes one workbook and keeps mirror entries physical', async () => {
    const dir = mkTmpDir();
    const workbook = path.join(dir, 'Orchard.numbers');
    const preview = writeFile(workbook, 'preview.png', 'image');
    const index = path.join(workbook, 'Index.zip');
    fs.writeFileSync(index, nativeIndex);
    const { size, mtimeMs } = fs.statSync(index);
    try {
      const session = makeSession([dir], new AbortController().signal, false);
      const start: LocalFolderCursor = {
        roots: {
          [dir]: { completedAt: new Date(Date.now() + 60_000).toISOString() },
        },
        policyVersion: 11,
        expansions: {
          [toExternalId(index)]: {
            state: 'done',
            kind: 'zip',
            v: 4,
            size,
            mtimeMs,
          },
        },
      };
      const batches = await collect(pull(session, start));
      expect(batches.flatMap((batch) => batch.deletions ?? [])).toEqual(
        expect.arrayContaining(
          [preview, index].map((absPath) => ({
            externalId: toExternalId(absPath),
            type: 'file',
          })),
        ),
      );
      const { cursor } = batches[batches.length - 1];
      expect(cursor?.expansions?.[toExternalId(index)]).toBeUndefined();
      expect(await collect(pull(session, cursor))).toEqual([]);
      const items = batches.flatMap(fileItems);
      expect(items.map((item) => item.externalId)).toEqual([
        toExternalId(workbook),
      ]);
      expect(await countLocalFiles(dir)).toEqual({ count: 1, capped: false });
      expect((await collect(reconcile(session))).flat()).toEqual([
        { externalId: toExternalId(workbook), type: 'file' },
      ]);
      const doc = toDocument(items[0]) as Parameters<typeof fetchBytes>[1];
      const bytes = await fetchBytes(session, doc);
      expect(Buffer.from(bytes!)).toEqual(nativeIndex);
      expect(await parse(bytes!, items[0].mime, 'Orchard.numbers')).toContain(
        '24.5',
      );
      const physical = await collect(
        walkMirrorRoot(dir, { incomplete: false }),
      );
      expect(physical.map((entry) => entry.absPath).sort()).toEqual(
        [toExternalId(preview), toExternalId(index)].sort(),
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps an oversized Numbers package findable by name without reading its index', async () => {
    const dir = mkTmpDir();
    const workbook = path.join(dir, 'Large.numbers');
    const index = writeFile(workbook, 'Index/Document.iwa', 'placeholder');
    fs.truncateSync(index, MAX_LOCAL_BINARY_BYTES + 1);
    try {
      const session = makeSession([dir], new AbortController().signal, false);
      const items = (await collect(pull(session, null))).flatMap(fileItems);
      expect(items).toEqual([
        expect.objectContaining({
          externalId: toExternalId(workbook),
          size: MAX_LOCAL_BINARY_BYTES + 1,
          binary: null,
        }),
      ]);
      const doc = toDocument(items[0]) as Parameters<typeof fetchBytes>[1];
      expect(await fetchBytes(session, doc)).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not follow a linked index or emit previews as a fallback', async () => {
    const dir = mkTmpDir();
    const workbook = path.join(dir, 'Linked.numbers');
    const outside = mkTmpDir();
    fs.writeFileSync(path.join(outside, 'Index.zip'), nativeIndex);
    writeFile(workbook, 'preview.png', 'image');
    fs.symlinkSync(
      path.join(outside, 'Index.zip'),
      path.join(workbook, 'Index.zip'),
    );
    try {
      const session = makeSession([dir], new AbortController().signal, false);
      expect((await collect(pull(session, null))).flatMap(fileItems)).toEqual(
        [],
      );
      expect(await countLocalFiles(dir)).toEqual({ count: 0, capped: false });
      expect(
        await fetchBytes(session, {
          metadata: { absPath: workbook },
        } as unknown as Parameters<typeof fetchBytes>[1]),
      ).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('rescans and refetches an index edited inside a directory package', async () => {
    const dir = mkTmpDir();
    const workbook = path.join(dir, 'Orchard.numbers');
    const zip = await JSZip.loadAsync(nativeIndex);
    await Promise.all(
      Object.values(zip.files).map(async (entry) => {
        if (entry.dir) return;
        const output = path.join(workbook, entry.name);
        fs.mkdirSync(path.dirname(output), { recursive: true });
        fs.writeFileSync(output, await entry.async('nodebuffer'));
      }),
    );
    try {
      const session = makeSession([dir], new AbortController().signal, false);
      const batches = await collect(pull(session, null));
      const { cursor } = batches[batches.length - 1];
      const before = fs.statSync(workbook).mtimeMs;
      await sleep(20);
      const now = new Date();
      fs.utimesSync(path.join(workbook, 'Index', 'Document.iwa'), now, now);
      expect(fs.statSync(workbook).mtimeMs).toBe(before);
      const items = (await collect(pull(session, cursor))).flatMap(fileItems);
      expect(items.map((item) => item.externalId)).toEqual([
        toExternalId(workbook),
      ]);
      expect(await parse(items[0].binary!.bytes, items[0].mime)).toContain(
        'Café pears',
      );
      const doc = toDocument(items[0]) as Parameters<typeof fetchBytes>[1];
      expect(
        await parse((await fetchBytes(session, doc))!, items[0].mime),
      ).toContain('24.5');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Maildir', () => {
  it('resumes an interrupted transition without touching shared delivery paths', async () => {
    const dir = mkTmpDir();
    const mailbox = path.join(dir, 'Garden');
    const shared = path.join(mailbox, 'cur');
    const sharedDelivery = writeFile(shared, 'agenda.eml', maildirMessage);
    const localDelivery = writeFile(mailbox, 'new/agenda.eml', maildirMessage);
    const count = BATCH_SIZE + 1;
    for (let i = 0; i < count; i += 1)
      writeFile(mailbox, `new/opaque${i}`, maildirMessage);
    const session = makeSession([dir], new AbortController().signal, false);
    const src = createLocalFolderSource({
      converter: {
        expandPage: async () => ({ items: [], done: true, resume: null }),
      },
      excluded: () => [shared],
    });
    try {
      await sleep(20);
      const initial = await collect(src.pull(session, null));
      fs.mkdirSync(path.join(mailbox, 'tmp'));
      const interrupted = src
        .pull(session, initial.at(-1)!.cursor)
        [Symbol.asyncIterator]();
      const first = await interrupted.next();
      await interrupted.return?.();
      expect(first.done).toBe(false);
      expect(fileItems(first.value)).toHaveLength(BATCH_SIZE);
      const resumed = await collect(src.pull(session, first.value.cursor));
      expect(resumed.flatMap(fileItems)).toHaveLength(count + 1);
      const deletions = resumed.flatMap((page) => page.deletions ?? []);
      expect(deletions).toContainEqual({
        externalId: toExternalId(localDelivery),
        type: 'file',
      });
      expect(deletions).not.toContainEqual({
        externalId: toExternalId(sharedDelivery),
        type: 'file',
      });
      expect(await collect(src.pull(session, resumed.at(-1)!.cursor))).toEqual(
        [],
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('catches up an offline layout change without reopening unchanged deliveries on the next pull', async () => {
    const dir = mkTmpDir();
    const session = makeSession([dir], new AbortController().signal, false);
    const oldDelivery = writeFile(dir, 'Garden/new/agenda.eml', maildirMessage);
    writeFile(dir, 'Garden/new/opaque', maildirMessage);
    const temporary = writeFile(
      dir,
      'Garden/tmp/drafts/unsent.eml',
      maildirMessage,
    );
    const outside = writeFile(dir, 'Garden/tmp-not-mail/keep.txt', 'keep');
    const oldExpansion = toExternalId(path.join(dir, 'Garden/tmp/gone.zip'));
    try {
      await sleep(20);
      const initial = await collect(pull(session, null));
      expect(
        initial
          .flatMap(fileItems)
          .map((item) => item.externalId)
          .sort(),
      ).toEqual([oldDelivery, temporary, outside].map(toExternalId).sort());
      const cursor = initial.at(-1)!.cursor!;
      cursor.expansions = {
        [oldExpansion]: {
          state: 'done',
          kind: 'zip',
          v: 1,
          size: 10,
          mtimeMs: 1,
        },
      };
      await sleep(20);
      fs.mkdirSync(path.join(dir, 'Garden/cur'));
      const changed = await collect(pull(session, cursor));
      const folder = toExternalId(path.join(dir, 'Garden'));
      expect(
        changed
          .flatMap(fileItems)
          .map((item) => item.externalId)
          .sort(),
      ).toEqual([`maildir:${folder}/agenda.eml`, `maildir:${folder}/opaque`]);
      const deleted = changed
        .flatMap((batch) => batch.deletions ?? [])
        .map((ref) => ref.externalId);
      expect(deleted).toEqual(
        expect.arrayContaining(
          [oldDelivery, temporary].map(toExternalId).concat(oldExpansion),
        ),
      );
      expect(deleted).not.toContain(toExternalId(outside));
      const updated = changed.at(-1)!.cursor!;
      expect(updated.expansions).toBeUndefined();
      expect(await collect(pull(session, updated))).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(['cur', 'new', 'tmp'])(
    'migrates unchanged files when %s is the last Maildir directory created live',
    async (last) => {
      const dir = mkTmpDir();
      const mailbox = path.join(dir, 'Garden');
      const earlier = last === 'new' ? 'cur' : 'new';
      const oldDelivery = writeFile(
        mailbox,
        `${earlier}/agenda.eml`,
        maildirMessage,
      );
      writeFile(mailbox, `${earlier}/opaque`, maildirMessage);
      const temporary =
        last === 'tmp'
          ? null
          : writeFile(mailbox, 'tmp/unsent.eml', maildirMessage);
      const nested = writeFile(
        mailbox,
        `${earlier}/nested/keep.txt`,
        'ordinary',
      );
      const control = writeFile(mailbox, 'elsewhere/keep.txt', 'ordinary');
      for (const name of ['cur', 'new', 'tmp'])
        if (name !== last)
          fs.mkdirSync(path.join(mailbox, name), { recursive: true });
      const controller = new AbortController();
      const initial = await collect(
        pull(makeSession([dir], controller.signal, false), null),
      );
      const live = pull(
        makeSession([dir], controller.signal, true),
        initial.at(-1)!.cursor,
      )[Symbol.asyncIterator]();
      const ids = new Set(
        initial.flatMap(fileItems).map((item) => item.externalId),
      );
      const timeout = setTimeout(() => controller.abort(), 5_000);
      const opened = jest.spyOn(fs.promises, 'opendir');
      const subscriber = (async () => {
        for (
          let next = await live.next();
          !next.done;
          next = await live.next()
        ) {
          for (const ref of next.value.deletions ?? [])
            ids.delete(ref.externalId);
          for (const item of fileItems(next.value)) ids.add(item.externalId);
        }
      })();
      try {
        expect(ids).toContain(toExternalId(oldDelivery));
        if (temporary) expect(ids).toContain(toExternalId(temporary));
        await sleep(400);
        const observer = writeFile(dir, 'observer.txt', 'Watching');
        while (!controller.signal.aborted && !ids.has(toExternalId(observer)))
          await sleep(20);
        expect(ids).toContain(toExternalId(observer));
        opened.mockClear();
        fs.mkdirSync(path.join(mailbox, last));
        const maildir = `maildir:${toExternalId(mailbox)}`;
        const expected = new Set([
          ...[control, nested, observer].map(toExternalId),
          `${maildir}/agenda.eml`,
          `${maildir}/opaque`,
        ]);
        while (
          !controller.signal.aborted &&
          [...expected].some((id) => !ids.has(id))
        )
          await sleep(20);
        expect(ids).toEqual(expected);
        expect(opened.mock.calls.map(([dirPath]) => dirPath)).not.toContain(
          path.dirname(control),
        );
        expect(opened.mock.calls.map(([dirPath]) => dirPath)).not.toContain(
          path.dirname(nested),
        );
      } finally {
        clearTimeout(timeout);
        controller.abort();
        await subscriber;
        opened.mockRestore();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    8_000,
  );

  it('replaces v10 physical rows with delivered messages and still lists real paths', async () => {
    const dir = mkTmpDir();
    const session = makeSession([dir], new AbortController().signal, false);
    makeMaildir(path.join(dir, 'Inbox'));
    makeMaildir(path.join(dir, 'Inbox', '.Sent'));
    const draft = writeFile(dir, 'Inbox/tmp/draft.eml', maildirMessage);
    const ordinary = writeFile(dir, 'ordinary/new/notes.txt', 'ordinary');
    const oldMoved = path.join(dir, 'Inbox', 'new', 'renamed.txt');
    const movedDelivery =
      process.platform === 'win32' ? 'renamed.txt' : 'renamed.txt:2,S';
    writeFile(dir, 'ordinary/new/extensionless', maildirMessage);
    writeFile(dir, 'ordinary/tmp/notes.txt', 'ordinary tmp');
    const messages = [
      'Inbox/new/hostname#M023P54',
      'Inbox/new/opaque.pdf',
      'Inbox/cur/opaque.emlx',
      'Inbox/cur/opaque.mbox',
      'Inbox/cur/opaque.tmp',
      'Inbox/.Sent/new/extensionless',
      `Inbox/cur/${movedDelivery}`,
    ].map((name) => writeFile(dir, name, maildirMessage));
    // Stabilize filesystem timestamps before the migration captures a watermark.
    await sleep(20);
    const legacyContainer: NonNullable<LocalFolderCursor>['expansions'] = {
      [toExternalId(messages[3])]: {
        state: 'done',
        kind: 'mbox',
        v: 1,
        size: 10,
        mtimeMs: 1,
      },
    };
    const old: LocalFolderCursor = {
      roots: {
        [dir]: { completedAt: new Date(Date.now() + 60_000).toISOString() },
      },
      policyVersion: 10,
      expansions: legacyContainer,
    };

    const batches = await collect(pull(session, old));
    const oldPaths = [draft, messages[1], messages[2], messages[3], oldMoved];
    const inbox = new Map<string, DocumentInput>(
      oldPaths.map((absPath) => {
        const externalId = toExternalId(absPath);
        return [
          externalId,
          {
            externalId,
            type: 'file',
            title: 'Legacy',
            markdown: 'old content',
            metadata: { absPath },
            createdAt: null,
          },
        ];
      }),
    );
    const convert = createConverter({ log: () => {} });
    const expandedId = toExternalId(messages[3]);
    for (const batch of batches) {
      for (const item of batch.items) {
        // eslint-disable-next-line no-await-in-loop
        const doc = await convert(toDocument(item)!);
        inbox.set(doc.externalId, doc);
      }
      for (const deletion of batch.deletions ?? [])
        inbox.delete(deletion.externalId);
    }
    expect(inbox.has(expandedId)).toBe(false);
    expect(oldPaths.every((absPath) => !inbox.has(toExternalId(absPath)))).toBe(
      true,
    );
    expect(inbox.size).toBe(messages.length);
    for (const absPath of messages) {
      expect(
        [...inbox.values()].find(
          (doc) => doc.metadata?.absPath === toExternalId(absPath),
        ),
      ).toMatchObject({
        markdown: expect.stringContaining('Greenhouse volunteers.'),
        metadata: { absPath: toExternalId(absPath), mime: 'message/rfc822' },
        url: pathToFileURL(absPath).href,
      });
    }
    const refs = (await collect(reconcile(session))).flat();
    expect(refs.map((ref) => ref.externalId).sort()).toEqual(
      [
        ...inbox.keys(),
        toExternalId(ordinary),
        toExternalId(path.join(dir, 'ordinary/tmp/notes.txt')),
      ].sort(),
    );
    const mirrored = await collect(walkMirrorRoot(dir, { incomplete: false }));
    expect(mirrored.map((e) => e.absPath).sort()).toEqual(
      [
        draft,
        ordinary,
        path.join(dir, 'ordinary/tmp/notes.txt'),
        ...messages.slice(1, 4),
        ...(process.platform === 'win32'
          ? [messages[messages.length - 1]]
          : []),
      ]
        .map(toExternalId)
        .sort(),
    );
    const { cursor } = batches[batches.length - 1];
    expect(cursor?.policyVersion).toBe(FILE_POLICY_VERSION);
    expect(await collect(pull(session, cursor))).toEqual([]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('upserts the same delivery on add-first and ignores the old path’s late unlink', async () => {
    const fakeWatcher = Object.assign(new EventEmitter(), {
      close: async () => {},
    });
    jest.resetModules();
    jest.doMock('chokidar', () => ({ watch: () => fakeWatcher }));
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { pull: livePull } =
      require('../local-folder-source') as typeof import('../local-folder-source');
    const dir = mkTmpDir();
    const controller = new AbortController();
    try {
      makeMaildir(dir);
      const original = writeFile(dir, 'new/hostname.M023P54', maildirMessage);
      const flagged = path.join(
        dir,
        'cur',
        process.platform === 'win32'
          ? 'hostname.M023P54'
          : 'hostname.M023P54:2,S',
      );
      const initial = await collect(
        pull(makeSession([dir], controller.signal, false), null),
      );
      const originalId = fileItems(initial[0])[0].externalId;
      // The watcher never saw or scanned the original path.
      fs.renameSync(original, flagged);
      const it = await pastScan(
        livePull(makeSession([dir], controller.signal, true), null),
      );
      const next = it.next();
      fakeWatcher.emit('add', flagged);
      // A filtered add must fail the assertion without leaving the test waiting.
      fakeWatcher.emit('add', writeFile(dir, 'observer.txt', 'observer'));
      expect((await next).value).toMatchObject({
        items: [{ externalId: originalId, absPath: flagged }],
      });
      await it.next(); // observer

      fakeWatcher.emit('unlink', original);
      fakeWatcher.emit('change', flagged);
      expect((await it.next()).value).toMatchObject({
        items: [{ externalId: originalId, absPath: flagged }],
      });
      fs.truncateSync(flagged, MAX_LOCAL_BINARY_BYTES + 1);
      fakeWatcher.emit('change', flagged);
      expect((await it.next()).value).toMatchObject({
        items: [
          {
            externalId: originalId,
            absPath: flagged,
            binary: null,
            markdownText: null,
          },
        ],
      });
      controller.abort();
      await it.next();
    } finally {
      controller.abort();
      jest.dontMock('chokidar');
      jest.resetModules();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('shares one cur scan across a burst of unlinks without holding ordinary adds', async () => {
    const fakeWatcher = Object.assign(new EventEmitter(), {
      close: async () => {},
    });
    jest.resetModules();
    jest.doMock('chokidar', () => ({ watch: () => fakeWatcher }));
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { pull: livePull } =
      require('../local-folder-source') as typeof import('../local-folder-source');
    const dir = mkTmpDir();
    const cur = path.join(dir, 'cur');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5_000);
    makeMaildir(dir);
    const removed = Array.from({ length: 32 }, (_, i) =>
      writeFile(dir, `cur/message${i}`, maildirMessage),
    );
    writeFile(dir, 'cur/kept', maildirMessage);
    const it = livePull(makeSession([dir], controller.signal, true), null)[
      Symbol.asyncIterator
    ]();
    const open = jest.spyOn(fs.promises, 'opendir');
    try {
      await pastScan({ [Symbol.asyncIterator]: () => it });
      open.mockClear();
      const observer = writeFile(dir, 'observer.txt', 'ready');
      for (const absPath of removed) {
        fs.unlinkSync(absPath);
        fakeWatcher.emit('unlink', absPath);
      }
      fakeWatcher.emit('add', observer);
      const deletions: string[] = [];
      let firstPath: string | undefined;
      let sawObserver = false;
      for (let batch = await it.next(); !batch.done; batch = await it.next()) {
        const item = fileItems(batch.value)[0];
        if (deletions.length === 0) firstPath ??= item?.absPath;
        sawObserver ||= item?.absPath === observer;
        for (const ref of batch.value.deletions ?? [])
          deletions.push(ref.externalId);
        if (deletions.length === removed.length && sawObserver) break;
      }
      expect(deletions).toHaveLength(removed.length);
      expect(
        open.mock.calls.filter(([candidate]) => candidate === cur),
      ).toHaveLength(1);
      expect(firstPath).toBe(observer);
    } finally {
      clearTimeout(timeout);
      controller.abort();
      await it.return?.();
      open.mockRestore();
      jest.dontMock('chokidar');
      jest.resetModules();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('archives opaque deliveries when a whole nested mailbox vanishes', async () => {
    const dir = mkTmpDir();
    const mailbox = path.join(dir, 'Inbox', '.Sent');
    const controller = new AbortController();
    makeMaildir(mailbox);
    writeFile(mailbox, 'new/opaque.tmp', maildirMessage);
    writeFile(mailbox, 'cur/opaque.swp', maildirMessage);
    const it = pull(makeSession([dir], controller.signal, true), null)[
      Symbol.asyncIterator
    ]();
    const timeout = setTimeout(() => controller.abort(), 8_000);
    try {
      const initial = await collect(
        pull(makeSession([dir], controller.signal, false), null),
      );
      const wanted = new Set(
        initial.flatMap(fileItems).map((item) => item.externalId),
      );
      expect(wanted.size).toBe(2);
      await pastScan({ [Symbol.asyncIterator]: () => it });
      await sleep(600);
      const observer = writeFile(dir, 'observer.txt', 'ready');
      let ready = false;
      for (let batch = await it.next(); !batch.done; batch = await it.next()) {
        if (fileItems(batch.value).some((item) => item.absPath === observer)) {
          ready = true;
          break;
        }
      }
      expect(ready).toBe(true);
      fs.rmSync(mailbox, { recursive: true, force: true });
      while (wanted.size > 0) {
        const batch = await it.next();
        if (batch.done) break;
        for (const ref of batch.value.deletions ?? [])
          wanted.delete(ref.externalId);
      }
      expect(wanted.size).toBe(0);
    } finally {
      clearTimeout(timeout);
      controller.abort();
      await it.return?.();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 12_000);

  it('reuses all 150 delivery identities after offline flag moves', async () => {
    const dir = mkTmpDir();
    const session = makeSession([dir], new AbortController().signal, false);
    makeMaildir(dir);
    try {
      const names = Array.from(
        { length: 150 },
        (_, index) => `delivery.${index}`,
      );
      const portable = process.platform === 'win32';
      for (const name of names)
        writeFile(
          dir,
          portable ? `new/${name}` : `cur/${name}:2,S`,
          maildirMessage,
        );
      await sleep(20);
      const first = await collect(pull(session, null));
      const originals = new Set(
        first.flatMap(fileItems).map((item) => item.externalId),
      );
      expect(originals.size).toBe(150);
      await sleep(20);
      for (const name of names)
        fs.renameSync(
          path.join(dir, portable ? `new/${name}` : `cur/${name}:2,S`),
          path.join(dir, portable ? `cur/${name}` : `cur/${name}:2,RS`),
        );
      const { cursor } = first[first.length - 1];
      const moved = (await collect(pull(session, cursor))).flatMap(fileItems);
      expect(new Set(moved.map((item) => item.externalId))).toEqual(originals);
      expect(moved.every((item) => item.absPath.includes('/cur/'))).toBe(true);
      const refs = (await collect(reconcile(session))).flat();
      expect(new Set(refs.map((ref) => ref.externalId))).toEqual(originals);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('live watcher — a change event that fails the post-stat policy check', () => {
  it('indexes photo.jpg, then a change event on a file grown past the image cap archives it instead of leaving a stale row', async () => {
    // NOTE ON THE BRIEF: it describes this scenario as "rename/change [the
    // file] to an ignored archive candidate". That literal case is
    // unreachable through the watcher: onEvent's isIngestible(path) pre-filter
    // (watch.ts) denies archive EXTENSIONS unconditionally, for every event
    // kind including 'add'/'change', so a renamed-to-.7z path never even
    // reaches buildItem — emitting it would just hang this test. The
    // reachable equivalent — and the actual new code path this task adds —
    // is a file whose EXTENSION still passes that coarse pre-filter but
    // whose SIZE (only knowable after stat, which is exactly what changed)
    // now fails decideLocalFile's cap check. An oversized image exercises
    // the identical buildItem-returns-null branch. (An oversized TEXT file no
    // longer does: documents over their eager cap are name-only rows.)
    class FakeWatcher extends EventEmitter {
      closed = false;

      close = jest.fn(async () => {
        this.closed = true;
      });
    }
    const fakeWatcher = new FakeWatcher();

    jest.resetModules();
    jest.doMock('chokidar', () => ({ watch: jest.fn(() => fakeWatcher) }));
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { pull: livePull } =
      require('../local-folder-source') as typeof import('../local-folder-source');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { MAX_LOCAL_IMAGE_BYTES } =
      require('@shared/file-indexability') as typeof import('@shared/file-indexability');

    const dir = mkTmpDir();
    const controller = new AbortController();
    const session = makeSession([dir], controller.signal, true);
    const it = await pastScan(livePull(session, null));

    const p = writeFile(dir, 'photo.jpg', 'hello');
    const expectedExternalId = toExternalId(p);

    const p1 = it.next();
    fakeWatcher.emit('add', p);
    const r1 = await p1;
    expect(r1.value?.items).toHaveLength(1);
    expect(r1.value?.deletions).toBeUndefined();

    // Grow the SAME path past the image cap — sparse, no real disk write —
    // then re-fire the SAME path as a 'change' event.
    const fd = fs.openSync(p, 'r+');
    fs.ftruncateSync(fd, MAX_LOCAL_IMAGE_BYTES + 1);
    fs.closeSync(fd);
    const p2 = it.next();
    fakeWatcher.emit('change', p);
    const r2 = await p2;
    expect(r2.value?.items).toEqual([]);
    expect(r2.value?.deletions).toEqual([
      { externalId: expectedExternalId, type: 'file' },
    ]);

    const p3 = it.next();
    controller.abort();
    await p3;

    jest.dontMock('chokidar');
    jest.resetModules();
  });
});

// The bug that cost two out-of-memory crashes. A CrossOver bottle under a
// user's Documents root symlinked `…/crossover/Documents` back to
// `~/Documents`; chokidar walked the cycle and turned ~9.9k real files into
// 3.7M documents. Reconcile then had millions of docs to archive that the
// scanner would never list again — first killing the DB worker, then the main
// process.
//
// The invariant is parity: the watcher and the scanner must enumerate the
// SAME set. chokidar's own `followSymlinks: false` does NOT provide it — it
// only reports the link instead of its target while readdirp still descends
// (on this fixture: 17 phantom adds with the option on, 32 with it off, the
// walk ending only when the OS returns ELOOP). Hence the explicit guard.
describe('watch enumeration parity (symlink cycles)', () => {
  it('enumerates exactly what the scanner lists, through a self-referential symlink', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const chokidar = require('chokidar') as typeof import('chokidar');
    const { WATCH_ENUMERATION_OPTIONS } =
      require('../watch') as typeof import('../watch');
    const { walkRoot } = require('../scanner') as typeof import('../scanner');

    const dir = mkTmpDir();
    fs.mkdirSync(path.join(dir, 'sub'));
    fs.writeFileSync(path.join(dir, 'a.txt'), 'a');
    fs.writeFileSync(path.join(dir, 'sub', 'b.txt'), 'b');
    // The cycle: sub/loop -> the root itself.
    fs.symlinkSync(dir, path.join(dir, 'sub', 'loop'));
    // And a symlink to a FILE — the scanner drops these too, so the watcher
    // must as well, or every one becomes a document reconcile can't re-list.
    fs.symlinkSync(path.join(dir, 'a.txt'), path.join(dir, 'linkfile.txt'));

    const scanned = (await collect(walkRoot(dir)))
      .map((e) => e.absPath.slice(dir.length))
      .sort();

    const watcher = chokidar.watch([dir], {
      ...WATCH_ENUMERATION_OPTIONS,
      ignoreInitial: false, // we are checking the walk itself
    });
    const seen: string[] = [];
    watcher.on('add', (p: string) => seen.push(p.slice(dir.length)));
    await new Promise<void>((resolve) => {
      watcher.on('ready', () => resolve());
    });
    await watcher.close();

    expect(seen.sort()).toEqual(scanned);
    expect(scanned).toEqual(['/a.txt', '/sub/b.txt']);
    // Belt and braces: not one path may have gone through the loop.
    expect(seen.some((p) => p.includes('loop'))).toBe(false);
  }, 20_000);
});

describe('ingestion allowlist parity (scanner vs watcher)', () => {
  /** One fixture, used by both halves: a mix of ingestible and not. */
  function mkMixedFixture(): { dir: string; ingestible: string[] } {
    const dir = mkTmpDir();
    fs.mkdirSync(path.join(dir, 'shadercache'));
    fs.mkdirSync(path.join(dir, 'Horos.noindex'));
    for (const f of [
      'notes.md',
      'report.pdf',
      'photo.jpg',
      'config.json',
      'mail.eml',
      'shadercache/000.scache',
      'shadercache/000.bin',
      'Horos.noindex/scan.jpg',
      'save.eu5',
      'archive.7z',
      '.env',
    ]) {
      fs.writeFileSync(path.join(dir, f), 'x');
    }
    return {
      dir,
      ingestible: [
        '/config.json',
        '/mail.eml',
        '/notes.md',
        '/photo.jpg',
        '/report.pdf',
      ],
    };
  }

  it('the scanner lists only ingestible files, and countFiles agrees', async () => {
    const { walkRoot, countFiles } =
      require('../scanner') as typeof import('../scanner');
    const { dir, ingestible } = mkMixedFixture();

    const scanned = (await collect(walkRoot(dir)))
      .map((e) => e.absPath.slice(dir.length))
      .sort();
    expect(scanned).toEqual(ingestible);

    // The add-folder preview must report the number of documents the folder
    // would actually produce — a pre-filter count would promise 11 and
    // deliver 5.
    expect((await countFiles(dir)).count).toBe(ingestible.length);
  }, 20_000);

  it('the watcher emits for exactly the files the scanner lists', async () => {
    const { walkRoot } = require('../scanner') as typeof import('../scanner');
    const { startWatcher } = require('../watch') as typeof import('../watch');
    const { dir, ingestible } = mkMixedFixture();

    // The watcher runs with ignoreInitial, so drive it with LIVE events:
    // start it over an empty dir, then create the same mix underneath it.
    const live = mkTmpDir();
    const ctl = new AbortController();
    const watcher = startWatcher([live], ctl.signal);
    const seen: string[] = [];
    const pump = (async () => {
      while (!ctl.signal.aborted) {
        for (let ev = watcher.take(); ev; ev = watcher.take())
          if (ev.kind !== 'maildir-unlinks')
            seen.push(toExternalId(ev.absPath).slice(live.length));
        // eslint-disable-next-line no-await-in-loop
        await watcher.wait();
      }
      await watcher.close();
    })();

    await sleep(600); // chokidar's initial walk of an empty dir
    fs.mkdirSync(path.join(live, 'shadercache'));
    fs.mkdirSync(path.join(live, 'Horos.noindex'));
    for (const f of [
      'notes.md',
      'report.pdf',
      'photo.jpg',
      'config.json',
      'mail.eml',
      'shadercache/000.scache',
      'shadercache/000.bin',
      'Horos.noindex/scan.jpg',
      'save.eu5',
      'archive.7z',
      '.env',
    ]) {
      fs.writeFileSync(path.join(live, f), 'x');
    }
    await sleep(2500);
    ctl.abort();
    await pump;

    expect([...new Set(seen)].sort()).toEqual(ingestible);
    // and the scanner, walking the same tree, agrees exactly
    const scanned = (await collect(walkRoot(dir)))
      .map((e) => e.absPath.slice(dir.length))
      .sort();
    expect([...new Set(seen)].sort()).toEqual(scanned);
  }, 30_000);
});

describe('manageFolders', () => {
  function channelPicking(ids: string[]): {
    channel: FolderSelectionChannel;
    specs: FolderPickerSpec[];
  } {
    const specs: FolderPickerSpec[] = [];
    return {
      specs,
      channel: {
        status: () => {},
        pickFolders: async (spec) => {
          specs.push(spec);
          return ids.map((id) => ({
            id,
            name: path.basename(id) || id,
            hasChildren: false,
          }));
        },
      },
    };
  }

  function sessionFor(account: Account): Session {
    return {
      saveCredentials: async () => {},
      account,
      signal: new AbortController().signal,
      credentials: async () => null,
      log: () => {},
    };
  }

  it('opens preselected with the current roots and purpose manage', async () => {
    const dirA = mkTmpDir();
    const dirB = mkTmpDir();
    fs.mkdirSync(path.join(dirA, 'child'));
    const session = sessionFor(makeAccount([dirA, dirB]));
    const { channel, specs } = channelPicking([dirA, dirB]);

    // The descriptor flag is what makes the Tracked folders card and
    // `accounts:start-manage-folders` reachable at all; assert it next to the
    // method it gates rather than leaving a Produces claim untested.
    expect(localFolderSource.descriptor.folderScope).toBe(true);
    expect(localFolderSource.reauthenticate).toBeUndefined();

    await localFolderSource.manageFolders!(session, channel);

    expect(specs[0].purpose).toBe('manage');
    expect(specs[0].selected).toEqual([
      { id: dirA, name: path.basename(dirA), hasChildren: true },
      { id: dirB, name: path.basename(dirB), hasChildren: false },
    ]);
  });

  it('keeps retained watermarks, drops removed roots, leaves added roots absent, and archives only the uncovered removal', async () => {
    const dirA = mkTmpDir();
    const dirB = mkTmpDir();
    const dirC = mkTmpDir();
    const account = makeAccount([dirA, dirB], { watch: false });
    account.cursor = {
      roots: {
        [dirA]: { completedAt: '2026-01-01T00:00:00.000Z' },
        [dirB]: { completedAt: '2026-01-02T00:00:00.000Z' },
      },
    };
    const before = JSON.stringify(account.config);
    const { channel } = channelPicking([dirA, dirC]); // B removed, C added

    const update = await localFolderSource.manageFolders!(
      sessionFor(account),
      channel,
    );

    expect(
      (update.config.folderRoots as FolderRootSelection[]).map((r) => r.id),
    ).toEqual([dirA, dirC]);
    // Unrelated config survives a scope edit. (Whether `paths` is present is
    // NOT asserted on the source's own output: A-2 makes this source silent
    // about the mirror, not a stripper of it — the two folderScopedConfig
    // unit tests in folder-roots.test.ts pin both halves of that rule.)
    expect(update.config.watch).toBe(false);

    // DECISIONS R8: dirB is removed and no retained root covers it, so its
    // scope_root_id is the ONE value applyFolderScope may archive. dirA is
    // retained and dirC is new — neither appears. B-7: dirA/dirB/dirC are the
    // fixture's own strings, so the two toEqual assertions above and here
    // pin that a root id survives the whole round trip BYTE-IDENTICAL to the
    // spelling `scope_root_id` was stamped with — no re-resolution, no
    // trailing-separator strip, no case fold at any layer.
    expect(update.archiveScopeRootIds).toEqual([dirB]);
    // C-46/D5: nothing to re-attribute — no retained root covers dirB, which
    // is precisely why it is archived instead. The two arrays are a PARTITION
    // of the removed roots, so a removal shows up in exactly one of them.
    expect(update.reattributeScopeRoots).toEqual([]);
    // DECISIONS C-1: the field exists and is optional; this source omits it.
    // C-34: core does not act on the flag in this train either way — the
    // store input no longer carries it and the engine does not forward it —
    // so the omission is both this source's intent and the effective
    // behaviour for every source.
    expect(update.archiveNullScoped).toBeUndefined();

    const cursor = update.cursor as RootsCursor;
    expect(Object.keys(cursor.roots)).toEqual([dirA]);
    expect(cursor.roots[dirA].completedAt).toBe('2026-01-01T00:00:00.000Z');

    // Persists nothing — core owns the durable write (applyFolderScope).
    expect(JSON.stringify(account.config)).toBe(before);
    expect(Object.keys((account.cursor as RootsCursor).roots).sort()).toEqual(
      [dirA, dirB].sort(),
    );
  });

  it('RE-ATTRIBUTES rather than archiving when a removed root is still covered by a retained parent (C-46/D5)', async () => {
    // The case DECISIONS R8 exists for, end to end. The account tracks a
    // subfolder; the user widens the selection to its parent. The subfolder
    // "disappears" from folderRoots, but every one of its documents is still
    // in scope — a core-side set-difference would archive the whole subtree.
    const parent = mkTmpDir();
    const sub = path.join(parent, 'sub');
    fs.mkdirSync(sub);
    const account = makeAccount([sub], { watch: false });
    account.cursor = {
      roots: { [sub]: { completedAt: '2026-01-01T00:00:00.000Z' } },
    };
    const { channel } = channelPicking([parent]);

    const update = await localFolderSource.manageFolders!(
      sessionFor(account),
      channel,
    );

    expect(update.archiveScopeRootIds).toEqual([]);
    // C-46/D5 — and an empty archive set alone is NOT enough. Saying nothing
    // leaves every one of those documents stamped with `sub` forever (nothing
    // re-stamps a live row), so a later save that removes `parent` would not
    // match them and they would stay searchable outside the selection. The
    // source has real paths, so it can decide containment locally and say
    // which retained root they now belong to.
    expect(update.reattributeScopeRoots).toEqual([{ from: sub, to: parent }]);
    expect(
      (update.config.folderRoots as FolderRootSelection[]).map((r) => r.id),
    ).toEqual([parent]);
    // `parent` is a NEW key, so it is absent from the pruned cursor and the
    // next pull() backfills the whole (now wider) tree.
    expect((update.cursor as RootsCursor).roots).toEqual({});
  });

  it('the returned cursor makes the next pull backfill only the added root', async () => {
    const dirA = mkTmpDir();
    const dirC = mkTmpDir();
    writeFile(dirA, 'a.txt', 'a');
    writeFile(dirC, 'c.txt', 'c');
    await sleep(20);

    const account = makeAccount([dirA], { watch: false });
    account.cursor = {
      roots: { [dirA]: { completedAt: new Date().toISOString() } },
    };
    const { channel } = channelPicking([dirA, dirC]);
    const update = await localFolderSource.manageFolders!(
      sessionFor(account),
      channel,
    );

    const controller = new AbortController();
    const after = makeSessionWithConfig(update.config, controller.signal);
    const batches = await collect(
      pull(after, update.cursor as LocalFolderCursor),
    );
    const items = batches.flatMap(fileItems);

    expect(items.map((i) => i.externalId)).toEqual([
      toExternalId(path.join(dirC, 'c.txt')),
    ]);
    expect(batches.some((b) => b.phase === 'backfill')).toBe(true);
  });

  it('a newly added root does not override the strict file-indexability policy', async () => {
    // Spec invariant 15 (DECISIONS A-10). Adding a folder widens SCOPE; it
    // never widens what is ingestible. The junk types mirror the proven
    // fixture in `pull — strict indexability policy`
    // (local-folder-source.test.ts:645-677): .7z is ignored at every size,
    // .scache has no pipeline at all.
    const dirA = mkTmpDir();
    const dirC = mkTmpDir();
    writeFile(dirA, 'a.txt', 'a');
    writeFile(dirC, 'notes.txt', 'indexable');
    writeFile(dirC, 'backup.7z', '0123456789');
    writeFile(dirC, 'unknown.scache', '0123456789');
    await sleep(20);

    const account = makeAccount([dirA], { watch: false });
    account.cursor = {
      roots: { [dirA]: { completedAt: new Date().toISOString() } },
    };
    const { channel } = channelPicking([dirA, dirC]);
    const update = await localFolderSource.manageFolders!(
      sessionFor(account),
      channel,
    );

    const controller = new AbortController();
    const after = makeSessionWithConfig(update.config, controller.signal);
    const items = (
      await collect(pull(after, update.cursor as LocalFolderCursor))
    ).flatMap(fileItems);

    expect(items.map((i) => i.externalId)).toEqual([
      toExternalId(path.join(dirC, 'notes.txt')),
    ]);
  });

  it('refuses an empty selection', async () => {
    const dirA = mkTmpDir();
    const { channel } = channelPicking([]);
    await expect(
      localFolderSource.manageFolders!(
        sessionFor(makeAccount([dirA])),
        channel,
      ),
    ).rejects.toThrow(/folder path is required/);
  });

  it('refuses a root that has vanished from disk', async () => {
    const dirA = mkTmpDir();
    const gone = path.join(dirA, 'gone');
    const { channel } = channelPicking([dirA, gone]);
    await expect(
      localFolderSource.manageFolders!(
        sessionFor(makeAccount([dirA])),
        channel,
      ),
    ).rejects.toThrow(/does not exist/);
  });
});

describe('scopeRootId attribution', () => {
  it('stamps every backfilled item with its own configured root, and toDocument carries it', async () => {
    const dirA = mkTmpDir();
    const dirB = mkTmpDir();
    writeFile(dirA, 'a.txt', 'a');
    writeFile(dirB, 'b.txt', 'b');
    const controller = new AbortController();
    const session = makeSession([dirA, dirB], controller.signal, false);

    const items = (await collect(pull(session, null))).flatMap(fileItems);
    const byName = new Map(items.map((i) => [path.basename(i.absPath), i]));

    expect(byName.get('a.txt')!.scopeRootId).toBe(dirA);
    expect(byName.get('b.txt')!.scopeRootId).toBe(dirB);

    const doc = localFolderSource.toDocument(
      byName.get('a.txt')!,
    ) as DocumentInput;
    expect(doc.scopeRootId).toBe(dirA);
    // Attribution is by the OS-NATIVE metadata.absPath prefix, never the
    // posix-ized externalId — the latter mis-matches every root on Windows.
    expect(doc.metadata.absPath).toBe(path.join(dirA, 'a.txt'));
  });

  it('stamps incrementally rescanned items too', async () => {
    const dir = mkTmpDir();
    const abs = writeFile(dir, 'a.txt', 'a');
    const controller = new AbortController();
    const session = makeSession([dir], controller.signal, false);
    const cursor: LocalFolderCursor = {
      roots: {
        [dir]: { completedAt: new Date(Date.now() - 60_000).toISOString() },
      },
    };
    fs.writeFileSync(abs, 'a updated');

    const batches = await collect(pull(session, cursor));
    const items = batches.flatMap(fileItems);

    expect(items).toHaveLength(1);
    expect(items[0].scopeRootId).toBe(dir);
    expect(batches.some((b) => b.phase === 'live')).toBe(true);
  });

  it('toDocument omits scopeRootId entirely when the item carries none', () => {
    const doc = localFolderSource.toDocument({
      absPath: '/tmp/x/a.txt',
      externalId: '/tmp/x/a.txt',
      size: 1,
      mtimeIso: new Date().toISOString(),
      createdIso: new Date().toISOString(),
      ext: 'txt',
      mime: 'text/plain',
      markdownText: 'a',
      binary: null,
    }) as DocumentInput;
    // Not `undefined` — ABSENT. The store writes NULL for a missing field
    // (DECISIONS R5); an explicit `scopeRootId: undefined` key would travel
    // through the worker boundary as a present-but-empty column value.
    expect('scopeRootId' in doc).toBe(false);
  });
});

describe('live watcher — scope attribution', () => {
  it('stamps the covering root, and tolerates an event under NO root by yielding a NULL-scoped item', async () => {
    class FakeWatcher extends EventEmitter {
      closed = false;

      close = jest.fn(async () => {
        this.closed = true;
      });
    }
    const fakeWatcher = new FakeWatcher();

    jest.resetModules();
    jest.doMock('chokidar', () => ({ watch: jest.fn(() => fakeWatcher) }));
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { pull: livePull } =
      require('../local-folder-source') as typeof import('../local-folder-source');

    const dir = mkTmpDir();
    const outside = mkTmpDir();
    const controller = new AbortController();
    const log = jest.fn();
    const session: Session = {
      ...makeSession([dir], controller.signal, true),
      log,
    };
    const it = await pastScan(livePull(session, null));

    const inside = writeFile(dir, 'inside.txt', 'in');
    const p1 = it.next();
    fakeWatcher.emit('add', inside);
    const r1 = await p1;
    expect(r1.value?.items[0].scopeRootId).toBe(dir);
    expect((r1.value?.cursor as RootsCursor).roots[dir]).toBeDefined();

    // DECISIONS R5 / watch.ts's rootOf: an event resolving under NO
    // configured root is DELIBERATELY still yielded. It must produce a
    // NULL-scoped document — never a throw (a throw lands in engine.ts's
    // per-batch loop, burns the 5-retry ladder and parks the account in
    // status 'error'), and never a warn here: the single warn
    // {accountId, source, externalId} is the engine's, at store time.
    const stray = writeFile(outside, 'stray.txt', 'out');
    const p2 = it.next();
    fakeWatcher.emit('add', stray);
    const r2 = await p2;

    expect(r2.done).toBe(false);
    expect(r2.value?.items).toHaveLength(1);
    expect(r2.value?.items[0].externalId).toBe(toExternalId(stray));
    expect(r2.value?.items[0].scopeRootId).toBeUndefined();
    const doc = localFolderSource.toDocument(
      r2.value!.items[0],
    ) as DocumentInput;
    expect('scopeRootId' in doc).toBe(false);
    // No watermark advanced: the unattributable event leaves the cursor alone.
    expect(Object.keys((r2.value?.cursor as RootsCursor).roots)).toEqual([dir]);
    expect(log).not.toHaveBeenCalled();

    const p3 = it.next();
    controller.abort();
    const r3 = await p3;
    expect(r3.done).toBe(true);
    expect(fakeWatcher.closed).toBe(true);

    jest.dontMock('chokidar');
    jest.resetModules();
  });
});

// alpha-cent#182: enumeration streams — nothing waits on, or holds, a whole
// root's listing.
describe('bounded enumeration', () => {
  afterEach(() => jest.restoreAllMocks());

  it('yields the first backfill batch before stating the rest of the tree', async () => {
    const dir = mkTmpDir();
    for (let d = 0; d < 3; d += 1)
      for (let f = 0; f < 100; f += 1) writeFile(dir, `d${d}/f${f}.txt`, 'x');
    const lstat = jest.spyOn(fs.promises, 'lstat');
    const session = makeSession([dir], new AbortController().signal, false);

    const batches = pull(session, null)[Symbol.asyncIterator]();
    const first = await batches.next();
    expect(first.value.items).toHaveLength(BATCH_SIZE);
    // The estimate saw the whole tree, without a stat per file: this batch
    // and the one read ahead to learn it was not the last are all that cost.
    expect(first.value.estimateTotal).toBe(300);
    expect(lstat.mock.calls.length).toBeLessThanOrEqual(2 * BATCH_SIZE + 1);
    await batches.return?.(undefined);
  });

  it('reconcile pages each root as it walks it, never the whole account at once', async () => {
    const small = mkTmpDir();
    for (let i = 0; i < 10; i += 1) writeFile(small, `a${i}.txt`, 'x');
    const big = mkTmpDir();
    for (let i = 0; i < 600; i += 1) writeFile(big, `d${i % 6}/b${i}.txt`, 'x');
    const lstat = jest.spyOn(fs.promises, 'lstat');
    const session = makeSession([small, big], new AbortController().signal);

    const pages = reconcile(session)[Symbol.asyncIterator]();
    const first = await pages.next();
    expect(first.value).toHaveLength(10);
    expect(lstat).toHaveBeenCalledTimes(10); // `big` not walked yet
    const rest: number[] = [];
    for (let n = await pages.next(); !n.done; n = await pages.next())
      rest.push(n.value.length);
    expect(rest).toEqual([500, 100]);
  });

  it('an incremental rescan advances the watermark only on its last batch', async () => {
    const dir = mkTmpDir();
    for (let i = 0; i < 60; i += 1) writeFile(dir, `f${i}.txt`, 'x');
    const sinceIso = new Date(Date.now() - 60_000).toISOString();
    const since: LocalFolderCursor = {
      roots: { [dir]: { completedAt: sinceIso } },
      policyVersion: FILE_POLICY_VERSION,
    };
    const session = makeSession([dir], new AbortController().signal, false);

    const batches = await collect(pull(session, since));

    expect(batches.map((b) => b.items.length)).toEqual([BATCH_SIZE, 10]);
    // Committed with the new watermark, a crash right after the first batch
    // would leave the other ten files older than it and never rescanned.
    expect(batches[0].cursor).toEqual(since);
    const last = batches[1].cursor as RootsCursor;
    expect(last.roots[dir].completedAt > sinceIso).toBe(true);
  });

  it('stops before any batch when aborted during the estimate walk', async () => {
    const dir = mkTmpDir();
    writeFile(dir, 'a.txt', 'x');
    const controller = new AbortController();
    controller.abort();
    const session = makeSession([dir], controller.signal, false);

    expect(await collect(pull(session, null))).toEqual([]);
  });
});

describe('policy recovery (FILE_POLICY_VERSION in the cursor)', () => {
  const sparse = (dir: string, name: string, size: number): string => {
    const abs = path.join(dir, name);
    const fd = fs.openSync(abs, 'w');
    fs.ftruncateSync(fd, size); // sparse, no real disk use
    fs.closeSync(fd);
    return abs;
  };
  // A watermark in the future: the mtime/ctime filter alone finds nothing.
  const future = () => new Date(Date.now() + 60_000).toISOString();
  const names = (batches: Array<{ items: LocalFolderItem[] }>) =>
    batches.flatMap((b) => fileItems(b).map((i) => path.basename(i.absPath)));
  const versionOf = (c: unknown) =>
    (c as { policyVersion?: number } | null)?.policyVersion;

  it('an old cursor emits an unchanged .msg the old policy ignored', async () => {
    const root = mkTmpDir();
    fs.copyFileSync(
      path.join(
        __dirname,
        '../../../core/engine/__tests__/fixtures/msg/plain.msg',
      ),
      path.join(root, 'mail.msg'),
    );
    const old: LocalFolderCursor = {
      roots: { [root]: { completedAt: future() } },
    };
    const batches = await collect(
      pull(makeSession([root], new AbortController().signal, false), old),
    );
    const items = batches.flatMap(fileItems);
    expect(items.map((i) => path.basename(i.absPath))).toEqual(['mail.msg']);
    expect(items[0].binary).not.toBeNull(); // eager bytes, converted at commit
  });

  it('recovers unchanged MHTML files from a v8 cursor and converts their root page', async () => {
    const root = mkTmpDir();
    const fixture = path.join(
      __dirname,
      '../../../core/converter/__tests__/fixtures/formats/start-root.mhtml',
    );
    for (const filename of ['page.mht', 'page.mhtml']) {
      fs.copyFileSync(fixture, path.join(root, filename));
    }
    writeFile(root, 'unchanged.html', '<p>Already indexed</p>');
    // Let the filesystem timestamps settle before capturing the new watermark.
    await sleep(20);
    const old: LocalFolderCursor = {
      roots: { [root]: { completedAt: future() } },
      policyVersion: 8,
    };
    const session = makeSession([root], new AbortController().signal, false);
    const batches = await collect(pull(session, old));
    const items = batches.flatMap(fileItems);
    expect(names(batches).sort()).toEqual(['page.mht', 'page.mhtml']);
    const convert = createConverter({ log: () => {} });
    const converted = await Promise.all(
      items.map((item) => convert(toDocument(item)!)),
    );
    expect(converted.map((doc) => doc.markdown)).toEqual([
      '# Café\n\nPrice: **€5**.',
      '# Café\n\nPrice: **€5**.',
    ]);
    const cursor = batches[batches.length - 1].cursor as LocalFolderCursor;
    expect(versionOf(cursor)).toBe(FILE_POLICY_VERSION);
    expect(names(await collect(pull(session, cursor)))).toEqual([]);
  });

  it('recovers unchanged Safari WebArchives from a v9 cursor', async () => {
    const root = mkTmpDir();
    fs.copyFileSync(
      path.join(
        __dirname,
        '../../../core/converter/__tests__/fixtures/formats/reading.webarchive',
      ),
      path.join(root, 'Reading.WEBARCHIVE'),
    );
    writeFile(root, 'unchanged.html', '<p>Already indexed</p>');
    await sleep(20);
    const old: LocalFolderCursor = {
      roots: { [root]: { completedAt: future() } },
      policyVersion: 9,
    };
    const session = makeSession([root], new AbortController().signal, false);
    const batches = await collect(pull(session, old));
    const items = batches.flatMap(fileItems);
    expect(names(batches)).toEqual(['Reading.WEBARCHIVE']);
    const input = toDocument(items[0])!;
    expect(input.binary?.mime).toBe('application/x-webarchive');
    const convert = createConverter({ log: () => {} });
    expect((await convert(input)).markdown).toBe(
      '# Reading Room\n\nCafé notes.',
    );
    const cursor = batches[batches.length - 1].cursor as LocalFolderCursor;
    expect(versionOf(cursor)).toBe(FILE_POLICY_VERSION);
    expect(names(await collect(pull(session, cursor)))).toEqual([]);
  });

  it('an old cursor emits only newly admitted files once, then stamps policyVersion', async () => {
    const root = mkTmpDir();
    // 3 small pdfs already indexed + 1 sparse 60 MiB pdf the old policy dropped
    for (const n of ['a', 'b', 'c']) writeFile(root, `${n}.pdf`, `%PDF ${n}`);
    sparse(root, 'big.pdf', 60 * 1024 * 1024);
    const old: LocalFolderCursor = {
      roots: { [root]: { completedAt: future() } },
    };
    const batches = await collect(
      pull(makeSession([root], new AbortController().signal, false), old),
    );
    expect(names(batches)).toEqual(['big.pdf']);
    expect(versionOf(batches[batches.length - 1].cursor)).toBe(
      FILE_POLICY_VERSION,
    );
  });

  it('mixed cursor: an old root is recovered even though a new root backfilled this cycle', async () => {
    const root = mkTmpDir();
    const fresh = mkTmpDir();
    writeFile(fresh, 'n.txt', 'hello');
    sparse(root, 'big.pdf', 60 * 1024 * 1024);
    const old: LocalFolderCursor = {
      roots: { [root]: { completedAt: future() } },
    };
    const batches = await collect(
      pull(
        makeSession([root, fresh], new AbortController().signal, false),
        old,
      ),
    );
    expect(names(batches)).toEqual(
      expect.arrayContaining(['big.pdf', 'n.txt']),
    );
    expect(versionOf(batches[batches.length - 1].cursor)).toBe(
      FILE_POLICY_VERSION,
    );
  });

  it('a current cursor emits nothing', async () => {
    const root = mkTmpDir();
    sparse(root, 'big.pdf', 60 * 1024 * 1024);
    const cur: LocalFolderCursor = {
      roots: { [root]: { completedAt: future() } },
      policyVersion: FILE_POLICY_VERSION,
    };
    const batches = await collect(
      pull(makeSession([root], new AbortController().signal, false), cur),
    );
    expect(batches.flatMap(fileItems)).toEqual([]);
  });

  it('a fresh backfill stamps policyVersion', async () => {
    const root = mkTmpDir();
    writeFile(root, 'a.txt', 'hi');
    const batches = await collect(
      pull(makeSession([root], new AbortController().signal, false), null),
    );
    expect(versionOf(batches[batches.length - 1].cursor)).toBe(
      FILE_POLICY_VERSION,
    );
  });

  it('the stamp is never committed mid-walk: intermediate batches keep the old version', async () => {
    const root = mkTmpDir();
    for (let i = 0; i < BATCH_SIZE + 5; i += 1)
      sparse(root, `big${i}.pdf`, 30 * 1024 * 1024);
    const old: LocalFolderCursor = {
      roots: { [root]: { completedAt: future() } },
    };
    const batches = await collect(
      pull(makeSession([root], new AbortController().signal, false), old),
    );
    expect(names(batches)).toHaveLength(BATCH_SIZE + 5);
    expect(batches.slice(0, -1).map((b) => versionOf(b.cursor))).not.toContain(
      FILE_POLICY_VERSION,
    );
    expect(versionOf(batches[batches.length - 1].cursor)).toBe(
      FILE_POLICY_VERSION,
    );
  });

  it('pruning a removed root keeps policyVersion', async () => {
    const a = mkTmpDir();
    const gone = mkTmpDir();
    const cur: LocalFolderCursor = {
      roots: {
        [a]: { completedAt: future() },
        [gone]: { completedAt: future() },
      },
      policyVersion: FILE_POLICY_VERSION,
    };
    const batches = await collect(
      pull(makeSession([a], new AbortController().signal, false), cur),
    );
    expect(batches).toHaveLength(1); // the prune's cursor-only batch
    expect(batches[0].cursor).toEqual({
      roots: { [a]: { completedAt: expect.any(String) } },
      policyVersion: FILE_POLICY_VERSION,
    });
  });
});
