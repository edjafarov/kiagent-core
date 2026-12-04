/**
 * What the convert worker takes. Free of the converter itself, so the status
 * of a file (core/text-status.ts) can ask from any process.
 */
import type { Document } from '@shared/contracts';
import {
  MAX_CLOUD_BINARY_BYTES,
  MAX_FETCH_BYTES,
} from '@shared/file-indexability';

import {
  convertibleKind,
  type ConvertibleKind,
} from '@main/core/converter/kinds';
import { QUALITY_VERSION } from '@main/core/engine/text-quality';

import { HAS_TEXT_CHARS } from './outcome';

/** Largest file the worker fetches+parses, per kind: PDFs up to the fetch
 *  cap; everything else up to the LARGEST eager cap (cloud, 25 MiB) — their
 *  parsers inline images and are not hardened for huge inputs. The worker
 *  does not know the source's profile; a local file over ITS eager cap is
 *  `bytes: 'none'`, whose fetchBytes returns null without reading. */
export function convertCapFor(kind: ConvertibleKind): number {
  return kind === 'pdf' ? MAX_FETCH_BYTES : MAX_CLOUD_BINARY_BYTES;
}

export interface ConvertMeta {
  mime?: unknown;
  filename?: unknown;
  maildir?: unknown;
  sizeBytes?: unknown;
  /** Local-folder docs ingested before 2026-07 carry only this key. */
  size?: unknown;
  conversion?: unknown;
  extraction?: unknown;
  ocrProgress?: unknown;
}

export const str = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : undefined;
export const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

export function fileName(doc: Document): string | undefined {
  const meta = doc.metadata as ConvertMeta;
  return meta.maildir === true
    ? 'message.eml'
    : (str(meta.filename) ?? doc.title ?? undefined);
}

/** A document the converter can parse that has no text and no outcome yet —
 *  whichever source it came from. Sources that push bytes at commit time are
 *  parsed there and arrive with markdown, so this only sees what that path
 *  left empty: bytes-less attachments (Gmail), and binaries the commit path
 *  found text-poor or could not parse (re-parsed once here to record why). */
export function isConvertCandidate(doc: Document): boolean {
  if (doc.archivedAt) return false;
  if (doc.type !== 'attachment' && doc.type !== 'file') return false;
  const meta = doc.metadata as ConvertMeta;
  if (meta.extraction != null) return false;
  const kind = convertibleKind(str(meta.mime), fileName(doc));
  if (kind === null) return false;
  if (meta.conversion != null) {
    // too-large is cap-relative: re-admit when the current cap admits it.
    const { status: st, bytes: fetched } = meta.conversion as {
      status?: unknown;
      bytes?: unknown;
    };
    const declared = num(meta.sizeBytes) ?? num(meta.size);
    // The observed size wins: a body larger than its declared size stays
    // too-large until the cap itself grows past it.
    const reAdmitTooLarge =
      st === 'too-large' &&
      declared !== undefined &&
      Math.max(declared, num(fetched) ?? 0) <= convertCapFor(kind);
    return reAdmitTooLarge || needsRecheck(doc, kind);
  }
  if ((doc.markdown ?? '').trim().length >= HAS_TEXT_CHARS)
    return needsRecheck(doc, kind);
  return true;
}

/** A PDF with text that the current rules (QUALITY_VERSION) have not looked
 *  at: no marker, or `ok` / `needs-ocr` stamped by older rules. Whether a
 *  page is a scan cannot be told from the stored text, so work() fetches and
 *  parses it once. A file recognition has started on keeps its page list.
 *  O(1) in the markdown: matches() runs over every feed row. */
export function needsRecheck(doc: Document, kind: ConvertibleKind): boolean {
  if (kind !== 'pdf') return false;
  const meta = doc.metadata as ConvertMeta;
  const conv = meta.conversion as
    | { status?: unknown; quality?: unknown }
    | undefined;
  if (conv != null) {
    if (conv.quality === QUALITY_VERSION) return false;
    if (conv.status === 'needs-ocr') {
      if (meta.ocrProgress != null) return false;
    } else if (conv.status !== 'ok') return false;
  }
  return (doc.markdown ?? '').trim().length >= HAS_TEXT_CHARS;
}
