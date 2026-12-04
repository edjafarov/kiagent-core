/**
 * The converter's pure half (#136): bytes in, markdown / page text / PNG
 * pages out. Runs inside the `kia-converter` child (converter/worker.ts) and,
 * under KIA_CONVERTER_INLINE=1 or in tests, in-process. MUST stay free of
 * electron, store, engine and log-sink imports — the child bundles only this.
 */
import { PNG } from 'pngjs';

import { HAS_TEXT_CHARS } from '@main/workers/convert/outcome';
import {
  MHTML_MIME,
  NUMBERS_MIME,
  WEBARCHIVE_MIME,
} from '@shared/file-indexability';

import { guardCfbReader } from '../engine/msg-guard';
import { assessPage, QUALITY_VERSION } from '../engine/text-quality';
import { docToMarkdown } from './formats/doc';
import { epubToMarkdown } from './formats/epub';
import { extractMhtmlRoot } from './formats/mhtml';
import { notebookToMarkdown } from './formats/notebook';
import { numbersIndexArchive } from './formats/numbers';
import { odfToMarkdown } from './formats/odf';
import { pptxToMarkdown } from './formats/pptx';
import { rtfBytesToMarkdown, rtfToText } from './formats/rtf';
import { subtitlesToMarkdown } from './formats/subtitles';
import { extractWebArchiveHtml } from './formats/webarchive';
import {
  assertZipInflatesWithin,
  MAX_SPREADSHEET_INFLATE_BYTES,
} from './formats/zip-parts';

export { capMarkdown, MAX_MARKDOWN_CHARS } from './formats/limits';

/** What the converter can parse. `parse()` dispatches on this and the
 *  convert worker (workers/convert) matches on it, so "which documents get
 *  parsed" has exactly one answer whichever path the bytes arrive by. */
export type ConvertibleKind =
  | 'pdf'
  | 'docx'
  | 'presentation'
  | 'odf-text'
  | 'odf-presentation'
  | 'epub'
  | 'notebook'
  | 'word97'
  | 'rtf'
  | 'subtitles'
  | 'html'
  | 'mhtml'
  | 'webarchive'
  | 'csv'
  | 'spreadsheet'
  | 'email'
  | 'text';

