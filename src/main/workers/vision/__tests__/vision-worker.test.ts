/** @jest-environment node */
import type { Change, Document, WorkerSession } from '@shared/contracts';
import { LaneClosedError, NoProviderError } from '@main/core/inference';
import { MAX_LOCAL_BINARY_BYTES } from '@shared/file-indexability';
import {
  multiPagePdf,
  PROSE_LINES,
  shifted,
} from '@main/core/engine/__tests__/pdf-fixture';
import {
  ConverterCrashedError,
  ConverterTimeoutError,
  ConverterUnavailableError,
} from '@main/core/converter/converter';
import { HelperTimeoutError } from '../rasterize';
import type { Rasterizer } from '../rasterize';

import { MAX_PDF_BYTES } from '../classify';
import { createVisionWorker } from '../vision-worker';

/** Rasterizer result for pages 1..n holding the given PNGs. */
const raster = (...pngs: Uint8Array[]) => ({
  pageCount: pngs.length,
  pages: pngs.map((png, i) => ({ page: i + 1, png })),
});

const baseDoc = {
  id: 'd',
  accountId: 'a',
  externalId: 'x',
  type: 'attachment',
  title: 'scan.pdf',
  markdown: null,
  metadata: {
    mime: 'application/pdf',
    sizeBytes: 50_000,
    conversion: { status: 'text-poor' },
  },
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
} as Document;

function fakeSession(
  over: Partial<WorkerSession> = {},
): WorkerSession & { enriched: any[] } {
  const enriched: any[] = [];
  const s: WorkerSession & { enriched: any[] } = {
    enriched,
    signal: new AbortController().signal,
    inference: async () => 'x',
    // Recognition only: this worker never calls the vision model.
    see: async () => {
      throw new Error('the vision worker must not call the model');
    },
    seeWithMeta: async () => {
      throw new Error('the vision worker must not call the model');
    },
    read: async () => 'plenty of ocr text '.repeat(20), // > 200 chars
    hear: async () => 'a transcript',
    fetchBytes: async () => new Uint8Array(100_000),
    bump: async () => 1,
    mayBecomeReady: () => false,
    emit: () => {},
    enrich: (e) => enriched.push(e),
    log: () => {},
    ...over,
  };
  return s;
}
const ANY = expect.any(String);
const PROSE_PAGE = Array.from({ length: 10 }, () => 'a'.repeat(80)).join('\n');
const noRead = async (): Promise<string> => {
  throw new NoProviderError('read');
};
const pngDoc = (over: Record<string, unknown> = {}) =>
  change({
    title: 'photo.png',
    type: 'file',
    metadata: {
      mime: 'image/png',
      filename: 'photo.png',
      sizeBytes: 50_000,
      ...over,
    },
  });

const change = (doc: Partial<Document>) =>
  ({ seq: 1, kind: 'document', document: { ...baseDoc, ...doc } }) as Change;

it('OCR-sufficient PDF → done, enrich with per-page OCR, no `see` call', async () => {
  const session = fakeSession();
  const see = jest.spyOn(session, 'see');
  const rasterizer: Rasterizer = {
    pdfToPngs: jest.fn(async () =>
      raster(new Uint8Array([1]), new Uint8Array([2])),
    ),
  };

  const worker = createVisionWorker({
    rasterizer,
    laneOpen: () => true,
  });

  const result = await worker.work(change({}), session);

  expect(result).toBe('done');
  expect(session.enriched).toHaveLength(1);
  expect(session.enriched[0].markdown).toContain('--- page 1 ---');
  expect(session.enriched[0].markdown).toContain('plenty of ocr text');
  expect(session.enriched[0].metadata?.extraction?.engine).toBe('local-ocr');
  expect(see).not.toHaveBeenCalled();
});

it('a PDF with little recognised text completes after recognition and leaves its page for a description', async () => {
  const session = fakeSession({ read: async () => 'thin' });
  const worker = createVisionWorker({
    rasterizer: { pdfToPngs: jest.fn(async () => raster(new Uint8Array([1]))) },
    laneOpen: () => true,
  });

  expect(await worker.work(change({}), session)).toBe('done');
  expect(session.enriched).toEqual([
    {
      documentId: 'd',
      markdown: '**Text content (OCR):**\n\nthin',
      metadata: {
        ocrProgress: undefined,
        extraction: { engine: 'local-ocr', at: ANY, v: 2, chars: 4 },
        describe: { pages: [1], at: ANY },
      },
    },
  ]);
});

// Finding 3: a crashed OCR helper is transient, not "no provider". It must
// DEFER (so the re-drive recovers the doc) rather than silently degrade to
// pass 2 — which, before the fix, left a doc permanently OCR-less.
it('read throws a generic error (helper crash) → retry, no enrich', async () => {
  const see = jest.fn(async () => 'a description of the page');
  const session = fakeSession({
    read: async () => {
      throw new Error('helper segfault');
    },
    see,
  });
  const rasterizer: Rasterizer = {
    pdfToPngs: jest.fn(async () => raster(new Uint8Array([1]))),
  };

  const worker = createVisionWorker({
    rasterizer,
    laneOpen: () => true,
  });

  const result = await worker.work(change({}), session);

  expect(result).toBe('retry');
  expect(session.enriched).toHaveLength(0);
  expect(see).not.toHaveBeenCalled(); // did NOT fall through to pass 2
});

