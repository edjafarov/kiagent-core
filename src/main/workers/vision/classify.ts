import type { Document } from '@shared/contracts';
import {
  MAX_FETCH_BYTES,
  MAX_LOCAL_IMAGE_BYTES,
  VISUAL_EXTENSIONS,
} from '@shared/file-indexability';

import { QUALITY_VERSION } from '@main/core/engine/text-quality';

import { HAS_TEXT_CHARS, pdfReadyForOcr } from '../convert/outcome';

/** Canonical visual-candidate extensions. Also consumed by the store's
 *  `extractionStats` display query, which mirrors this classifier in SQL —
 *  keep the regexp derived from this list so the two can never drift.
 *
 *  Canonical definition moved to `@shared/file-indexability`'s
 *  `VISUAL_EXTENSIONS` (a Set, whose insertion order matches this array's
 *  order exactly); re-exported here under the name every caller uses. */
export const VISUAL_EXTS: readonly string[] = [...VISUAL_EXTENSIONS];
const VISUAL_EXT_RE = new RegExp(`\\.(${VISUAL_EXTS.join('|')})$`, 'i');
const TINY_IMAGE_BYTES = 8 * 1024;
export const MAX_IMAGE_BYTES = MAX_LOCAL_IMAGE_BYTES;
export const MAX_PDF_BYTES = MAX_FETCH_BYTES;
/** Pages of one document left for a description (the describe worker). */
export const MAX_PAGES = 20;
/** Pages recognition reads, OCR_WINDOW per work() run. */
export const MAX_OCR_PAGES = 200;
export const OCR_WINDOW = 10;

interface VisualMeta {
  mime?: string;
  filename?: string;
  maildir?: true;
  sizeBytes?: number;
  /** Local-folder docs ingested before 2026-07 carry only this key. */
  size?: number;
  extraction?: unknown;
  conversion?: unknown;
  /** Windowed OCR in flight (vision-worker). */
  ocrProgress?: unknown;
}

export function isPdfDoc(doc: Document): boolean {
  const meta = doc.metadata as VisualMeta;
  if (meta.maildir === true) return false;
  const name = meta.filename ?? doc.title ?? '';
  return meta.mime === 'application/pdf' || /\.pdf$/i.test(name);
}

// Formats llama.cpp's bundled stb_image can decode for the VLM `see` pass.
// HEIC/WebP/TIFF are decodable by apple-vision OCR (pass 1) but NOT by the
// VLM — handing them to `see` fails on every attempt.
const VLM_DECODABLE_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/bmp',
]);
const VLM_UNDECODABLE_EXT_RE = /\.(webp|heic|heif|tiff?)$/i;

/** Can the VLM (`see`) decode this image? True for PNG/JPEG/GIF/BMP. Decided
 *  by mime when present (an `image/*` mime outside the decodable set — HEIC,
 *  WebP, TIFF — is undecodable), else by filename extension. Unknown formats
 *  default to TRUE so a possibly-fine image still gets its pass-2 attempt;
 *  only formats we can positively identify as undecodable are excluded, which
 *  keeps text-poor HEIC/WebP/TIFF from re-driving pass 2 forever. */
export function isVlmDecodable(doc: Document): boolean {
  const meta = doc.metadata as VisualMeta;
  const { mime } = meta;
  // metadata is connector-supplied JSON — non-string values count as absent
  // (same guard as classifyDocument; a throw here would defer-loop the doc).
  if (typeof mime === 'string' && mime.startsWith('image/'))
    return VLM_DECODABLE_MIME.has(mime);
  const name = meta.filename ?? doc.title ?? '';
  return !VLM_UNDECODABLE_EXT_RE.test(name);
}

// `image/*` formats neither text recognition nor the vision model can open:
// drawings (SVG), scanned-book containers (DjVu), editor files, icons. Taken
// for images they failed on every attempt and ended as failed work.
const UNREADABLE_IMAGE_MIMES = new Set([
  'image/svg+xml',
  'image/vnd.djvu',
  'image/x-djvu',
  'image/vnd.adobe.photoshop',
  'image/x-xcf',
  'image/vnd.dwg',
  'image/vnd.dxf',
  'image/x-icon',
  'image/vnd.microsoft.icon',
  'image/x-eps',
  'image/emf',
  'image/wmf',
]);

/** An image text recognition can open (by mime, else by extension). */
export function isImageDoc(doc: Document): boolean {
  const meta = doc.metadata as VisualMeta;
  const name = meta.filename ?? doc.title ?? '';
  // typeof guard: metadata is connector-supplied JSON and a throw out of
  // `matches()` stops the worker's feed loop permanently — a non-string
  // mime must classify as absent, not crash.
  return (
    (typeof meta.mime === 'string' &&
      meta.mime.startsWith('image/') &&
      !UNREADABLE_IMAGE_MIMES.has(meta.mime.toLowerCase())) ||
    (!isPdfDoc(doc) && VISUAL_EXT_RE.test(name) && !/\.pdf$/i.test(name))
  );
}
/** Under 8 KiB by its declared size: an icon or a tracking pixel. */
export function isTinyImage(doc: Document): boolean {
  const meta = doc.metadata as VisualMeta;
  return (
    (meta.sizeBytes ?? meta.size ?? Number.MAX_SAFE_INTEGER) < TINY_IMAGE_BYTES
  );
}

export function classifyDocument(doc: Document): 'candidate' | 'skip' {
  if (doc.archivedAt) return 'skip';
  if (doc.type !== 'attachment' && doc.type !== 'file') return 'skip';
  const meta = doc.metadata as VisualMeta;
  if (meta.maildir === true || meta.extraction != null) return 'skip'; // already enriched
  // Windowed OCR in progress: continue it even though markdown exists now.
  if (meta.ocrProgress != null && typeof meta.ocrProgress === 'object')
    return 'candidate';
  // A PDF with listed pages to OCR keeps its text layer; markdown exists.
  // One listed under older rules waits for the convert worker's re-check,
  // which makes the list again (and re-feeds the file here).
  const conv = meta.conversion as
    | { status?: unknown; quality?: unknown }
    | undefined;
  if (conv?.status === 'needs-ocr')
    return conv.quality === QUALITY_VERSION ? 'candidate' : 'skip';
  const pdf = isPdfDoc(doc);
  const image = isImageDoc(doc);
  if (!pdf && !image) return 'skip';
  // PDFs go to the parser first (workers/convert); only one it found
  // text-poor, could not parse, or would not fetch reaches OCR.
  if (pdf && !pdfReadyForOcr(meta.conversion)) return 'skip';
  if (image && isTinyImage(doc)) return 'skip';
  // Over the cap by DECLARED size: skip before any fetch. Fetching first
  // only to discard would, for a cloud source whose transport refuses
  // bodies that large, throw → defer → re-drive the same doc forever.
  const declared = meta.sizeBytes ?? meta.size;
  if (
    typeof declared === 'number' &&
    declared > (pdf ? MAX_PDF_BYTES : MAX_IMAGE_BYTES)
  )
    return 'skip';
  if ((doc.markdown ?? '').trim().length >= HAS_TEXT_CHARS) return 'skip'; // has real text already
  return 'candidate';
}