export function convertibleKind(
  mime: string | null | undefined,
  filename?: string | null,
): ConvertibleKind | null {
  const m = typeof mime === 'string' ? mime.toLowerCase() : '';
  const ext =
    typeof filename === 'string' && filename.includes('.')
      ? (filename.toLowerCase().split('.').pop() ?? '')
      : '';
  const essence = m.split(';', 1)[0].trim();
  if (ext === 'numbers' || essence === NUMBERS_MIME) return 'spreadsheet';
  if (m === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (
    m ===
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    ext === 'docx'
  )
    return 'docx';
  if (
    m ===
      'application/vnd.openxmlformats-officedocument.presentationml.presentation' ||
    ext === 'pptx'
  )
    return 'presentation';
  if (m === 'application/vnd.oasis.opendocument.text' || ext === 'odt')
    return 'odf-text';
  if (m === 'application/vnd.oasis.opendocument.presentation' || ext === 'odp')
    return 'odf-presentation';
  if (m === 'application/epub+zip' || ext === 'epub') return 'epub';
  if (
    m === 'application/x-ipynb+json' ||
    m === 'application/vnd.google.colaboratory' ||
    ext === 'ipynb'
  )
    return 'notebook';
  if (m === 'application/msword' || ext === 'doc') return 'word97';
  if (m === 'application/rtf' || m === 'text/rtf' || ext === 'rtf')
    return 'rtf';
  if (
    m === 'application/x-subrip' ||
    m === 'text/vtt' ||
    ext === 'srt' ||
    ext === 'vtt'
  )
    return 'subtitles';
  if (ext === 'webarchive' || essence === WEBARCHIVE_MIME) return 'webarchive';
  if (ext === 'mht' || ext === 'mhtml' || essence === MHTML_MIME)
    return 'mhtml';
  if (m === 'text/html' || ext === 'html' || ext === 'htm') return 'html';
  if (m === 'text/csv' || ext === 'csv') return 'csv';
  if (
    m === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    m === 'application/vnd.oasis.opendocument.spreadsheet' ||
    ext === 'xlsx' ||
    ext === 'ods' ||
    ext === 'xls'
  )
    return 'spreadsheet';
  if (
    m === 'message/rfc822' ||
    m === 'application/mbox' ||
    m === 'application/vnd.ms-outlook' ||
    ['eml', 'emlx', 'mbox', 'msg'].includes(ext)
  )
    return 'email';
  if (m.startsWith('text/') || ['md', 'txt', 'json', 'log'].includes(ext))
    return 'text';
  return null;
}

interface PdfTextItem {
  str: string;
  transform: number[];
}

/** Drawn at an angle: neither horizontal nor a quarter turn. `transform` is
 *  [a b c d e f]; a horizontal item has b = 0, a quarter turn has a = 0. */
function isAngled(t: number[]): boolean {
  const scale = Math.hypot(t[0], t[1]);
  if (scale === 0) return false;
  return Math.abs(t[0]) > 0.05 * scale && Math.abs(t[1]) > 0.05 * scale;
}

/** The text layer, page by page, with watermark text left out (scan-text
 *  spec §4.1): an item drawn at an angle whose string repeats on at least
 *  half the pages, and on at least two. Line joining is pdf-parse's default
 *  (by y). A page pdf.js fails on is caught inside pdf-parse and never
 *  reaches the hook → stays ''. */
async function parsePdfText(
  bytes: Uint8Array,
): Promise<{ pages: string[]; watermark: boolean }> {
  const pdfParse = (await import('pdf-parse')).default;
  const items: { str: string; y: number; angled: boolean }[][] = [];
  // A fresh copy: Buffer.from() places inputs under 4 KB in a slice of
  // Node's shared pool, and pdf-parse's pdf.js reads the whole underlying
  // ArrayBuffer — every small PDF failed "bad XRef entry".
  const out = await pdfParse(new Uint8Array(bytes) as Buffer, {
    pagerender: async (pageData: {
      pageIndex: number;
      getTextContent: (o: object) => Promise<{ items: PdfTextItem[] }>;
    }) => {
      const tc = await pageData.getTextContent({
        normalizeWhitespace: false,
        disableCombineTextItems: false,
      });
      // Only what the second pass needs: a long file has many items.
      items[pageData.pageIndex] = tc.items.map((it) => ({
        str: it.str,
        y: it.transform[5],
        angled: isAngled(it.transform),
      }));
      return '';
    },
  });
  const pageCount = out.numpages;
  // How many pages carry each angled string.
  const angledOn = new Map<string, number>();
  for (const page of items) {
    const seen = new Set<string>();
    for (const it of page ?? []) {
      if (!it.str.trim() || !it.angled) continue;
      seen.add(it.str);
    }
    for (const str of seen) angledOn.set(str, (angledOn.get(str) ?? 0) + 1);
  }
  const need = Math.max(2, Math.ceil(pageCount / 2));
  const marks = new Set(
    [...angledOn].filter(([, n]) => n >= need).map(([str]) => str),
  );
  let watermark = false;
  const pages = Array.from({ length: pageCount }, (_, i) => {
    let lastY: number | undefined;
    let text = '';
    for (const it of items[i] ?? []) {
      if (it.angled && marks.has(it.str)) {
        watermark = true;
        continue;
      }
      text += lastY === it.y || lastY === undefined ? it.str : `\n${it.str}`;
      lastY = it.y;
    }
    return text;
  });
  return { pages, watermark };
}

/** The text layer page by page (watermark text left out). What the vision
 *  worker reads when it merges recognised text into a listed page. */
export async function parsePdfPages(bytes: Uint8Array): Promise<string[]> {
  return (await parsePdfText(bytes)).pages;
}

/** A scan page's text layer counts as the page's text from this many
 *  non-space characters (the bar under which a recognised page is visual). */
const READABLE_LAYER_CHARS = 200;
/** A page is a scan page when pictures cover at least this share of it. */
const SCAN_SHARE = 0.5;
/** Pages looked at for pictures: the text-recognition cap. */
const SCAN_LOOKUP_PAGES = 200;

/** The 1-based pages that are pictures (scan-text spec §4.2): the bounds of
 *  the page's image objects, clipped to the page and added up (a scanner may
 *  save a page as strips). pdfium, not pdf.js: its operator list loads
 *  embedded fonts through a browser `document` and crashes in Node. A file
 *  pdfium cannot open has no scan pages. */
export async function scanPages(bytes: Uint8Array): Promise<Set<number>> {
  const found = new Set<number>();
  try {
    const { PDFiumLibrary } = await import('@hyzyla/pdfium');
    const library = await PDFiumLibrary.init();
    try {
      const doc = await library.loadDocument(bytes);
      try {
        const count = Math.min(doc.getPageCount(), SCAN_LOOKUP_PAGES);
        for (let i = 0; i < count; i += 1) {
          const page = doc.getPage(i);
          const { originalWidth: w, originalHeight: h } =
            page.getOriginalSize();
          if (!(w > 0 && h > 0)) continue;
          let area = 0;
          for (const obj of page.objects()) {
            if (obj.type !== 'image') continue;
            // The wrapper exposes no bounds; its fields are the raw handle.
            const raw = obj as unknown as {
              module: {
                wasmExports: {
                  malloc(n: number): number;
                  free(p: number): void;
                };
                HEAPU8: Uint8Array;
                _FPDFPageObj_GetBounds(
                  o: number,
                  l: number,
                  b: number,
                  r: number,
                  t: number,
                ): number;
              };
              objectIdx: number;
            };
            const m = raw.module;
            const ptr = m.wasmExports.malloc(16);
            try {
              if (
                m._FPDFPageObj_GetBounds(
                  raw.objectIdx,
                  ptr,
                  ptr + 4,
                  ptr + 8,
                  ptr + 12,
                )
              ) {
                const f = new Float32Array(m.HEAPU8.buffer, ptr, 4);
                const left = Math.max(0, f[0]);
                const bottom = Math.max(0, f[1]);
                const right = Math.min(w, f[2]);
                const top = Math.min(h, f[3]);
                if (right > left && top > bottom)
                  area += (right - left) * (top - bottom);
              }
            } finally {
              m.wasmExports.free(ptr);
            }
          }
          if (Math.min(1, area / (w * h)) >= SCAN_SHARE) found.add(i + 1);
        }
      } finally {
        doc.destroy();
      }
    } finally {
      library.destroy();
    }
  } catch {
    return new Set();
  }
  return found;
}

/** The deterministic `conversion` marker for a PDF with pages listed for
 *  text recognition (1-based, ascending). `readable`: every listed page is
 *  listed only for being a picture and has a good text layer, so the file
 *  already has all its text. No `at`. */
export function needsOcrMarker(pages: number[], readable?: boolean) {
  return {
    status: 'needs-ocr' as const,
    pages,
    quality: QUALITY_VERSION,
    ...(readable ? { readable: true as const } : {}),
  };
}

/** Bytes → markdown, plus — for a PDF — the pages listed for text
 *  recognition: a page that is a picture, or whose text layer is sparse or
 *  garbled. `markdown: null` means text-poor (a scan, or nothing to parse);
 *  a throw means the file could not be parsed. `watermark`: watermark text
 *  was left out of the result. */
export async function parseDetailed(
  bytes: Uint8Array,
  mime: string,
  filename?: string,
): Promise<{
  markdown: string | null;
  ocrPages?: number[];
  readable?: true;
  watermark?: true;
}> {
  if (convertibleKind(mime, filename) !== 'pdf')
    return { markdown: await parseOther(bytes, mime, filename) };
  const { pages, watermark } = await parsePdfText(bytes);
  const mark = watermark ? { watermark: true as const } : {};
  const text = pages.join('\n\n').trim();
  // Whole doc under the chain's "has real text" bar (HAS_TEXT_CHARS): the
  // text-poor path (every page recognised). Above it the text is KEPT — a
  // short real PDF (a receipt) must keep its text where recognition does
  // not run — and pages are listed one by one.
  if (text.replace(/\s+/g, '').length < HAS_TEXT_CHARS)
    return { markdown: null, ...mark };
  const scans = await scanPages(bytes);
  const bad = new Set(
    pages.flatMap((t, i) => (assessPage(t) === 'good' ? [] : [i + 1])),
  );
  const ocrPages = pages
    .map((_, i) => i + 1)
    .filter((n) => bad.has(n) || scans.has(n));
  // Listed only for being scans, each with a full page of good text: the
  // file already has all its text. A stamp or a page number over a scan is
  // good text too, but not the page's text.
  const readable =
    ocrPages.length > 0 &&
    ocrPages.every(
      (n) =>
        !bad.has(n) &&
        pages[n - 1].replace(/\s+/g, '').length >= READABLE_LAYER_CHARS,
    );
  return {
    markdown: text,
    ...(ocrPages.length ? { ocrPages } : {}),
    ...(readable ? { readable: true as const } : {}),
    ...mark,
  };
}

/** Bytes → markdown (see parseDetailed). */
export async function parse(
  bytes: Uint8Array,
  mime: string,
  filename?: string,
): Promise<string | null> {
  return (await parseDetailed(bytes, mime, filename)).markdown;
}

async function parseOther(
  bytes: Uint8Array,
  mime: string,
  filename?: string,
): Promise<string | null> {
  const kind = convertibleKind(mime, filename);
  if (kind === 'mhtml' || kind === 'webarchive') {
    const html =
      kind === 'mhtml'
        ? await extractMhtmlRoot(bytes)
        : await extractWebArchiveHtml(bytes);
    return html === null ? null : htmlToMarkdown(html);
  }

  const buf = Buffer.from(bytes);
  const ext = (filename ?? '').toLowerCase().split('.').pop() ?? '';

  switch (kind) {
    case 'docx': {
      const mammoth = await import('mammoth');
      const out = await mammoth.convertToMarkdown({ buffer: buf });
      return out.value;
    }
    case 'presentation':
      return pptxToMarkdown(bytes);
    case 'notebook':
      return notebookToMarkdown(buf.toString('utf8'));
    case 'odf-text':
      return odfToMarkdown(bytes, 'text');
    case 'odf-presentation':
      return odfToMarkdown(bytes, 'presentation');
    case 'epub':
      return epubToMarkdown(bytes, htmlToMarkdown);
    case 'word97': {
      // Many ".doc" files are RTF or HTML saved under the Word name.
      const head = buf
        .toString('latin1', 0, 64)
        .replace(/^\uFEFF|^\xEF\xBB\xBF/, '')
        .trimStart();
      if (head.startsWith('{\\rtf')) return rtfBytesToMarkdown(bytes);
      if (head.startsWith('<')) return htmlToMarkdown(buf.toString('utf8'));
      return docToMarkdown(bytes);
    }
    case 'rtf':
      return rtfBytesToMarkdown(bytes);
    case 'subtitles':
      return subtitlesToMarkdown(decodeText(buf));
    case 'html':
      return htmlToMarkdown(buf.toString('utf8'));
    case 'csv':
      return csvToMarkdown(buf.toString('utf8'));
    case 'spreadsheet': {
      let workbook = buf;
      if (
        ext === 'numbers' ||
        (mime ?? '').toLowerCase().split(';', 1)[0].trim() === NUMBERS_MIME
      ) {
        workbook = await numbersIndexArchive(buf);
      } else if (buf[0] === 0x50 && buf[1] === 0x4b) {
        // .xlsx/.ods are ZIPs SheetJS inflates whole: bound them first.
        await assertZipInflatesWithin(bytes, MAX_SPREADSHEET_INFLATE_BYTES);
      }
      const XLSX = await import('xlsx');
      const wb = XLSX.read(workbook, { type: 'buffer' });
      const parts: string[] = [];
      for (const name of wb.SheetNames.slice(0, 10)) {
        const csv = XLSX.utils.sheet_to_csv(wb.Sheets[name]);
        parts.push(`## ${name}\n\n${csvToMarkdown(csv)}`);
      }
      return parts.join('\n\n');
    }
    case 'email':
      return emailToMarkdown(buf, ext, (mime ?? '').toLowerCase());
    case 'text':
      return buf.toString('utf8');
    default:
      // Images and unknown binaries: vision territory.
      return null;
  }
}

/** UTF-8, else Windows-1252: most downloaded subtitle files are cp1252. */
function decodeText(buf: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return new TextDecoder('windows-1252').decode(buf);
  }
}