// A format the vision model cannot open is the describe worker's business:
// recognition stores what it read and leaves the page for a description.
it('HEIC: the recognised text is stored and the page is left for a description', async () => {
  const see = jest.fn(async () => 'should not run');
  const session = fakeSession({ read: async () => 'thin', see });
  const rasterizer: Rasterizer = { pdfToPngs: jest.fn() };

  const worker = createVisionWorker({
    rasterizer,
    laneOpen: () => true,
  });

  const result = await worker.work(
    change({
      title: 'photo.heic',
      metadata: { mime: 'image/heic', sizeBytes: 50_000 },
      type: 'file',
    }),
    session,
  );

  expect(result).toBe('done');
  expect(see).not.toHaveBeenCalled();
  expect(session.enriched).toHaveLength(1);
  expect(session.enriched[0].metadata?.extraction?.engine).toBe('local-ocr');
  expect(session.enriched[0].metadata?.describe?.pages).toEqual([1]);
  expect(session.enriched[0].markdown).toContain('thin');
});

it('the lane closing during recognition defers, with no retry spent', async () => {
  const session = fakeSession({
    read: async () => {
      throw new LaneClosedError();
    },
  });
  const worker = createVisionWorker({
    rasterizer: { pdfToPngs: jest.fn(async () => raster(new Uint8Array([1]))) },
    laneOpen: () => true,
  });
  expect(await worker.work(change({}), session)).toBe('defer');
  expect(session.enriched).toEqual([]);
});

it('Lane closed → defer immediately', async () => {
  const session = fakeSession();
  const fetchBytes = jest.spyOn(session, 'fetchBytes');
  const rasterizer: Rasterizer = {
    pdfToPngs: jest.fn(),
  };

  const worker = createVisionWorker({
    rasterizer,
    laneOpen: () => false,
  });

  const result = await worker.work(change({}), session);

  expect(result).toBe('defer');
  expect(fetchBytes).not.toHaveBeenCalled();
});

it('fetchBytes null → skip', async () => {
  const session = fakeSession({ fetchBytes: async () => null });
  const rasterizer: Rasterizer = {
    pdfToPngs: jest.fn(),
  };

  const worker = createVisionWorker({
    rasterizer,
    laneOpen: () => true,
  });

  const result = await worker.work(change({}), session);

  expect(result).toBe('skip');
});

it('oversized PDF → skip', async () => {
  const session = fakeSession({
    fetchBytes: async () => new Uint8Array(MAX_PDF_BYTES + 1),
  });
  const rasterizer: Rasterizer = {
    pdfToPngs: jest.fn(),
  };

  const worker = createVisionWorker({
    rasterizer,
    laneOpen: () => true,
  });

  const result = await worker.work(change({}), session);

  expect(result).toBe('skip');
});

it('an image: recognised text is saved at once and the image is left for a description', async () => {
  const session = fakeSession({ read: async () => 'word '.repeat(250) });
  const rasterizer: Rasterizer = { pdfToPngs: jest.fn() };
  const worker = createVisionWorker({ rasterizer, laneOpen: () => true });

  expect(await worker.work(pngDoc(), session)).toBe('done');
  expect(rasterizer.pdfToPngs).not.toHaveBeenCalled();
  expect(session.enriched).toHaveLength(1);
  expect(session.enriched[0].markdown).toContain('word word');
  expect(session.enriched[0].metadata).toEqual({
    ocrProgress: undefined,
    extraction: { engine: 'local-ocr', at: ANY, v: 2, chars: 1000 },
    describe: { pages: [1], at: ANY },
  });
});

it('an image with nothing to read is still closed and left for a description', async () => {
  const session = fakeSession({ read: async () => '' });
  const worker = createVisionWorker({
    rasterizer: { pdfToPngs: jest.fn() },
    laneOpen: () => true,
  });
  expect(await worker.work(pngDoc(), session)).toBe('done');
  expect(session.enriched[0].markdown).toBe('');
  expect(session.enriched[0].metadata.extraction).toEqual({
    engine: 'local-ocr',
    at: ANY,
    v: 2,
    chars: 0,
  });
  expect(session.enriched[0].metadata.describe).toEqual({
    pages: [1],
    at: ANY,
  });
});

