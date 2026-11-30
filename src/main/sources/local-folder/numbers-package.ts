import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

import JSZip from 'jszip';

import {
  MAX_LOCAL_BINARY_BYTES,
  NOINDEX_DIR_RE,
} from '@shared/file-indexability';

import {
  isNumbersIndexPath,
  MAX_NUMBERS_ENTRIES,
  MAX_NUMBERS_INDEX_DEPTH,
  MAX_NUMBERS_PATH_BYTES,
  NUMBERS_DOCUMENT,
  NUMBERS_INDEX_DIRECTORY,
  NUMBERS_INDEX_ZIP,
} from '../../core/converter/formats/numbers';

export function isNumbersPath(absPath: string): boolean {
  return path.extname(absPath).toLowerCase() === '.numbers';
}

function markerStats(absPath: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(absPath, { throwIfNoEntry: false });
  } catch {
    return undefined;
  }
}

const ZIP_END = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
const ZIP_MARKER = Buffer.from(NUMBERS_DOCUMENT);
const MAX_INDEX_DIRECTORY_BYTES = 1024 * 1024;
const MAX_MARKER_CACHE = 256;
const wrappedMarkers = new Map<string, { stats: fs.Stats; usable: boolean }>();

function markerBytes(fd: number, size: number, position: number): Buffer {
  const data = Buffer.alloc(size);
  return data.subarray(0, fs.readSync(fd, data, 0, size, position));
}