export async function htmlToMarkdown(html: string): Promise<string> {
  const { default: TurndownService } = await import('turndown');
  const td = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
  });
  // Full documents (saved pages, EPUB chapters) carry <head> metadata and
  // CSS/JS whose text is not content.
  td.remove(['head', 'title', 'style', 'script', 'noscript']);
  return td.turndown(html.replace(/^\uFEFF/, ''));
}

function csvToMarkdown(csv: string): string {
  const lines = csv
    .split('\n')
    .filter((l) => l.trim())
    .slice(0, 200);
  if (lines.length === 0) return '';
  const rows = lines.map((l) => l.split(','));
  const header = `| ${rows[0].join(' | ')} |`;
  const sep = `| ${rows[0].map(() => '---').join(' | ')} |`;
  const body = rows.slice(1).map((r) => `| ${r.join(' | ')} |`);
  return [header, sep, ...body].join('\n');
}

/** Messages rendered from one mbox. An archive can hold tens of thousands;
 *  this file becomes ONE document, so the cap bounds both the parse time and
 *  the markdown a single row carries. */
const MBOX_MAX_MESSAGES = 500;

export interface MailParts {
  subject?: string;
  from?: string;
  to?: string;
  cc?: string;
  date?: Date;
  attachments: string[];
  body: string;
}

