import type { Document } from '@shared/contracts';

import { isPdfDoc } from '../vision/classify';

/** `metadata.describe`: the pages a vision model should still describe,
 *  written by the vision worker when the recognised text is saved. */
export interface DescribeMarker {
  pages: number[];
  /** When the list was first written; readers of the pending state stop
   *  waiting 24 hours after it. */
  at: string;
  /** Nothing on the device recognises text: the model is the only reader. */
  ungrounded?: true;
  /** Who described the pages so far (moved to `extraction` at the end). */
  providers?: DescribedBy[];
  /** Closed without a description on a file that has no `extraction`. */
  vlm?: CloseReason;
}
export interface DescribedBy {
  providerId: string;
  modelId: string;
  pages: number;
}
/** Why a file was closed without a description. */
export type CloseReason = 'unavailable' | 'undecodable' | 'no-bytes';

export function describeMarker(doc: Document): DescribeMarker | null {
  const d = (doc.metadata as { describe?: unknown }).describe;
  if (!d || typeof d !== 'object') return null;
  const { pages } = d as { pages?: unknown };
  if (!Array.isArray(pages)) return null;
  return {
    ...(d as DescribeMarker),
    pages: pages.filter((n): n is number => Number.isInteger(n) && n >= 1),
  };
}

/** An image finished before every image got a description: recognised text
 *  only, by the old rules (`v` absent), and never tried with the model. */
export function isLegacyImage(doc: Document): boolean {
  if (isPdfDoc(doc)) return false;
  const e = (doc.metadata as { extraction?: unknown }).extraction as
    | { engine?: unknown; v?: unknown; vlm?: unknown }
    | null
    | undefined;
  return e?.engine === 'local-ocr' && e.v == null && e.vlm == null;
}

/** What the describe worker takes (spec §6.1). */
export function isDescribeCandidate(doc: Document): boolean {
  if (doc.archivedAt) return false;
  if (doc.type !== 'attachment' && doc.type !== 'file') return false;
  // Recognition is still working on it: its text and its list will change.
  if ((doc.metadata as { ocrProgress?: unknown }).ocrProgress != null)
    return false;
  const marker = describeMarker(doc);
  if (marker) return marker.pages.length > 0;
  return isLegacyImage(doc);
}