describe('a device with no text recognition', () => {
  it('an image is left for the model alone and nothing is closed', async () => {
    const session = fakeSession({ read: noRead });
    const worker = createVisionWorker({
      rasterizer: { pdfToPngs: jest.fn() },
      laneOpen: () => true,
    });
    expect(await worker.work(pngDoc(), session)).toBe('done');
    expect(session.enriched).toEqual([
      {
        documentId: 'd',
        metadata: { describe: { pages: [1], at: ANY, ungrounded: true } },
      },
    ]);
  });
  it('an image is not fetched when it is known up front that nothing can read it', async () => {
    const fetchBytes = jest.fn(async () => new Uint8Array(100));
    const session = fakeSession({
      read: noRead,
      fetchBytes,
      hasProvider: (kind) => kind !== 'read',
    });
    const worker = createVisionWorker({
      rasterizer: { pdfToPngs: jest.fn() },
      laneOpen: () => true,
    });
    expect(await worker.work(pngDoc(), session)).toBe('done');
    expect(fetchBytes).not.toHaveBeenCalled();
    expect(session.enriched[0].metadata.describe).toEqual({
      pages: [1],
      at: ANY,
      ungrounded: true,
    });
  });
  it('a parked PDF is taken back from the model as soon as recognition starts on it', async () => {
    const rasterizer: Rasterizer = {
      pdfToPngs: jest.fn(async (_b, { pages }) => ({
        pageCount: 25,
        pages: pages.map((n) => ({ page: n, png: new Uint8Array([n]) })),
      })),
    };
    const session = fakeSession({ read: async () => 'now readable' });
    const worker = createVisionWorker({ rasterizer, laneOpen: () => true });
    const parked = change({
      metadata: {
        ...baseDoc.metadata,
        describe: { pages: [1, 2], at: 'x', ungrounded: true },
      },
    });
    expect(await worker.work(parked, session)).toBe('done');
    expect(session.enriched[0].metadata.ocrProgress.pageCount).toBe(25);
    expect(session.enriched[0].metadata).toHaveProperty('describe', undefined);
  });
  it('later visits defer without fetching while there is still no recognition', async () => {
    const fetchBytes = jest.fn(async () => new Uint8Array(100));
    const session = fakeSession({
      read: noRead,
      fetchBytes,
      hasProvider: (kind) => kind !== 'read',
    });
    const worker = createVisionWorker({
      rasterizer: { pdfToPngs: jest.fn() },
      laneOpen: () => true,
    });
    const parked = pngDoc({
      describe: { pages: [1], at: 'x', ungrounded: true },
    });
    expect(await worker.work(parked, session)).toBe('defer');
    expect(fetchBytes).not.toHaveBeenCalled();
    expect(session.enriched).toEqual([]);
  });
  it('recognition that appears later reads the parked image normally', async () => {
    const session = fakeSession({ read: async () => 'now readable' });
    const worker = createVisionWorker({
      rasterizer: { pdfToPngs: jest.fn() },
      laneOpen: () => true,
    });
    const parked = pngDoc({
      describe: { pages: [1], at: 'x', ungrounded: true },
    });
    expect(await worker.work(parked, session)).toBe('done');
    expect(session.enriched[0].metadata.extraction.engine).toBe('local-ocr');
    expect(session.enriched[0].metadata.describe).toEqual({
      pages: [1],
      at: ANY,
    });
  });
  it('a PDF with no text: one page is rendered to count them, the first 20 are left for the model', async () => {
    const calls: number[][] = [];
    const rasterizer: Rasterizer = {
      pdfToPngs: jest.fn(async (_b, { pages }) => {
        calls.push(pages);
        return {
          pageCount: 25,
          pages: pages.map((n) => ({ page: n, png: new Uint8Array([n]) })),
        };
      }),
    };
    const session = fakeSession({
      read: noRead,
      hasProvider: (kind) => kind !== 'read',
    });
    const worker = createVisionWorker({ rasterizer, laneOpen: () => true });
    expect(await worker.work(change({}), session)).toBe('done');
    expect(calls).toEqual([[1]]);
    expect(session.enriched).toEqual([
      {
        documentId: 'd',
        metadata: {
          describe: {
            pages: Array.from({ length: 20 }, (_, i) => i + 1),
            at: ANY,
            ungrounded: true,
          },
        },
      },
    ]);
  });
});

it('matches(): candidate document change → true', () => {
  const worker = createVisionWorker({
    rasterizer: { pdfToPngs: jest.fn() },
    laneOpen: () => true,
  });

  const c = change({});
  expect(worker.matches(c)).toBe(true);
});

it('matches(): account change → false', () => {
  const worker = createVisionWorker({
    rasterizer: { pdfToPngs: jest.fn() },
    laneOpen: () => true,
  });

  const c = { seq: 1, kind: 'account', account: {} } as any;
  expect(worker.matches(c)).toBe(false);
});

it('worker has correct metadata', () => {
  const worker = createVisionWorker({
    rasterizer: { pdfToPngs: jest.fn() },
    laneOpen: () => true,
  });

  expect(worker.name).toBe('vision');
  expect(worker.version).toBe(2);
  expect(worker.tasks).toBeUndefined();
  expect(worker.schedule).toEqual({ every: '5m' });
});