/** The ONE email layout, for .eml/.emlx/.mbox (mailparser) and .msg
 *  (msgreader) alike, so search sees the same shape whatever the format. */
export function renderMail(m: MailParts): string {
  const head: string[] = [];
  if (m.subject) head.push(`# ${m.subject}`);
  if (m.from) head.push(`**From:** ${m.from}`);
  if (m.to) head.push(`**To:** ${m.to}`);
  if (m.cc) head.push(`**Cc:** ${m.cc}`);
  if (m.date && !Number.isNaN(m.date.getTime()))
    head.push(`**Date:** ${m.date.toISOString()}`);
  if (m.attachments.length > 0)
    head.push(`**Attachments:** ${m.attachments.join(', ')}`);
  return [head.join('\n\n'), m.body.trim()].filter(Boolean).join('\n\n');
}

/** Compressed RTF above this is not decompressed: the LZFu output (a JS
 *  number array) can be ~8× the input. */
const MAX_COMPRESSED_RTF_BYTES = 4 * 1024 * 1024;

/** The text body of a parsed .msg: plain text, else the HTML body (string
 *  or, from "new Outlook", raw UTF-8 bytes), else the compressed RTF body,
 *  decompressed and stripped. */
export async function msgBody(d: {
  body?: string;
  bodyHtml?: string;
  html?: Uint8Array;
  compressedRtf?: Uint8Array;
}): Promise<string> {
  if (d.body?.trim()) return d.body;
  // `html` bytes are decoded as UTF-8 (new Outlook writes UTF-8). Classic
  // Outlook messages with codepage HTML always carry a plain `body`, so they
  // never reach this branch.
  const html =
    d.bodyHtml ?? (d.html ? new TextDecoder().decode(d.html) : undefined);
  if (html) return htmlToMarkdown(html);
  const rtf = d.compressedRtf;
  if (!rtf || rtf.length < 16 || rtf.length > MAX_COMPRESSED_RTF_BYTES)
    return '';
  // The header's size field drives the decompressor's loop: a corrupt one
  // would spin far past the input, so require it to match.
  const declared = Buffer.from(
    rtf.buffer,
    rtf.byteOffset,
    rtf.byteLength,
  ).readUInt32LE(0);
  if (declared + 4 > rtf.length) return '';
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { decompressRTF } =
    require('@kenjiuno/decompressrtf') as typeof import('@kenjiuno/decompressrtf');
  try {
    return rtfToText(
      Buffer.from(decompressRTF(Array.from(rtf))).toString('latin1'),
    );
  } catch {
    return ''; // an unreadable RTF body still indexes headers + attachments
  }
}

