import type { Document, TextStatus, TextStatusInfo } from '@shared/contracts';

import { isConvertCandidate } from '../workers/convert/classify';
import { CONVERT_WORKER, HAS_TEXT_CHARS } from '../workers/convert/outcome';
import { describeMarker, isLegacyImage } from '../workers/describe/classify';
import {
  classifyDocument,
  isImageDoc,
  isPdfDoc,
  isTinyImage,
} from '../workers/vision/classify';
import { VISION_WORKER } from '../workers/vision/identity';
import { contentChars } from '../workers/vision/merge';
import { convertibleKind } from './converter/kinds';

/** The ledger consumers whose outcomes the status reads: the convert and
 *  vision workers of this build (worker:<name>:v<version>, as the engine
 *  derives them). */
export const TEXT_CONSUMERS = {
  convert: `worker:${CONVERT_WORKER.name}:v${CONVERT_WORKER.version}`,
  vision: `worker:${VISION_WORKER.name}:v${VISION_WORKER.version}`,
} as const;

/** Enough of a stored text to tell whether it holds content (the rest of
 *  the status reads metadata only). */
export const STATUS_HEAD_CHARS = 4096;

/** How long a pending description counts as "on its way" for those who read
 *  the status. The work itself stays parked for as long as it takes. */
const GIVEN_TIME_MS = 24 * 60 * 60 * 1000;

/** The worker's ledger outcome for the document's current change: absent or
 *  deferred means the worker has not finished with it. */
const open = (outcome: string | null | undefined) =>
  outcome == null || outcome === 'deferred';

/**
 * What a person or an assistant is told about a file's text (spec §7). One
 * function over a document and its workers' ledger outcomes, built on the
 * workers' own classifiers so it cannot drift from what they do. `null`: a
 * kind with no status (archives, video, icons, anything that is not a file).
 * `doc.markdown` may be only the head of the text: it is used to tell
 * "has text" when `extraction.chars` is absent.
 */
export function textStatus(
  doc: Document,
  ledger: { convert?: string | null; vision?: string | null },
  now: Date,
): TextStatusInfo | null {
  if (doc.archivedAt) return null;
  if (doc.type !== 'attachment' && doc.type !== 'file') return null;
  const meta = doc.metadata as {
    mime?: unknown;
    filename?: unknown;
    extraction?: unknown;
    conversion?: unknown;
    ocrProgress?: unknown;
  };
  const kind =
    isPdfDoc(doc) ||
    (isImageDoc(doc) && !isTinyImage(doc)) ||
    convertibleKind(
      typeof meta.mime === 'string' ? meta.mime : undefined,
      typeof meta.filename === 'string'
        ? meta.filename
        : (doc.title ?? undefined),
    ) !== null;
  if (!kind) return null;

  const extraction =
    meta.extraction && typeof meta.extraction === 'object'
      ? (meta.extraction as Record<string, unknown>)
      : null;
  const conversion =
    meta.conversion && typeof meta.conversion === 'object'
      ? (meta.conversion as Record<string, unknown>)
      : null;
  const hasText =
    (typeof extraction?.chars === 'number'
      ? extraction.chars
      : contentChars(doc.markdown ?? '')) >= HAS_TEXT_CHARS;

  const marker = describeMarker(doc);
  const pending = marker ? marker.pages.length > 0 : isLegacyImage(doc);
  const given =
    marker !== null && now.getTime() - Date.parse(marker.at) < GIVEN_TIME_MS;
  let stillToRead =
    (isConvertCandidate(doc) && open(ledger.convert)) ||
    (classifyDocument(doc) === 'candidate' && open(ledger.vision));
  // Left for the model on a device with no recognition: both workers keep
  // it parked for good, but a reader is not told "not read yet" for ever.
  if (marker?.ungrounded && !extraction) stillToRead = stillToRead && given;

  let status: TextStatus;
  if (!hasText) status = stillToRead || (pending && given) ? 'waiting' : 'none';
  else {
    // A finished extraction is the last word: conversion markers written
    // before it no longer count.
    const missing = extraction
      ? Number(extraction.pagesSkipped) > 0 ||
        Number(extraction.pagesFailed) > 0 ||
        extraction.truncated === true ||
        extraction.raster === 'failed'
      : meta.ocrProgress != null ||
        (conversion?.status === 'needs-ocr' && conversion.readable !== true) ||
        conversion?.status === 'failed' ||
        conversion?.truncated === true;
    status = missing ? 'partial' : 'ready';
  }
  return { status, ...(pending ? { descriptions: 'pending' as const } : {}) };
}

const NOTES: Partial<Record<TextStatus, string>> = {
  waiting: 'Kia has not read this file yet.',
  none: 'Kia found no readable text in this file.',
  partial: 'Kia read only part of this file.',
};
/** The sentence an assistant can repeat; none for `ready`. */
export const textNote = (status: TextStatus): string | undefined =>
  NOTES[status];
