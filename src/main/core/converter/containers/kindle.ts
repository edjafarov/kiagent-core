import { createHash } from 'node:crypto';
import { open, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { MAX_LOCAL_TEXT_BYTES } from '@shared/file-indexability';
import { MAX_MARKDOWN_CHARS } from '../formats/limits';
import { readRecords } from './records';
import type { ChildItem, ExpandBudget, ExpandResult } from './types';

interface Book {
  title: string;
  spans: [offset: number, bytes: number][];
  bytes: number;
  clippings: number;
  truncated: boolean;
}

export interface KindleResume {
  after: string;
  emitted: number;
  /** Null once this window of books is ready to render. */
  offset: number | null;
  books: Book[];
  more: boolean;
}

function clipping(raw: Buffer): { title: string; body: string } | null {
  if (raw.includes(0)) return null;
  const text = raw
    .toString('utf8')
    .replace(/\r\n?/g, '\n')
    .trim()
    .replace(/(?:^|\n)={10}$/, '')
    .trim();
  const newline = text.indexOf('\n');
  if (newline < 1) return null;
  const title = text.slice(0, newline).trim().normalize('NFC');
  const body = text.slice(newline + 1).trim();
  // The location/date line starts with a dash in localized Kindle exports.
  return title && /^[-–]\s+\S/.test(body) ? { title, body } : null;
}

async function readRange(
  handle: FileHandle,
  offset: number,
  length: number,
): Promise<Buffer> {
  const raw = Buffer.alloc(length);
  let n = 0;
  while (n < length) {
    // eslint-disable-next-line no-await-in-loop
    const { bytesRead } = await handle.read(raw, n, length - n, offset + n);
    if (!bytesRead) throw new Error('Kindle export changed while reading');
    n += bytesRead;
  }
  return raw;
}

async function renderBook(handle: FileHandle, book: Book): Promise<ChildItem> {
  const blocks: string[] = [];
  for (const [offset, length] of book.spans) {
    // eslint-disable-next-line no-await-in-loop
    const clip = clipping(await readRange(handle, offset, length));
    if (clip) blocks.push(clip.body);
  }
  if (book.truncated) blocks.push('[truncated]');
  return {
    key: `kindle:${createHash('sha256').update(book.title).digest('hex')}`,
    type: 'note',
    title: book.title,
    markdown: blocks.join('\n\n'),
    metadata: {
      clippings: book.clippings,
      ...(book.truncated ? { truncated: true } : {}),
    },
    createdAt: null,
  };
}

/** Books can be interleaved anywhere in the file. Keep the next page of titles
 * in lexical order and remember only their byte ranges across timed slices.
 * The next window can be reconstructed from its last emitted title. */
export async function expandKindle(
  file: string,
  resume: KindleResume | null,
  budget: ExpandBudget,
): Promise<ExpandResult> {
  const state: KindleResume = resume
    ? { ...resume }
    : { after: '', emitted: 0, offset: 0, books: [], more: false };
  const end = Date.now() + budget.ms;
  if (state.offset !== null) {
    const books = new Map(
      state.books.map((b) => [b.title, { ...b, spans: [...b.spans] }]),
    );
    for await (const rec of readRecords(file, state.offset, {
      isEnd: (line) => line.toString('latin1').trim() === '==========',
      maxRecordBytes: MAX_LOCAL_TEXT_BYTES,
    })) {
      state.offset = rec.end;
      const title = clipping(rec.raw)?.title;
      if (title && title > state.after) {
        let book = books.get(title);
        if (!book) {
          if (books.size >= Math.max(1, budget.items)) {
            state.more = true;
            const last = [...books.keys()].sort().pop()!;
            if (title < last) books.delete(last);
          }
          if (books.size < Math.max(1, budget.items)) {
            book = {
              title,
              spans: [],
              bytes: 0,
              clippings: 0,
              truncated: false,
            };
            books.set(title, book);
          }
        }
        if (book) {
          const length = Math.min(
            rec.end - rec.start,
            MAX_MARKDOWN_CHARS - book.bytes,
          );
          if (length > 0) book.spans.push([rec.start, length]);
          book.bytes += length;
          book.clippings++;
          book.truncated ||= length < rec.end - rec.start || rec.truncated;
        }
      }
      if (Date.now() >= end)
        return { items: [], resume: { ...state, books: [...books.values()] } };
    }
    state.offset = null;
    state.books = [...books.keys()].sort().map((title) => books.get(title)!);
  }

  const items: ChildItem[] = [];
  let bytes = 0;
  const handle = await open(file, 'r');
  try {
    for (const book of state.books) {
      // eslint-disable-next-line no-await-in-loop
      const item = await renderBook(handle, book);
      items.push(item);
      state.after = book.title;
      state.emitted++;
      bytes += Buffer.byteLength(item.markdown ?? '');
      if (
        items.length >= budget.items ||
        bytes >= budget.bytes ||
        Date.now() >= end
      )
        break;
    }
    if (items.length < state.books.length)
      return {
        items,
        resume: { ...state, books: state.books.slice(items.length) },
      };
    if (state.more)
      return { items, resume: { ...state, offset: 0, books: [], more: false } };
    if (state.emitted === 0) {
      // An ordinary text file can have the same name. Preserve its old inline text.
      const { size } = await handle.stat();
      if (size <= MAX_LOCAL_TEXT_BYTES) {
        const raw = await readRange(handle, 0, size);
        if (raw.includes(0)) return { items, resume: null, rejected: true };
        return { items, resume: null, summary: raw.toString('utf8') };
      }
    }
    const count = state.emitted;
    return {
      items,
      resume: null,
      summary: `# ${path.basename(file)} — ${
        count
      }${count === 1 ? ' book' : ' books'}`,
    };
  } finally {
    await handle.close();
  }
}