/** Outlook .msg → the same markdown as .eml; body per `msgBody`. */
async function msgToMarkdown(buf: Buffer): Promise<string> {
  // A typed lazy require, NOT `await import()`: under module node16 a dynamic
  // import of this CJS package yields the class at `.default.default` (TS2351
  // "not constructable"). Same pattern as local-folder/mime.ts.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { default: MsgReader } =
    require('@kenjiuno/msgreader') as typeof import('@kenjiuno/msgreader');
  // DataView: no copy, and correct for small Buffers living in Node's shared pool.
  const reader = new MsgReader(
    new DataView(buf.buffer, buf.byteOffset, buf.byteLength),
  );
  // Before getFileData() (which parses): a corrupt pointer in the file would
  // otherwise loop until the main process runs out of heap.
  guardCfbReader((reader as unknown as { reader: unknown }).reader);
  const d = reader.getFileData();
  if (d.error) throw new Error(`msg: ${d.error}`);
  // An Exchange sender carries an X.500 DN ("/O=…"), not an address: show the name.
  const who = (name?: string, email?: string): string => {
    const addr = email && !email.startsWith('/') ? email : undefined;
    if (name && addr && name !== addr) return `${name} <${addr}>`;
    return name ?? addr ?? '';
  };
  const rcpt = (type: 'to' | 'cc') =>
    (d.recipients ?? [])
      .filter((r) => r.recipType === type)
      .map((r) => who(r.name, r.smtpAddress ?? r.email))
      .filter(Boolean)
      .join(', ');
  const body = await msgBody(d);
  const when = d.messageDeliveryTime ?? d.clientSubmitTime;
  return renderMail({
    subject: d.subject,
    from: who(d.senderName, d.senderSmtpAddress ?? d.senderEmail),
    to: rcpt('to'),
    cc: rcpt('cc'),
    date: when ? new Date(when) : undefined,
    attachments: (d.attachments ?? [])
      .map((a) => a.fileName ?? a.name)
      .filter((n): n is string => Boolean(n)),
    body,
  });
}

