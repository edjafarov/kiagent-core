/** @jest-environment node */
import { multiPagePdf, PROSE_LINES, shifted } from './pdf-fixture';
import { createConverter, parseDetailed } from '../convert';

const conv = (bytes: Uint8Array) =>
  createConverter({ log: jest.fn() })({
    externalId: 'x.pdf',
    type: 'file',
    title: 'x.pdf',
    markdown: null,
    binary: { bytes, mime: 'application/pdf', filename: 'x.pdf' },
    metadata: { mime: 'application/pdf' },
  } as never);

it('a clean 3-page PDF is stamped assessed-ok (deterministic, no at) so the convert worker never re-reads it', async () => {
  const out = await conv(
    multiPagePdf([
      { text: PROSE_LINES },
      { text: PROSE_LINES },
      { text: PROSE_LINES },
    ]),
  );
  expect(out.markdown).toContain('tenant shall pay');
  expect((out.metadata as any).conversion).toEqual({
    status: 'ok',
    quality: 2,
  });
});
it('a blank last page → needs-ocr [3], text intact', async () => {
  const out = await conv(
    multiPagePdf([
      { text: PROSE_LINES },
      { text: PROSE_LINES },
      { blank: true },
    ]),
  );
  expect((out.metadata as any).conversion).toEqual({
    status: 'needs-ocr',
    pages: [3],
    quality: 2,
  });
  expect(out.markdown).toContain('tenant shall pay');
});
it('a 4-page mixed PDF with pages 2–3 scanned → needs-ocr [2,3]', async () => {
  const out = await conv(
    multiPagePdf([
      { text: PROSE_LINES },
      { scan: true },
      { scan: true },
      { text: PROSE_LINES },
    ]),
  );
  expect((out.metadata as any).conversion).toEqual({
    status: 'needs-ocr',
    pages: [2, 3],
    quality: 2,
  });
});
it('a text cover + scanned exhibit → needs-ocr [2]', async () => {
  const out = await conv(multiPagePdf([{ text: PROSE_LINES }, { scan: true }]));
  expect((out.metadata as any).conversion.pages).toEqual([2]);
});
it('a shifted-glyph text layer → needs-ocr on every page, suspect text KEPT', async () => {
  const out = await conv(
    multiPagePdf([
      { text: shifted(PROSE_LINES) },
      { text: shifted(PROSE_LINES) },
    ]),
  );
  expect((out.metadata as any).conversion.pages).toEqual([1, 2]);
  expect(out.markdown).toContain(shifted(PROSE_LINES)[0].slice(0, 20));
});
it('a page of numbers stays good', async () => {
  const nums = Array.from(
    { length: 20 },
    (_, i) =>
      `2026-03-${String(i + 1).padStart(2, '0')}  1.234,56 EUR  -${i},00`,
  );
  const out = await conv(multiPagePdf([{ text: nums }, { text: PROSE_LINES }]));
  expect((out.metadata as any).conversion.status).toBe('ok');
});
it('a whole document under 16 chars stays text-poor (null), as today', async () => {
  const r = await parseDetailed(
    multiPagePdf([{ text: ['Page 1 of 3'] }, { scan: true }]),
    'application/pdf',
    'x.pdf',
  );
  expect(r.markdown).toBeNull();
  expect(r.ocrPages).toBeUndefined();
});
it('the marker is deterministic: converting the same bytes twice gives identical metadata', async () => {
  const b = multiPagePdf([{ text: PROSE_LINES }, { scan: true }]);
  expect(JSON.stringify((await conv(b)).metadata)).toBe(
    JSON.stringify((await conv(b)).metadata),
  );
});

// ── Scan pages and watermark text (scan-text spec §4) ──────────────────────
const WATERMARK = 'Project Alpha reader@example.com 2026-01-02 10:00';
const LONG_TEXT = Array.from({ length: 6 }, () => PROSE_LINES).flat();
const pdf = (bytes: Uint8Array) =>
  parseDetailed(bytes, 'application/pdf', 'x.pdf');

it('a scan whose only text is a repeated angled watermark has no text and no watermark', async () => {
  const r = await pdf(
    multiPagePdf([
      { picture: 1, angled: [WATERMARK] },
      { picture: 1, angled: [WATERMARK] },
      { picture: 1, angled: [WATERMARK] },
    ]),
  );
  expect(r.markdown).toBeNull();
  expect(r.watermark).toBe(true);
});
it('the same angled text on a one-page file is kept', async () => {
  const r = await pdf(
    multiPagePdf([{ picture: 1, angled: [WATERMARK], text: PROSE_LINES }]),
  );
  expect(r.markdown).toContain('Project Alpha');
  expect(r.watermark).toBeUndefined();
});
it('watermark over real text: the watermark goes, the text stays', async () => {
  const r = await pdf(
    multiPagePdf([
      { picture: 1, angled: [WATERMARK], text: LONG_TEXT },
      { picture: 1, angled: [WATERMARK], text: LONG_TEXT },
    ]),
  );
  expect(r.markdown).toContain('tenant shall pay');
  expect(r.markdown).not.toContain('Project Alpha');
  expect(r.watermark).toBe(true);
});
it('a scan page that already has a good text layer is listed, and the file is marked readable', async () => {
  const r = await pdf(
    multiPagePdf([{ picture: 1, text: LONG_TEXT }, { text: PROSE_LINES }]),
  );
  expect(r.ocrPages).toEqual([1]);
  expect(r.readable).toBe(true);
  expect(r.markdown).toContain('tenant shall pay');
});
it('a text page with no picture is not listed', async () => {
  const r = await pdf(multiPagePdf([{ text: LONG_TEXT }, { text: LONG_TEXT }]));
  expect(r.ocrPages).toBeUndefined();
  expect(r.readable).toBeUndefined();
});
it('a page saved as four picture strips is a scan page', async () => {
  const r = await pdf(
    multiPagePdf([{ picture: 4, text: LONG_TEXT }, { text: LONG_TEXT }]),
  );
  expect(r.ocrPages).toEqual([1]);
});
it('a picture under half the page does not make a scan page', async () => {
  // The `scan` fixture page is a 400x500 picture on a 612x792 page (41%).
  const r = await pdf(multiPagePdf([{ text: LONG_TEXT }, { scan: true }]));
  expect(r.ocrPages).toEqual([2]); // listed for having no text, as before
  expect(r.readable).toBeUndefined();
});
it('a text page and a scan page with no text: only the scan is listed, not readable', async () => {
  const r = await pdf(multiPagePdf([{ text: LONG_TEXT }, { picture: 1 }]));
  expect(r.ocrPages).toEqual([2]);
  expect(r.readable).toBeUndefined();
});
it('the commit path writes the readable mark and quality 2', async () => {
  const out = await conv(
    multiPagePdf([{ picture: 1, text: LONG_TEXT }, { text: PROSE_LINES }]),
  );
  expect((out.metadata as any).conversion).toEqual({
    status: 'needs-ocr',
    pages: [1],
    quality: 2,
    readable: true,
  });
});

it('a scan page whose layer is only a stamp is listed but the file is not called readable', async () => {
  const r = await pdf(
    multiPagePdf([{ picture: 1, text: PROSE_LINES }, { text: LONG_TEXT }]),
  );
  expect(r.ocrPages).toEqual([1]);
  expect(r.readable).toBeUndefined();
});
