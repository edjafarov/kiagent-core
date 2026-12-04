/** @jest-environment node */
import type { Document } from '@shared/contracts';

import { textNote, textStatus } from '../text-status';

const NOW = new Date('2026-12-04T12:00:00Z');
const HOUR_AGO = '2026-12-04T11:00:00.000Z';
const TWO_DAYS_AGO = '2026-12-02T11:00:00.000Z';
const TEXT = 'The tenant shall pay the rent on the first day of each month.';

const doc = (
  metadata: Record<string, unknown>,
  markdown: string | null = null,
  over: Partial<Document> = {},
) =>
  ({
    id: 'd',
    accountId: 'a',
    externalId: 'x',
    type: 'file',
    title: 'file',
    markdown,
    metadata,
    createdAt: null,
    parentId: null,
    contentHash: 'h',
    seq: 1,
    ingestSeq: 1,
    archivedAt: null,
    languages: [],
    ingestedAt: '2026-01-01',
    updatedAt: '2026-01-01',
    scopeRootId: null,
    ...over,
  }) as Document;
const pdf = (meta: Record<string, unknown>, markdown: string | null = null) =>
  doc(
    { mime: 'application/pdf', filename: 'a.pdf', sizeBytes: 50_000, ...meta },
    markdown,
  );
const image = (meta: Record<string, unknown>, markdown: string | null = null) =>
  doc(
    { mime: 'image/jpeg', filename: 'a.jpg', sizeBytes: 50_000, ...meta },
    markdown,
  );
const of = (
  d: Document,
  ledger: { convert?: string | null; vision?: string | null } = {},
) => textStatus(d, ledger, NOW);

describe('which files have a status', () => {
  it('a mail message kept as a file in a mail folder, as the converter reads it', () => {
    const message = doc({ maildir: true, sizeBytes: 4_000 }, null, {
      title: '1733300000.M1P2.host:2,S',
    });
    expect(of(message)).toEqual({ status: 'waiting' });
    expect(of(message, { convert: 'failed' })).toEqual({ status: 'none' });
  });
  it('PDFs, images of 8 KB or more, and other kinds the converter reads', () => {
    expect(of(pdf({}))).not.toBeNull();
    expect(of(image({}))).not.toBeNull();
    expect(
      of(
        doc({
          mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          filename: 'a.docx',
        }),
      ),
    ).not.toBeNull();
  });
  it('not archives, video, tiny images, or documents that are not files', () => {
    expect(of(doc({ mime: 'application/zip', filename: 'a.zip' }))).toBeNull();
    expect(of(doc({ mime: 'video/mp4', filename: 'a.mp4' }))).toBeNull();
    expect(of(image({ sizeBytes: 2000 }))).toBeNull();
    expect(of(pdf({}, TEXT), {})).not.toBeNull();
    expect(
      of(doc({ mime: 'application/pdf' }, TEXT, { type: 'email.thread' })),
    ).toBeNull();
  });
});

describe('waiting: no text yet, and something is still coming', () => {
  it('a new PDF the converter has not reached', () => {
    expect(of(pdf({}))).toEqual({ status: 'waiting' });
    expect(of(pdf({}), { convert: 'deferred' })).toEqual({ status: 'waiting' });
  });
  it('a scan waiting for recognition', () => {
    expect(
      of(pdf({ conversion: { status: 'text-poor' } }), { convert: 'done' }),
    ).toEqual({
      status: 'waiting',
    });
  });
  it('a picture with nothing written on it whose description is on its way', () => {
    expect(
      of(
        image(
          {
            extraction: { engine: 'local-ocr', v: 2, chars: 0 },
            describe: { pages: [1], at: HOUR_AGO },
          },
          '',
        ),
        { vision: 'done' },
      ),
    ).toEqual({ status: 'waiting', descriptions: 'pending' });
  });
  it('a file left for the model on a device with no recognition, for a day', () => {
    const parked = (at: string) =>
      image({ describe: { pages: [1], at, ungrounded: true } });
    expect(of(parked(HOUR_AGO), { vision: 'deferred' })).toEqual({
      status: 'waiting',
      descriptions: 'pending',
    });
    expect(of(parked(TWO_DAYS_AGO), { vision: 'deferred' })).toEqual({
      status: 'none',
      descriptions: 'pending',
    });
  });
});