/**
 * Locally-saved email → markdown, via the same `mailparser` the IMAP source
 * uses (src/main/sources/imap/parse.ts) rather than a second implementation;
 * `.msg` goes through msgreader.
 *
 * Raw decoding is NOT an option even though these files look like text: a
 * body is quoted-printable or base64, and an attachment is a base64 blob that
 * would otherwise land in the search index as thousands of meaningless
 * "words". Attachments are reduced to their filenames, which is the part a
 * person actually searches for.
 */
async function emailToMarkdown(
  buf: Buffer,
  ext: string,
  mime: string,
): Promise<string> {
  // Outlook's binary CFB format: by extension OR by MIME (an extensionless
  // attachment carries only the MIME; mailparser would read nothing from it).
  if (ext === 'msg' || mime === 'application/vnd.ms-outlook')
    return msgToMarkdown(buf);

  const { simpleParser } = await import('mailparser');

  const render = async (raw: Buffer): Promise<string> => {
    const mail = await simpleParser(raw);
    const addr = (v: unknown): string =>
      v && typeof v === 'object' && 'text' in (v as Record<string, unknown>)
        ? String((v as { text?: string }).text ?? '')
        : '';
    const list = (v: unknown) =>
      Array.isArray(v) ? v.map(addr).join(', ') : addr(v);
    return renderMail({
      subject: mail.subject,
      from: addr(mail.from),
      to: list(mail.to),
      cc: list(mail.cc),
      date: mail.date,
      attachments: (mail.attachments ?? [])
        .map((a) => a.filename)
        .filter((n): n is string => Boolean(n)),
      // `text` is the decoded text/plain part; fall back to the HTML part.
      body: mail.text ?? (mail.html ? await htmlToMarkdown(mail.html) : ''),
    });
  };

  if (ext === 'emlx') {
    // Apple Mail: a byte count on line 1, the RFC 5322 message, then a plist
    // trailer. Slice by the declared length rather than hunting for the plist.
    const nl = buf.indexOf(0x0a);
    const declared = Number.parseInt(buf.subarray(0, nl).toString('ascii'), 10);
    const body =
      Number.isFinite(declared) && declared > 0
        ? buf.subarray(nl + 1, nl + 1 + declared)
        : buf.subarray(nl + 1);
    return render(body);
  }

  if (ext === 'mbox') {
    // mbox separates messages with a line beginning "From " (no colon).
    const parts = buf
      .toString('utf8')
      .split(/^From .*$/m)
      .map((p) => p.trim())
      .filter(Boolean)
      .slice(0, MBOX_MAX_MESSAGES);
    const out: string[] = [];
    for (const part of parts) {
      // eslint-disable-next-line no-await-in-loop -- sequential by design:
      // parsing 500 messages concurrently would defeat the memory bound.
      out.push(await render(Buffer.from(part, 'utf8')));
    }
    return out.join('\n\n---\n\n');
  }

  return render(buf);
}

