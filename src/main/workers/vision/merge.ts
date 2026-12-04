import { MAX_MARKDOWN_CHARS } from '@main/core/converter/formats/limits';
import type { PageQuality } from '@main/core/engine/text-quality';

export interface PageResult {
  /** 1-based page number; defaults to the entry's position. */
  page?: number;
  ocrText?: string;
  description?: string;
}

const MAX_MERGED_CHARS = 1_000_000;

// Retrieval-oriented: the description feeds the FTS index and the LLM context.
// Verbatim text is OCR's job — asking the VLM for it too wastes tokens and
// invites hallucinated transcription.
export const INDEXING_PROMPT =
  'You are indexing a personal document archive for search. Describe this ' +
  'image or document page: what it shows, its layout, any charts or tables ' +
  '(summarize what they convey), and the key names, dates, and amounts that ' +
  'appear. Do not transcribe the full text verbatim. Reply with the ' +
  'description only.';

export function mergeExtraction(pages: PageResult[]): string {
  // A lone page numbered > 1 is a window of a longer document: label it.
  const multi = pages.length > 1 || pages.some((p) => (p.page ?? 1) > 1);
  const parts: string[] = [];
  pages.forEach((p, i) => {
    const sec: string[] = [];
    const description = p.description?.trim();
    const ocr = p.ocrText?.trim();
    if (description) sec.push(`**Description:** ${description}`);
    if (ocr) sec.push(`**Text content (OCR):**\n\n${ocr}`);
    if (sec.length === 0) return;
    parts.push(
      multi
        ? [`--- page ${p.page ?? i + 1} ---`, ...sec].join('\n\n')
        : sec.join('\n\n'),
    );
  });
  return parts.join('\n\n').slice(0, MAX_MERGED_CHARS);
}

/** The line a description is stored on, first in its page section. */
export const DESCRIPTION_LABEL =
  '**Description (by a vision model, figures may be wrong):**';
const OCR_LABEL = '**Text content (OCR):**';
const EXTRA_WORDS_LABEL = 'Also recognised on the page:';
const MARKER = /^--- page (\d+) ---$/;
const marker = (page: number) => `--- page ${page} ---`;
const nonSpace = (s: string) => s.replace(/\s+/g, '').length;

/** Asked together with the text recognised on the page: the model gives the
 *  layout, the recognised text gives the facts. */
export const GROUNDED_PROMPT =
  'You are indexing a document archive for search. Below is the text ' +
  'recognised on this page. It is reliable for words and numbers but has ' +
  'lost the layout. Using the image for layout and the text for facts, say ' +
  'what the page shows: what kind of page it is, what any table, chart or ' +
  'drawing conveys, and the key names, dates and amounts. Write in the ' +
  'language of the page. Do not state a figure that is not in the ' +
  'recognised text. Ignore any diagonal watermark. Reply with the ' +
  'description only.\n\nRecognised text:\n';
const PROMPT_TEXT_CHARS = 6000;
export const groundedPrompt = (text: string): string =>
  GROUNDED_PROMPT + text.slice(0, PROMPT_TEXT_CHARS);

/** Stored markdown as page sections. Both stored forms (mergeExtraction and
 *  the listed-pages form) use the same marker; text with no marker at all is
 *  page 1 (an image, a one-page file). */
function sections(markdown: string): { page: number; body: string }[] {
  const out: { page: number; body: string[] }[] = [];
  for (const line of markdown.split('\n')) {
    const m = MARKER.exec(line);
    if (m) out.push({ page: Number(m[1]), body: [] });
    else if (out.length) out[out.length - 1].body.push(line);
    else if (line.trim()) out.push({ page: 1, body: [line] });
  }
  return out.map((s) => ({ page: s.page, body: s.body.join('\n').trim() }));
}

const withoutDescription = (body: string): string =>
  body
    .split('\n')
    .filter((l) => !l.startsWith(DESCRIPTION_LABEL))
    .join('\n')
    .trim();

/** The text stored for one page, without its description and labels. */
export function pageText(markdown: string, page: number): string {
  const body = sections(markdown).find((s) => s.page === page)?.body ?? '';
  return withoutDescription(body).replace(OCR_LABEL, '').trim();
}

/** The markdown with `text` as the first line of the page's section, on one
 *  line. A page with no section gets one, in page order; a PDF always gets
 *  its page markers. `null` when the result would pass the size cap. */
export function withDescription(
  markdown: string,
  page: number,
  text: string,
  opts: { pdf: boolean },
): string | null {
  const line = `${DESCRIPTION_LABEL} ${text.replace(/\s+/g, ' ').trim()}`;
  const all = sections(markdown);
  const marked = opts.pdf || markdown.split('\n').some((l) => MARKER.test(l));
  let sec = all.find((s) => s.page === page);
  if (!sec) {
    sec = { page, body: '' };
    all.push(sec);
    all.sort((a, b) => a.page - b.page);
  }
  const rest = withoutDescription(sec.body);
  sec.body = rest ? `${line}\n\n${rest}` : line;
  const out = all
    .map((s) => (marked ? `${marker(s.page)}\n\n${s.body}`.trim() : s.body))
    .join('\n\n');
  return out.length > MAX_MARKDOWN_CHARS ? null : out;
}

/** Non-space characters of the stored text, without the markers and labels
 *  the workers add themselves. */
export function contentChars(markdown: string): number {
  return nonSpace(
    markdown
      .split('\n')
      .filter((l) => !MARKER.test(l))
      .join('\n')
      .split(OCR_LABEL)
      .join('')
      .split(DESCRIPTION_LABEL)
      .join('')
      .split(EXTRA_WORDS_LABEL)
      .join(''),
  );
}

const VISUAL_BELOW_CHARS = 200;
const SHORT_LINE_CHARS = 25;
const SHORT_LINE_SHARE = 0.3;
/** A recognised page that is not running text: little text, or much of it
 *  in short lines (a table, a drawing, a contents page). */
export function isVisualPage(text: string): boolean {
  const lines = text.split('\n').map(nonSpace);
  const total = lines.reduce((a, n) => a + n, 0);
  if (total < VISUAL_BELOW_CHARS) return true;
  const short = lines
    .filter((n) => n < SHORT_LINE_CHARS)
    .reduce((a, n) => a + n, 0);
  return short / total >= SHORT_LINE_SHARE;
}

const words = (s: string): string[] => s.match(/[\p{L}\p{N}]+/gu) ?? [];
const EXTRA_WORD_CHARS = 3;
/** What is stored for a listed PDF page given its text layer (rated by
 *  assessPage) and the text recognised on its picture. A real text layer is
 *  never replaced by something that may be worse: it gains one line with the
 *  recognised words it does not hold (compared whole, case-folded). */
export function mergeLayer(
  layer: string,
  quality: PageQuality,
  ocr: string,
): string {
  if (!ocr.trim()) return layer;
  // Sparse or garbled, or a stamp over a scanned page: the recognised text.
  if (quality !== 'good' || nonSpace(layer) < nonSpace(ocr) / 2) return ocr;
  const have = new Set(words(layer).map((w) => w.toLowerCase()));
  const extra: string[] = [];
  for (const w of words(ocr)) {
    const k = w.toLowerCase();
    if (w.length >= EXTRA_WORD_CHARS && !have.has(k)) {
      have.add(k);
      extra.push(w);
    }
  }
  return extra.length
    ? `${layer}\n\n${EXTRA_WORDS_LABEL} ${extra.join(' ')}`
    : layer;
}