describe('none: no text, and nothing more is coming', () => {
  it('recognition finished and found nothing', () => {
    expect(
      of(
        pdf(
          {
            conversion: { status: 'text-poor' },
            extraction: { engine: 'local-ocr', v: 2, chars: 0 },
          },
          '',
        ),
        {
          vision: 'done',
        },
      ),
    ).toEqual({ status: 'none' });
  });
  it('recognition gave up, could not get the bytes, or the file is too large', () => {
    const scan = pdf({ conversion: { status: 'text-poor' } });
    expect(of(scan, { vision: 'failed' })).toEqual({ status: 'none' });
    expect(of(scan, { vision: 'skip' })).toEqual({ status: 'none' });
    expect(
      of(pdf({ conversion: { status: 'too-large' }, sizeBytes: 900_000_000 })),
    ).toEqual({
      status: 'none',
    });
    expect(of(pdf({ conversion: { status: 'unavailable' } }))).toEqual({
      status: 'none',
    });
  });
  it('a picture whose description never came within a day', () => {
    expect(
      of(
        image(
          {
            extraction: { engine: 'local-ocr', v: 2, chars: 0 },
            describe: { pages: [1], at: TWO_DAYS_AGO },
          },
          '',
        ),
      ),
    ).toEqual({ status: 'none', descriptions: 'pending' });
  });
  it('a file closed without a description on a device with no recognition, once its day is over', () => {
    const closed = (at: string) =>
      image({
        describe: { pages: [], at, ungrounded: true, vlm: 'unavailable' },
      });
    expect(of(closed(TWO_DAYS_AGO), { vision: 'deferred' })).toEqual({
      status: 'none',
    });
    expect(of(closed(HOUR_AGO), { vision: 'deferred' })).toEqual({
      status: 'waiting',
    });
  });
  it('a scan whose recognised text is all empty but which has a description reads as having text', () => {
    expect(
      of(
        pdf(
          {
            conversion: { status: 'text-poor' },
            extraction: { engine: 'local-ocr', v: 2, chars: 20 },
            describe: { pages: [2], at: TWO_DAYS_AGO },
          },
          '--- page 1 ---\n\n**Description (by a vision model, figures may be wrong):** A borehole drawing',
        ),
      ),
    ).toEqual({ status: 'ready', descriptions: 'pending' });
  });
});

describe('partial: text, with some of it missing', () => {
  it('recognition still has listed pages to read, or gave them up', () => {
    const listed = pdf(
      { conversion: { status: 'needs-ocr', pages: [3], quality: 2 } },
      TEXT,
    );
    expect(of(listed)).toEqual({ status: 'partial' });
    expect(of(listed, { vision: 'failed' })).toEqual({ status: 'partial' });
    expect(
      of(
        pdf(
          {
            conversion: { status: 'text-poor' },
            ocrProgress: { pageCount: 30, pages: { 1: TEXT } },
          },
          TEXT,
        ),
      ),
    ).toEqual({ status: 'partial' });
  });
  it('listed pages that all have a text layer already do not make it partial', () => {
    expect(
      of(
        pdf(
          {
            conversion: {
              status: 'needs-ocr',
              pages: [3],
              quality: 2,
              readable: true,
            },
          },
          TEXT,
        ),
      ),
    ).toEqual({ status: 'ready' });
  });
  it('the conversion was cut, or pages were skipped, failed to render, or the text was cut', () => {
    expect(
      of(
        pdf(
          { conversion: { status: 'ok', truncated: true, quality: 2 } },
          TEXT,
        ),
      ),
    ).toEqual({
      status: 'partial',
    });
    for (const extra of [
      { pagesSkipped: 50 },
      { pagesFailed: 1 },
      { truncated: true },
    ])
      expect(
        of(
          pdf(
            { extraction: { engine: 'local-ocr', v: 2, chars: 500, ...extra } },
            TEXT,
          ),
        ),
      ).toEqual({ status: 'partial' });
    expect(
      of(pdf({ extraction: { raster: 'failed', v: 2, chars: 50 } }, TEXT)),
    ).toEqual({
      status: 'partial',
    });
  });
  it('a finished extraction is the last word: an old needs-ocr marker under it no longer counts', () => {
    expect(
      of(
        pdf(
          {
            conversion: { status: 'needs-ocr', pages: [3], quality: 2 },
            extraction: { engine: 'local-ocr', v: 2, chars: 500 },
          },
          TEXT,
        ),
      ),
    ).toEqual({ status: 'ready' });
  });
});

describe('ready', () => {
  it('a parsed PDF, also while it waits for the one-time re-check', () => {
    expect(of(pdf({ conversion: { status: 'ok', quality: 2 } }, TEXT))).toEqual(
      { status: 'ready' },
    );
    expect(
      of(pdf({ conversion: { status: 'ok' } }, TEXT), { convert: 'deferred' }),
    ).toEqual({
      status: 'ready',
    });
  });
  it('a file finished before this change (an extraction without chars) stays ready', () => {
    expect(
      of(
        pdf(
          {
            conversion: { status: 'text-poor' },
            extraction: { engine: 'local-ocr', at: 'x' },
          },
          `**Text content (OCR):**\n\n${TEXT}`,
        ),
      ),
    ).toEqual({ status: 'ready' });
  });
  it('an old image with text is ready, with its description pending', () => {
    expect(
      of(
        image(
          { extraction: { engine: 'local-ocr', at: 'x' } },
          `**Text content (OCR):**\n\n${TEXT}`,
        ),
      ),
    ).toEqual({ status: 'ready', descriptions: 'pending' });
  });
  it('labels and page markers alone are not text', () => {
    expect(
      of(
        pdf(
          { extraction: { engine: 'local-ocr', at: 'x' } },
          '--- page 1 ---\n\n**Text content (OCR):**\n\nab',
        ),
      ),
    ).toEqual({ status: 'none' });
  });
});

it('each status but ready has one sentence for the assistant', () => {
  expect(textNote('waiting')).toBe('Kia has not read this file yet.');
  expect(textNote('none')).toBe('Kia found no readable text in this file.');
  expect(textNote('partial')).toBe('Kia read only part of this file.');
  expect(textNote('ready')).toBeUndefined();
});