/** One rendered page; `page` is 1-based. */
export interface RasterPage {
  page: number;
  png: Uint8Array;
}

export interface RasterResult {
  pageCount: number;
  pages: RasterPage[];
}

export const DEFAULT_SCALE = 2;

/**
 * pdfium renders in BGRA; pngjs expects RGBA — swap B and R in-place.
 */
function bgraToRgba(data: Uint8Array): Buffer {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  for (let i = 0; i < buf.length; i += 4) {
    const b = buf[i];
    buf[i] = buf[i + 2]; // R ← B
    buf[i + 2] = b; // B ← R
  }
  return buf;
}

function encodePng(data: Uint8Array, width: number, height: number): Buffer {
  const png = new PNG({ width, height });
  png.data = bgraToRgba(data);
  return PNG.sync.write(png);
}

/** Render scale for one page. Without `maxEdge`: today's DEFAULT_SCALE — OCR
 *  deliberately reads full-size pages. With it (a raster that feeds only the
 *  VLM): the scale whose longest edge is `maxEdge`, never above DEFAULT_SCALE,
 *  because the old path rendered at 2× and then only ever shrank. */
export function rasterScale(
  size: { originalWidth: number; originalHeight: number },
  maxEdge?: number,
): number {
  if (maxEdge === undefined) return DEFAULT_SCALE;
  const longest = Math.max(size.originalWidth, size.originalHeight);
  if (!(longest > 0)) return DEFAULT_SCALE;
  return Math.min(DEFAULT_SCALE, maxEdge / longest);
}

/** pdfium (WASM) → PNG pages. The body of the old `wasmRasterizer`, moved
 *  verbatim; `maxEdge` only changes the scale passed to `render`. Requested
 *  1-based pages are deduped, sorted, and those outside 1..pageCount
 *  silently skipped; `pageCount` is the document's TOTAL, which windowed OCR
 *  needs to continue past its first window. */
export async function rasterizePdf(
  bytes: Uint8Array,
  pages: number[],
  maxEdge?: number,
): Promise<RasterResult> {
  // @hyzyla/pdfium is ESM-only; this module compiles to CommonJS, so it must
  // be pulled in via dynamic import rather than a static (require-producing) one.
  const { PDFiumLibrary } = await import('@hyzyla/pdfium');
  const library = await PDFiumLibrary.init();
  try {
    const doc = await library.loadDocument(bytes);
    try {
      const pageCount = doc.getPageCount();
      const wanted = [...new Set(pages)]
        .filter((n) => n >= 1 && n <= pageCount)
        .sort((a, b) => a - b);
      const out: RasterPage[] = [];

      for (const n of wanted) {
        const page = doc.getPage(n - 1);
        // eslint-disable-next-line no-await-in-loop
        const img = await page.render({
          scale:
            maxEdge === undefined
              ? DEFAULT_SCALE
              : rasterScale(page.getOriginalSize(), maxEdge),
          render: 'bitmap',
        });
        const buf = encodePng(img.data, img.width, img.height);
        out.push({ page: n, png: new Uint8Array(buf) });
      }

      return { pageCount, pages: out };
    } finally {
      doc.destroy();
    }
  } finally {
    library.destroy();
  }
}