describe('windowed OCR', () => {
  function pagedRasterizer(pageCount: number) {
    const calls: number[][] = [];
    const r: Rasterizer = {
      pdfToPngs: jest.fn(async (_b, { pages }) => {
        calls.push(pages);
        return {
          pageCount,
          pages: pages
            .filter((n) => n <= pageCount)
            .map((n) => ({ page: n, png: new Uint8Array([n]) })),
        };
      }),
    };
    return { r, calls };
  }
  const ocrByPage = async (img: Uint8Array) => `page text ${img[0]} `.repeat(5);
  const withProgress = (ocrProgress: unknown) =>
    change({ metadata: { ...baseDoc.metadata, ocrProgress } });

  it('OCRs the first 10 pages, records progress, re-renders markdown, returns done', async () => {
    const { r, calls } = pagedRasterizer(45);
    const s = fakeSession({ read: ocrByPage });
    const out = await createVisionWorker({
      rasterizer: r,
      laneOpen: () => true,
    }).work(change({}), s);
    expect(out).toBe('done');
    expect(calls[0]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const e = s.enriched[0];
    expect(Object.keys(e.metadata.ocrProgress.pages)).toHaveLength(10);
    expect(e.metadata.ocrProgress.pageCount).toBe(45);
    expect(e.metadata.extraction).toBeUndefined();
    expect(e.markdown).toContain('--- page 10 ---');
  });

  it('resumes from ocrProgress and finishes on the last window', async () => {
    const { r, calls } = pagedRasterizer(12);
    const s = fakeSession({ read: ocrByPage });
    const prior = {
      pageCount: 12,
      pages: Object.fromEntries(
        [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => [
          String(n),
          `page text ${n} `.repeat(5),
        ]),
      ),
    };
    const out = await createVisionWorker({
      rasterizer: r,
      laneOpen: () => true,
    }).work(withProgress(prior), s);
    expect(out).toBe('done');
    expect(calls[0]).toEqual([11, 12]);
    const e = s.enriched[0];
    expect(e.metadata.extraction).toMatchObject({ engine: 'local-ocr', v: 2 });
    expect(e.metadata).toHaveProperty('ocrProgress', undefined);
    expect(e.markdown.indexOf('page text 1 ')).toBeLessThan(
      e.markdown.indexOf('page text 12 '),
    );
  });

  it('caps at MAX_OCR_PAGES and records pagesSkipped', async () => {
    const { r } = pagedRasterizer(250);
    const done = Object.fromEntries(
      Array.from({ length: 190 }, (_, i) => [String(i + 1), 'x '.repeat(30)]),
    );
    const s = fakeSession({ read: ocrByPage });
    await createVisionWorker({ rasterizer: r, laneOpen: () => true }).work(
      withProgress({ pageCount: 250, pages: done }),
      s,
    );
    expect(s.enriched[0].metadata.extraction.pagesSkipped).toBe(50);
  });

  it('a PDF over the eager cap logs one memory-probe line per window', async () => {
    const { r } = pagedRasterizer(25);
    const logs: string[] = [];
    const s = fakeSession({
      read: ocrByPage,
      fetchBytes: async () => new Uint8Array(MAX_LOCAL_BINARY_BYTES + 1),
      log: (_l, m) => logs.push(m),
    });
    await createVisionWorker({ rasterizer: r, laneOpen: () => true }).work(
      change({}),
      s,
    );
    expect(
      logs.filter((m) => m.startsWith('mem: ocr window 1-10 ')),
    ).toHaveLength(1);
  });

  it('a page the rasterizer never returns is recorded empty, so the doc still completes', async () => {
    // kia-vision skips a page CGPDFDocument cannot load; without this the
    // missing page is re-requested by every window forever.
    const rasterizer: Rasterizer = {
      pdfToPngs: jest.fn(async (_b, { pages }) => ({
        pageCount: 3,
        pages: pages
          .filter((n) => n !== 2 && n <= 3)
          .map((n) => ({ page: n, png: new Uint8Array([n]) })),
      })),
    };
    const s = fakeSession({ read: ocrByPage });
    const out = await createVisionWorker({
      rasterizer,
      laneOpen: () => true,
    }).work(change({}), s);
    expect(out).toBe('done');
    expect(s.enriched).toHaveLength(1);
    expect(s.enriched[0].metadata.extraction).toMatchObject({
      v: 2,
      pagesFailed: 1,
    });
    expect(s.enriched[0].metadata.describe.pages).toEqual([1, 3]);
    expect(s.enriched[0].metadata).toHaveProperty('ocrProgress', undefined);
  });

  it('a deferred window drops the bytes cache (no 100 MiB held while parked)', async () => {
    const { r } = pagedRasterizer(25);
    const fetchBytes = jest.fn(async () => new Uint8Array(100));
    const worker = createVisionWorker({ rasterizer: r, laneOpen: () => true });
    const failing = fakeSession({
      read: async () => {
        throw new Error('helper crashed');
      },
      fetchBytes,
    });
    expect(await worker.work(change({}), failing)).toBe('retry');
    await worker.work(change({}), fakeSession({ read: ocrByPage, fetchBytes }));
    expect(fetchBytes).toHaveBeenCalledTimes(2);
  });

  it('fetches bytes once across consecutive windows of the same doc', async () => {
    const { r } = pagedRasterizer(25);
    const fetchBytes = jest.fn(async () => new Uint8Array(100));
    const worker = createVisionWorker({ rasterizer: r, laneOpen: () => true });
    const s1 = fakeSession({ read: ocrByPage, fetchBytes });
    await worker.work(change({}), s1);
    const s2 = fakeSession({ read: ocrByPage, fetchBytes });
    await worker.work(withProgress(s1.enriched[0].metadata.ocrProgress), s2);
    expect(fetchBytes).toHaveBeenCalledTimes(1);
  });

  it('visual pages are left for a description: the first 20, the rest counted', async () => {
    // 25 pages: 1-22 hold a few words (drawings), 23-25 are running text.
    const { r } = pagedRasterizer(25);
    const worker = createVisionWorker({ rasterizer: r, laneOpen: () => true });
    const read = async (img: Uint8Array) =>
      img[0] <= 22 ? `drawing ${img[0]}` : PROSE_PAGE;
    let doc = change({});
    let last: any;
    for (let i = 0; i < 3; i += 1) {
      const s = fakeSession({ read });
      // eslint-disable-next-line no-await-in-loop
      expect(await worker.work(doc, s)).toBe('done');
      [last] = s.enriched;
      doc = withProgress(last.metadata.ocrProgress);
    }
    expect(last.metadata.describe).toEqual({
      pages: Array.from({ length: 20 }, (_, i) => i + 1),
      at: ANY,
    });
    expect(last.metadata.extraction).toMatchObject({
      engine: 'local-ocr',
      v: 2,
      describeSkipped: 2,
    });
    expect(last.markdown).toContain('--- page 25 ---');
  });

  it('a file of running text leaves nothing to describe', async () => {
    const { r } = pagedRasterizer(2);
    const s = fakeSession({ read: async () => PROSE_PAGE });
    await createVisionWorker({ rasterizer: r, laneOpen: () => true }).work(
      change({}),
      s,
    );
    expect(s.enriched[0].metadata.extraction).toEqual({
      engine: 'local-ocr',
      at: ANY,
      v: 2,
      chars: 1600,
    });
    expect('describe' in s.enriched[0].metadata).toBe(false);
  });

  it('completion keeps the text of every page read, and pagesSkipped', async () => {
    const { r } = pagedRasterizer(230);
    const done = Object.fromEntries(
      Array.from({ length: 199 }, (_, i) => [
        String(i + 1),
        i === 149 ? 'p150' : '',
      ]),
    );
    const s = fakeSession({ read: async () => '' });
    await createVisionWorker({ rasterizer: r, laneOpen: () => true }).work(
      withProgress({ pageCount: 230, pages: done }),
      s,
    );
    const e = s.enriched[0];
    expect(e.metadata.extraction).toMatchObject({
      engine: 'local-ocr',
      pagesSkipped: 30,
      chars: 4,
      describeSkipped: 180,
    });
    expect(e.markdown).toContain('p150');
    expect(e.metadata).toHaveProperty('ocrProgress', undefined);
  });

  it('recognition lost between windows: a resumed file defers instead of closing with unread pages', async () => {
    const { r } = pagedRasterizer(25);
    const prior = {
      pageCount: 25,
      pages: Object.fromEntries(
        Array.from({ length: 10 }, (_, i) => [String(i + 1), PROSE_PAGE]),
      ),
    };
    const s = fakeSession({ read: noRead });
    expect(
      await createVisionWorker({ rasterizer: r, laneOpen: () => true }).work(
        withProgress(prior),
        s,
      ),
    ).toBe('defer');
    expect(s.enriched).toEqual([]);
  });
});

describe('needs-ocr: only the listed pages', () => {
  function pagedRasterizer(pageCount: number) {
    const calls: number[][] = [];
    const r: Rasterizer = {
      pdfToPngs: jest.fn(async (_b, { pages }) => {
        calls.push(pages);
        return {
          pageCount,
          pages: pages
            .filter((n) => n <= pageCount)
            .map((n) => ({ page: n, png: new Uint8Array([n]) })),
        };
      }),
    };
    return { r, calls };
  }
  const needsOcr = (pages: number[], extra: Record<string, unknown> = {}) =>
    change({
      markdown: 'layer text',
      metadata: {
        ...baseDoc.metadata,
        mime: 'application/pdf',
        conversion: { status: 'needs-ocr', pages, quality: 2 },
        ...extra,
      },
    });

  it('OCRs only the listed pages and merges them with the text layer in page order, no VLM', async () => {
    const { r, calls } = pagedRasterizer(4);
    const fetchBytes = async () =>
      multiPagePdf([
        { text: ['one one one one one one'] },
        { scan: true },
        { scan: true },
        { text: ['four four four four four'] },
      ]);
    const s = fakeSession({
      read: async (png: Uint8Array) => `ocr page ${png[0]} text`,
      fetchBytes,
    });
    expect(
      await createVisionWorker({ rasterizer: r, laneOpen: () => true }).work(
        needsOcr([2, 3]),
        s,
      ),
    ).toBe('done');
    expect(calls).toEqual([[2, 3]]);
    const md = s.enriched[0].markdown as string;
    expect(md.indexOf('one one')).toBeLessThan(md.indexOf('ocr page 2'));
    expect(md.indexOf('ocr page 3')).toBeLessThan(md.indexOf('four four'));
    expect(s.enriched[0].metadata.extraction).toMatchObject({
      engine: 'local-ocr',
      v: 2,
    });
    // Both recognised pages hold a few words: they are left for a description.
    expect(s.enriched[0].metadata.describe).toEqual({ pages: [2, 3], at: ANY });
  });
  it('a good text layer stays and gains the recognised words it lacks', async () => {
    const { r } = pagedRasterizer(1);
    const layer = [...PROSE_LINES, ...PROSE_LINES, ...PROSE_LINES];
    const s = fakeSession({
      read: async () => `${PROSE_LINES.join(' ')} Grundwasser`,
      fetchBytes: async () => multiPagePdf([{ picture: 1, text: layer }]),
    });
    await createVisionWorker({ rasterizer: r, laneOpen: () => true }).work(
      needsOcr([1]),
      s,
    );
    const md = s.enriched[0].markdown as string;
    expect(md.match(/tenant shall pay/g)).toHaveLength(3);
    expect(md.endsWith('\n\nAlso recognised on the page: Grundwasser')).toBe(
      true,
    );
  });
  it('a stamp over a scanned page is replaced by the recognised text', async () => {
    const { r } = pagedRasterizer(1);
    const s = fakeSession({
      read: async () => PROSE_PAGE,
      fetchBytes: async () => multiPagePdf([{ picture: 1, text: PROSE_LINES }]),
    });
    await createVisionWorker({ rasterizer: r, laneOpen: () => true }).work(
      needsOcr([1]),
      s,
    );
    expect(s.enriched[0].markdown).toBe(PROSE_PAGE);
    expect('describe' in s.enriched[0].metadata).toBe(false);
  });
  it("empty OCR for a page keeps that page's text-layer text", async () => {
    const { r } = pagedRasterizer(2);
    const fetchBytes = async () =>
      multiPagePdf([{ text: PROSE_LINES }, { text: shifted(PROSE_LINES) }]);
    const s = fakeSession({ read: async () => '', fetchBytes });
    await createVisionWorker({ rasterizer: r, laneOpen: () => true }).work(
      needsOcr([2]),
      s,
    );
    expect(s.enriched[0].markdown).toContain(
      shifted(PROSE_LINES)[0].slice(0, 20),
    );
  });
  it('no read provider → defer, text untouched', async () => {
    const { r } = pagedRasterizer(2);
    const s = fakeSession({
      read: async () => {
        throw new NoProviderError('read');
      },
      fetchBytes: async () =>
        multiPagePdf([{ text: PROSE_LINES }, { scan: true }]),
    });
    expect(
      await createVisionWorker({ rasterizer: r, laneOpen: () => true }).work(
        needsOcr([2]),
        s,
      ),
    ).toBe('defer');
    expect(s.enriched).toEqual([]);
  });
  it('60 pages, bad pages 3/17/41/58: resumes from ocrProgress after a restart and renders every page in order', async () => {
    const pages = Array.from({ length: 60 }, (_, i) =>
      [3, 17, 41, 58].includes(i + 1)
        ? { scan: true }
        : { text: [`body of page ${i + 1} here`] },
    ) as never;
    const bytes = multiPagePdf(pages);
    const { r, calls } = pagedRasterizer(60);
    const prior = { pageCount: 60, pages: { 3: 'ocr3', 17: 'ocr17' } };
    // fresh worker = "process restarted": empty cache
    const s = fakeSession({
      read: async (png: Uint8Array) => `ocr${png[0]}`,
      fetchBytes: async () => bytes,
    });
    await createVisionWorker({ rasterizer: r, laneOpen: () => true }).work(
      needsOcr([3, 17, 41, 58], { ocrProgress: prior }),
      s,
    );
    expect(calls).toEqual([[41, 58]]);
    const md = s.enriched[0].markdown as string;
    expect(md.indexOf('body of page 2 ')).toBeLessThan(md.indexOf('ocr3'));
    expect(md.indexOf('ocr58')).toBeLessThan(md.indexOf('body of page 59 '));
  });
  it('MAX_OCR_PAGES caps the number of listed pages and records pagesSkipped', async () => {
    const listed = Array.from({ length: 250 }, (_, i) => i + 1);
    const done = Object.fromEntries(
      listed.slice(0, 200).map((n) => [String(n), `o${n}`]),
    );
    const { r, calls } = pagedRasterizer(250);
    const s = fakeSession({
      read: async () => 'x',
      fetchBytes: async () =>
        multiPagePdf(
          Array.from({ length: 250 }, () => ({ scan: true })) as never,
        ),
    });
    await createVisionWorker({ rasterizer: r, laneOpen: () => true }).work(
      needsOcr(listed, { ocrProgress: { pageCount: 250, pages: done } }),
      s,
    );
    expect(calls).toEqual([]); // nothing left within the cap
    expect(s.enriched[0].metadata.extraction.pagesSkipped).toBe(50);
  });

  it('no recognition on this device: a listed PDF defers without being fetched', async () => {
    const { r } = pagedRasterizer(2);
    const fetchBytes = jest.fn(async () =>
      multiPagePdf([{ text: PROSE_LINES }, { scan: true }]),
    );
    const s = fakeSession({
      read: noRead,
      fetchBytes,
      hasProvider: (kind) => kind !== 'read',
    });
    const w = createVisionWorker({ rasterizer: r, laneOpen: () => true });
    expect(await w.work(needsOcr([2]), s)).toBe('defer');
    expect(fetchBytes).not.toHaveBeenCalled();
    expect(s.enriched).toEqual([]);
  });
  it('a listed page the rasterizer skips does not loop: the doc completes with its text-layer text', async () => {
    const skipping = {
      pdfToPngs: jest.fn(async (_b: Uint8Array, o: { pages: number[] }) => ({
        pageCount: 3,
        pages: o.pages
          .filter((n) => n !== 2)
          .map((n) => ({ page: n, png: new Uint8Array([n]) })),
      })),
    };
    const s = fakeSession({
      read: async () => 'ocr',
      fetchBytes: async () =>
        multiPagePdf([
          { text: PROSE_LINES },
          { text: shifted(PROSE_LINES) },
          { scan: true },
        ]),
    });
    expect(
      await createVisionWorker({
        rasterizer: skipping as never,
        laneOpen: () => true,
      }).work(needsOcr([2, 3]), s),
    ).toBe('done');
    expect(s.enriched[0].metadata.extraction).toMatchObject({
      engine: 'local-ocr',
      pagesFailed: 1,
    });
    // The page that could not be rendered is not asked of the model either.
    expect(s.enriched[0].metadata.describe.pages).toEqual([3]);
    expect(s.enriched[0].markdown).toContain(
      shifted(PROSE_LINES)[0].slice(0, 20),
    );
  });

  it('keeps text-layer text beyond 1M chars when rendering needs-ocr pages', async () => {
    const big = Array.from(
      { length: 1700 },
      () => 'Vertragstext der Parteien Absatz eins zwei drei vier fuenf sechs',
    ); // ~110 KB per page
    const pages = Array.from({ length: 12 }, (_, i) =>
      i === 11 ? { scan: true as const } : { text: [...big, `ENDE${i + 1}`] },
    );
    const { r } = pagedRasterizer(12);
    const s = fakeSession({
      read: async () => 'ocr12',
      fetchBytes: async () => multiPagePdf(pages) as never,
    });
    await createVisionWorker({ rasterizer: r, laneOpen: () => true }).work(
      needsOcr([12]),
      s,
    );
    const md = s.enriched.at(-1)!.markdown as string;
    expect(md.length).toBeGreaterThan(1_000_000);
    expect(md).toContain('ENDE11');
    expect(md).toContain('ocr12');
  });
});

describe('a read provider still starting (selftest pending) is waited for', () => {
  const pdf = (pageCount = 2): Rasterizer => ({
    pdfToPngs: jest.fn(async (_b, { pages }) => ({
      pageCount,
      pages: pages
        .filter((n) => n <= pageCount)
        .map((n) => ({ page: n, png: new Uint8Array([n]) })),
    })),
  });
  const starting = (over: Partial<WorkerSession> = {}) =>
    fakeSession({
      read: async () => {
        throw new NoProviderError('read');
      },
      mayBecomeReady: (kind) => kind === 'read',
      ...over,
    });

  it('a scanned PDF defers instead of completing VLM-only', async () => {
    const see = jest.fn(async () => 'desc');
    const s = starting({ see });
    expect(
      await createVisionWorker({
        rasterizer: pdf(),
        laneOpen: () => true,
      }).work(change({}), s),
    ).toBe('defer');
    expect(see).not.toHaveBeenCalled();
    expect(s.enriched).toEqual([]);
  });
  it('an image defers instead of completing VLM-only', async () => {
    const see = jest.fn(async () => 'desc');
    const s = starting({ see });
    const png = change({
      title: 'a.png',
      type: 'file',
      metadata: { mime: 'image/png', filename: 'a.png', sizeBytes: 50_000 },
    });
    expect(
      await createVisionWorker({
        rasterizer: pdf(),
        laneOpen: () => true,
      }).work(png, s),
    ).toBe('defer');
    expect(see).not.toHaveBeenCalled();
  });
  it('a needs-ocr PDF defers WITHOUT parking every needs-ocr doc for the retry window', async () => {
    const listed = (id: string) =>
      change({
        id,
        markdown: PROSE_LINES.join('\n'),
        metadata: {
          ...baseDoc.metadata,
          conversion: { status: 'needs-ocr', pages: [1], quality: 2 },
        },
      });
    const bytes = multiPagePdf([{ text: shifted(PROSE_LINES) }]);
    const w = createVisionWorker({ rasterizer: pdf(1), laneOpen: () => true });
    expect(
      await w.work(listed('d1'), starting({ fetchBytes: async () => bytes })),
    ).toBe('defer');
    // OCR is up now: the next needs-ocr doc is OCR'd at once, not parked.
    const read = jest.fn(async () => 'ocr text of page one '.repeat(5));
    const s2 = fakeSession({ read, fetchBytes: async () => bytes });
    expect(await w.work(listed('d2'), s2)).toBe('done');
    expect(read).toHaveBeenCalled();
  });
});

it('a raster helper timeout defers; other raster errors skip (unreadable PDF)', async () => {
  const mk = (err: Error) =>
    createVisionWorker({
      rasterizer: { pdfToPngs: jest.fn(async () => Promise.reject(err)) },
      laneOpen: () => true,
    });
  expect(
    await mk(
      new HelperTimeoutError('kia-vision rasterize timed out after 120000ms'),
    ).work(change({}), fakeSession()),
  ).toBe('defer');
  expect(await mk(new Error('corrupt')).work(change({}), fakeSession())).toBe(
    'skip',
  );
});

it('pre-flight: waits for the foreground before the lane check and any fetch', async () => {
  let release!: () => void;
  const fetchBytes = jest.fn(async () => new Uint8Array(100_000));
  const worker = createVisionWorker({
    rasterizer: { pdfToPngs: jest.fn(async () => raster(new Uint8Array([1]))) },
    laneOpen: () => true,
    foregroundIdle: () =>
      new Promise<void>((r) => {
        release = r;
      }),
  });
  const p = worker.work(change({}), fakeSession({ fetchBytes }));
  await new Promise((r) => setTimeout(r, 20));
  expect(fetchBytes).not.toHaveBeenCalled();
  release();
  await expect(p).resolves.toBe('done');
});

describe('converter failures (#136 §1)', () => {
  const needsOcrDoc = () =>
    change({
      markdown: 'layer text that must survive',
      metadata: {
        ...baseDoc.metadata,
        conversion: { status: 'needs-ocr', pages: [2], quality: 2 },
        ocrProgress: { pageCount: 3, pages: { '1': 'partial' } },
      },
    });
  const failing = (err: Error): Rasterizer => ({
    pdfToPngs: jest.fn(async () => {
      throw err;
    }),
  });

  it.each([[new ConverterCrashedError('x')], [new ConverterTimeoutError('x')]])(
    'raster %p: first attempt defers, the second writes a metadata-only marker',
    async (err) => {
      let n = 0;
      const worker = createVisionWorker({
        rasterizer: failing(err),
        laneOpen: () => true,
      });
      const s1 = fakeSession({
        bump: async () => {
          n += 1;
          return n;
        },
      });
      expect(await worker.work(needsOcrDoc(), s1)).toBe('defer');
      expect(s1.enriched).toHaveLength(0);
      const s2 = fakeSession({
        bump: async () => {
          n += 1;
          return n;
        },
      });
      expect(await worker.work(needsOcrDoc(), s2)).toBe('done');
      expect(s2.enriched).toHaveLength(1);
      const e = s2.enriched[0];
      expect('markdown' in e).toBe(false);
      expect(e.metadata.extraction).toEqual({
        raster: 'failed',
        at: ANY,
        v: 2,
        chars: 24,
      });
      expect(
        'ocrProgress' in e.metadata && e.metadata.ocrProgress === undefined,
      ).toBe(true);
    },
  );
  it('a text-layer parse crash takes the same path', async () => {
    const rasterizer: Rasterizer = {
      pdfToPngs: async (_b, { pages }) => ({
        pageCount: 3,
        pages: pages.map((p) => ({ page: p, png: new Uint8Array([p]) })),
      }),
    };
    const worker = createVisionWorker({
      rasterizer,
      laneOpen: () => true,
      parsePdfPages: async () => {
        throw new ConverterCrashedError('x');
      },
    });
    const s = fakeSession({ bump: async () => 2 });
    expect(await worker.work(needsOcrDoc(), s)).toBe('done');
    expect(s.enriched[0].metadata.extraction.raster).toBe('failed');
    expect('markdown' in s.enriched[0]).toBe(false);
  });
  it('converter unavailable defers without counting', async () => {
    const bump = jest.fn(async () => 5);
    const worker = createVisionWorker({
      rasterizer: failing(new ConverterUnavailableError('x')),
      laneOpen: () => true,
    });
    const s = fakeSession({ bump });
    expect(await worker.work(needsOcrDoc(), s)).toBe('defer');
    expect(bump).not.toHaveBeenCalled();
    expect(s.enriched).toHaveLength(0);
  });
  it('with a read provider the OCR window renders full size (no maxEdge)', async () => {
    const calls: Array<number | undefined> = [];
    const rasterizer: Rasterizer = {
      pdfToPngs: async (_b, { pages, maxEdge }) => {
        calls.push(maxEdge);
        return {
          pageCount: 1,
          pages: pages.map((p) => ({ page: p, png: new Uint8Array([p]) })),
        };
      },
    };
    const s = fakeSession({ hasProvider: () => true });
    await createVisionWorker({ rasterizer, laneOpen: () => true }).work(
      change({}),
      s,
    );
    expect(calls[0]).toBeUndefined();
  });
});