function withMarkerFile(
  file: string,
  expected: fs.Stats,
  check: (fd: number) => boolean,
): boolean {
  let fd: number | undefined;
  try {
    fd = fs.openSync(
      file,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
    return sameFile(fs.fstatSync(fd), expected) && check(fd);
  } catch {
    return false;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/** A bounded signature check only. The converter reads and validates the
 *  actual ZIP lazily with yauzl. No member data is read here. */
function wrappedIndexMarker(file: string, stats: fs.Stats): boolean {
  const cached = wrappedMarkers.get(file);
  if (cached && sameFile(stats, cached.stats)) return cached.usable;
  const usable = withMarkerFile(file, stats, (fd) => {
    const tailOffset = Math.max(0, stats.size - (65535 + 22));
    const tail = markerBytes(fd, stats.size - tailOffset, tailOffset);
    let end = tail.lastIndexOf(ZIP_END);
    while (
      end >= 0 &&
      (end + 22 > tail.length ||
        end + 22 + tail.readUInt16LE(end + 20) !== tail.length)
    ) {
      if (end === 0) return false;
      end = tail.lastIndexOf(ZIP_END, end - 1);
    }
    if (end < 0) return false;
    const size = tail.readUInt32LE(end + 12);
    const offset = tail.readUInt32LE(end + 16);
    if (size > MAX_INDEX_DIRECTORY_BYTES || offset + size > tailOffset + end)
      return false;
    const directory = markerBytes(fd, size, offset);
    for (let cursor = 0; cursor + 46 <= directory.length; ) {
      if (directory.readUInt32LE(cursor) !== 0x02014b50) return false;
      const nameLength = directory.readUInt16LE(cursor + 28);
      const extraLength = directory.readUInt16LE(cursor + 30);
      const commentLength = directory.readUInt16LE(cursor + 32);
      const nameStart = cursor + 46;
      const next = nameStart + nameLength + extraLength + commentLength;
      if (next > directory.length) return false;
      if (
        nameLength === ZIP_MARKER.length &&
        directory.subarray(nameStart, nameStart + nameLength).equals(ZIP_MARKER)
      )
        return true;
      cursor = next;
    }
    return false;
  });
  if (wrappedMarkers.size >= MAX_MARKER_CACHE)
    wrappedMarkers.delete(wrappedMarkers.keys().next().value!);
  wrappedMarkers.set(file, { stats, usable });
  return usable;
}

function legacyIndexMarker(
  file: string,
  stats: fs.Stats,
  compressed: boolean,
): boolean {
  return withMarkerFile(file, stats, (fd) => {
    const prefix = markerBytes(
      fd,
      Math.min(stats.size, compressed ? 1024 : 4096),
      0,
    );
    const xml = compressed
      ? zlib.gunzipSync(prefix, {
          finishFlush: zlib.constants.Z_SYNC_FLUSH,
          maxOutputLength: 64 * 1024,
        })
      : prefix;
    // Signature for the legacy Numbers XML container (PRONOM fmt/1440).
    return /xmlns:\w+\s*=\s*["']http:\/\/developer\.apple\.com\/namespaces\/ls["']/.test(
      xml.toString('utf8'),
    );
  });
}

/** A suffix alone is not a package. Recognize index markers even if they
 *  are unusable, and consult nested markers only through real directories. */
export function isNumbersPackage(absPath: string): boolean {
  if (!isNumbersPath(absPath) || !markerStats(absPath)?.isDirectory())
    return false;
  const index = markerStats(path.join(absPath, NUMBERS_INDEX_DIRECTORY));
  if (
    index?.isSymbolicLink() ||
    (index?.isDirectory() && markerStats(path.join(absPath, NUMBERS_DOCUMENT)))
  )
    return true;
  const metadata = path.join(absPath, 'Metadata');
  if (
    markerStats(metadata)?.isDirectory() &&
    markerStats(path.join(metadata, 'DocumentIdentifier'))
  )
    return true;
  return [NUMBERS_INDEX_ZIP, 'index.xml', 'index.xml.gz'].some((name) => {
    const file = path.join(absPath, name);
    const stats = markerStats(file);
    return (
      stats?.isSymbolicLink() ||
      (stats?.isFile() &&
        (name === NUMBERS_INDEX_ZIP
          ? wrappedIndexMarker(file, stats)
          : legacyIndexMarker(file, stats, name.endsWith('.gz'))))
    );
  });
}

/** An outer package owns all its descendants, including any nested .numbers name. */
export function numbersPackageAncestor(
  absPath: string,
  recognizes = isNumbersPackage,
): string | undefined {
  if (!absPath.toLowerCase().includes('.numbers')) return undefined;
  let outer: string | undefined;
  let parent = path.dirname(absPath);
  while (parent !== path.dirname(parent)) {
    if (isNumbersPath(parent) && recognizes(parent)) outer = parent;
    parent = path.dirname(parent);
  }
  return outer;
}

/** Chokidar only needs to watch paths that can affect the package index. */
export function isNumbersIndexSubpath(relative: string): boolean {
  return (
    relative === NUMBERS_INDEX_ZIP ||
    relative === NUMBERS_INDEX_DIRECTORY ||
    (relative.startsWith(`${NUMBERS_INDEX_DIRECTORY}/`) &&
      relative.split('/').length <= MAX_NUMBERS_INDEX_DEPTH &&
      Buffer.byteLength(relative) <= MAX_NUMBERS_PATH_BYTES &&
      !relative.includes('\\') &&
      !NOINDEX_DIR_RE.test(relative))
  );
}

export function isNumbersIndexFile(relative: string): boolean {
  return (
    isNumbersIndexSubpath(relative) &&
    (relative === NUMBERS_INDEX_ZIP || isNumbersIndexPath(relative))
  );
}

interface IndexPart {
  name: string;
  stats: fs.Stats;
}

export interface NumbersPackage {
  parts: IndexPart[];
  size: number;
  readCost: number;
  mtimeMs: number;
  ctimeMs: number;
}

async function lstatIfPresent(absPath: string): Promise<fs.Stats | null> {
  try {
    return await fs.promises.lstat(absPath);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
}

/** The metadata walk reads no file contents. A package counts as a single
 *  document only when it has a bounded, physically present modern index. */
export async function inspectNumbersPackage(
  absPath: string,
  stats: fs.Stats,
  excluded: (candidate: string) => boolean,
): Promise<NumbersPackage | null> {
  const parts: IndexPart[] = [];
  let size = 0;
  let readCost = 22; // ZIP end-of-central-directory record
  let { mtimeMs, ctimeMs } = stats;
  let visited = 0;
  const touch = (st: fs.Stats) => {
    mtimeMs = Math.max(mtimeMs, st.mtimeMs);
    ctimeMs = Math.max(ctimeMs, st.ctimeMs);
  };
  const indexDirectory = path.join(absPath, NUMBERS_INDEX_DIRECTORY);
  const indexStats = await lstatIfPresent(indexDirectory);
  const directIndex =
    indexStats?.isDirectory() &&
    !excluded(indexDirectory) &&
    (await lstatIfPresent(path.join(absPath, NUMBERS_DOCUMENT)))?.isFile();
  if (!indexStats || !directIndex) {
    const indexZip = path.join(absPath, NUMBERS_INDEX_ZIP);
    if (excluded(indexZip)) return null;
    const zip = await lstatIfPresent(indexZip);
    if (!zip?.isFile() || !wrappedIndexMarker(indexZip, zip)) return null;
    touch(zip);
    return {
      parts: [{ name: NUMBERS_INDEX_ZIP, stats: zip }],
      size: zip.size,
      readCost: zip.size,
      mtimeMs,
      ctimeMs,
    };
  }
  touch(indexStats);
  const pending = [NUMBERS_INDEX_DIRECTORY];
  while (pending.length > 0) {
    const relative = pending.pop()!;
    const dir = await fs.promises.opendir(path.join(absPath, relative));
    for await (const entry of dir) {
      visited += 1;
      if (visited >= MAX_NUMBERS_ENTRIES) return null; // also count Index itself
      const name = `${relative}/${entry.name}`;
      const candidate = path.join(absPath, name);
      if (!isNumbersIndexSubpath(name) || excluded(candidate)) return null;
      const st = await lstatIfPresent(candidate);
      if (!st) return null;
      if (st.isDirectory()) {
        pending.push(name);
        touch(st); // detects a child removed or renamed while offline
      } else if (isNumbersIndexPath(name)) {
        if (!st.isFile()) return null;
        size += st.size;
        // Stored ZIP data plus a conservative allowance for both headers
        // and JSZip's UTF-8 filename extra fields.
        readCost += st.size + 128 + 4 * Buffer.byteLength(name);
        touch(st);
        parts.push({ name, stats: st });
      }
    }
  }
  if (!parts.some(({ name }) => name === NUMBERS_DOCUMENT)) return null;
  return { parts, size, readCost, mtimeMs, ctimeMs };
}

function sameFile(current: fs.Stats, expected: fs.Stats): boolean {
  return (
    current.isFile() &&
    current.dev === expected.dev &&
    current.ino === expected.ino &&
    current.size === expected.size &&
    current.mtimeMs === expected.mtimeMs &&
    current.ctimeMs === expected.ctimeMs
  );
}

async function readIndexPart(
  realPackage: string,
  { name, stats }: IndexPart,
): Promise<Buffer> {
  const file = path.join(realPackage, name);
  if ((await fs.promises.realpath(file)) !== file)
    throw new Error('Numbers index contains a symbolic link');
  const handle = await fs.promises.open(
    file,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
  );
  try {
    if (!sameFile(await handle.stat(), stats))
      throw new Error('Numbers index changed during scan');
    const data = Buffer.alloc(stats.size);
    for (let offset = 0; offset < data.length; ) {
      const { bytesRead } = await handle.read(
        data,
        offset,
        data.length - offset,
        offset,
      );
      if (!bytesRead) throw new Error('Numbers index changed during read');
      offset += bytesRead;
    }
    if (!sameFile(await handle.stat(), stats))
      throw new Error('Numbers index changed during read');
    return data;
  } finally {
    await handle.close();
  }
}

export async function readNumbersPackage(
  absPath: string,
  workbook: NumbersPackage,
): Promise<Buffer> {
  if (workbook.readCost > MAX_LOCAL_BINARY_BYTES)
    throw new Error('Numbers package exceeds byte limit');
  const realPackage = await fs.promises.realpath(absPath);
  if (workbook.parts[0].name === NUMBERS_INDEX_ZIP)
    return readIndexPart(realPackage, workbook.parts[0]);
  const zip = new JSZip();
  for (const part of workbook.parts)
    zip.file(part.name, await readIndexPart(realPackage, part), {
      createFolders: false,
      date: part.stats.mtime,
    });
  const bytes = await zip.generateAsync({ type: 'nodebuffer' });
  if (bytes.length > MAX_LOCAL_BINARY_BYTES)
    throw new Error('Numbers package exceeds byte limit');
  return bytes;
}
