/** @jest-environment node */
import type { Change, Document, WorkerSession } from '@shared/contracts';
import { LaneClosedError, NoProviderError } from '@main/core/inference';
import {
  ConverterCrashedError,
  ConverterUnavailableError,
} from '@main/core/converter/converter';

import { GROUNDED_PROMPT, INDEXING_PROMPT } from '../../vision/merge';
import type { Rasterizer } from '../../vision/rasterize';
import { isDescribeCandidate } from '../classify';
import { createDescribeWorker } from '../describe-worker';

const LABEL = '**Description (by a vision model, figures may be wrong):**';
const AT = '2026-12-01T10:00:00.000Z';
const LOCAL = { providerId: 'local', modelId: 'vlm' };

const baseDoc = {
  id: 'd',
  accountId: 'a',
  externalId: 'x',
  type: 'file',
  title: 'photo.png',
  markdown: '**Text content (OCR):**\n\nreceipt total 12,40',
  metadata: {
    mime: 'image/png',
    filename: 'photo.png',
    sizeBytes: 50_000,
    extraction: { engine: 'local-ocr', at: AT, v: 2, chars: 17 },
    describe: { pages: [1], at: AT },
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
} as unknown as Document;

const doc = (
  over: Partial<Document> = {},
  meta: Record<string, unknown> = baseDoc.metadata,
) =>
  ({
    ...baseDoc,
    ...over,
    metadata: meta,
  }) as Document;
const change = (d: Document) =>
  ({ seq: 1, kind: 'document', document: d }) as Change;

type Seen = { image: Uint8Array; prompt: string; opts: unknown };
function fakeSession(over: Partial<WorkerSession> = {}) {
  const enriched: any[] = [];
  const seen: Seen[] = [];
  const s = {
    enriched,
    seen,
    signal: new AbortController().signal,
    inference: async () => 'x',
    see: async () => 'x',
    seeWithMeta: async (image: Uint8Array, prompt: string, opts: unknown) => {
      seen.push({ image, prompt, opts });
      return { text: `what page ${seen.length} shows`, ...LOCAL };
    },
    read: async () => {
      throw new Error('the describe worker never recognises text');
    },
    hear: async () => 'x',
    fetchBytes: async () => new Uint8Array(1000),
    bump: async () => 2,
    mayBecomeReady: () => false,
    hasProvider: () => true,
    emit: () => {},
    enrich: (e: unknown) => enriched.push(e),
    log: () => {},
    ...over,
  };
  return s as unknown as WorkerSession & { enriched: any[]; seen: Seen[] };
}

/** Renders every page asked for, of a file with `pageCount` pages. */
function pages(pageCount: number, missing: number[] = []) {
  const calls: Array<{ pages: number[]; maxEdge?: number }> = [];
  const rasterizer: Rasterizer = {
    pdfToPngs: jest.fn(async (_b, o) => {
      calls.push({ pages: o.pages, maxEdge: o.maxEdge });
      return {
        pageCount,
        pages: o.pages
          .filter((n) => n <= pageCount && !missing.includes(n))
          .map((n) => ({ page: n, png: new Uint8Array([n]) })),
      };
    }),
  };
  return { rasterizer, calls };
}
const noRaster: Rasterizer = {
  pdfToPngs: jest.fn(async () => {
    throw new Error('an image is never rendered');
  }),
};
const worker = (
  deps: Partial<Parameters<typeof createDescribeWorker>[0]> = {},
) =>
  createDescribeWorker({
    rasterizer: noRaster,
    laneOpen: () => true,
    now: () => new Date('2026-12-04T09:00:00Z'),
    ...deps,
  });

const scan = (
  describe: Record<string, unknown>,
  markdown: string,
  extraction: Record<string, unknown> | null = {
    engine: 'local-ocr',
    at: AT,
    v: 2,
    chars: 10,
  },
) =>
  doc(
    { title: 'scan.pdf', type: 'attachment', markdown },
    {
      mime: 'application/pdf',
      filename: 'scan.pdf',
      sizeBytes: 50_000,
      conversion: { status: 'text-poor' },
      ...(extraction ? { extraction } : {}),
      describe,
    },
  );
const TWO_PAGES =
  '--- page 1 ---\n\n**Text content (OCR):**\n\nfirst page words\n\n--- page 3 ---\n\n**Text content (OCR):**\n\nthird page words';

describe('what the describe worker takes', () => {
  it('a file with pages left for a description', () => {
    expect(isDescribeCandidate(doc())).toBe(true);
  });
  it('not one whose list is empty, archived, or with no marker', () => {
    expect(
      isDescribeCandidate(
        doc({}, { ...baseDoc.metadata, describe: { pages: [], at: AT } }),
      ),
    ).toBe(false);
    expect(isDescribeCandidate(doc({ archivedAt: '2026-01-01' }))).toBe(false);
    expect(
      isDescribeCandidate(
        doc(
          {},
          { mime: 'image/png', extraction: { engine: 'local-ocr', v: 2 } },
        ),
      ),
    ).toBe(false);
  });
  it('not a file recognition is still working on', () => {
    expect(
      isDescribeCandidate(
        doc(
          {},
          {
            ...baseDoc.metadata,
            describe: { pages: [1, 2], at: AT, ungrounded: true },
            ocrProgress: { pageCount: 25, pages: {} },
          },
        ),
      ),
    ).toBe(false);
  });
  it('an image finished before descriptions were always made', () => {
    const old = (extraction: unknown, mime = 'image/jpeg') =>
      doc({}, { mime, sizeBytes: 50_000, extraction });
    expect(isDescribeCandidate(old({ engine: 'local-ocr', at: AT }))).toBe(
      true,
    );
    expect(isDescribeCandidate(old({ engine: 'local-ocr+vlm', at: AT }))).toBe(
      false,
    );
    expect(
      isDescribeCandidate(
        old({ engine: 'local-ocr', at: AT, vlm: 'unavailable' }),
      ),
    ).toBe(false);
    expect(
      isDescribeCandidate(
        old({ engine: 'local-ocr', at: AT }, 'application/pdf'),
      ),
    ).toBe(false);
  });
  it('the worker is the describe worker, version 1, with the model task', () => {
    const w = worker();
    expect([w.name, w.version, w.lendable, w.tasks, w.schedule]).toEqual([
      'describe',
      1,
      true,
      ['vision.describe'],
      { every: '5m' },
    ]);
  });
});

describe('an image', () => {
  it('is described with its recognised text in the prompt, and closed', async () => {
    const s = fakeSession();
    expect(await worker().work(change(doc()), s)).toBe('done');
    expect(s.seen).toHaveLength(1);
    expect(s.seen[0].prompt).toBe(`${GROUNDED_PROMPT}receipt total 12,40`);
    expect(s.seen[0].opts).toEqual({
      mime: 'image/png',
      task: 'vision.describe',
    });
    expect(s.enriched).toEqual([
      {
        documentId: 'd',
        markdown: `${LABEL} what page 1 shows\n\n**Text content (OCR):**\n\nreceipt total 12,40`,
        metadata: {
          describe: undefined,
          extraction: {
            engine: 'local-ocr+vlm',
            at: AT,
            v: 2,
            chars: 17 + 'whatpage1shows'.length,
            providers: [{ ...LOCAL, pages: 1 }],
          },
        },
      },
    ]);
  });
  it('with nothing recognised on it is asked without grounding', async () => {
    const s = fakeSession();
    await worker().work(change(doc({ markdown: '' })), s);
    expect(s.seen[0].prompt).toBe(INDEXING_PROMPT);
    expect(s.enriched[0].markdown).toBe(`${LABEL} what page 1 shows`);
    expect(s.enriched[0].metadata.extraction.chars).toBe(14);
  });
  it('is shown to the model at the size the model uses', async () => {
    const small = new Uint8Array([7]);
    const s = fakeSession({
      fetchBytes: async () => new Uint8Array(9_000_000),
    });
    await worker({
      downscale: async () => ({ bytes: small, mime: 'image/jpeg' }),
    }).work(change(doc()), s);
    expect(s.seen[0].image).toBe(small);
    expect(s.seen[0].opts).toEqual({
      mime: 'image/jpeg',
      task: 'vision.describe',
    });
  });
  it('no vision model ready: deferred, nothing fetched, nothing closed', async () => {
    const fetchBytes = jest.fn(async () => new Uint8Array(10));
    const s = fakeSession({ fetchBytes, hasProvider: (k) => k !== 'see' });
    expect(await worker().work(change(doc()), s)).toBe('defer');
    expect(fetchBytes).not.toHaveBeenCalled();
    expect(s.enriched).toEqual([]);
  });
  it('the closed lane defers before anything is fetched', async () => {
    const fetchBytes = jest.fn(async () => new Uint8Array(10));
    const s = fakeSession({ fetchBytes });
    expect(await worker({ laneOpen: () => false }).work(change(doc()), s)).toBe(
      'defer',
    );
    expect(fetchBytes).not.toHaveBeenCalled();
  });
  it('the lane closing under the call defers and counts nothing', async () => {
    const bump = jest.fn(async () => 2);
    const s = fakeSession({
      bump,
      seeWithMeta: async () => {
        throw new LaneClosedError();
      },
    });
    expect(await worker().work(change(doc()), s)).toBe('defer');
    expect(bump).not.toHaveBeenCalled();
    expect(s.enriched).toEqual([]);
  });
  it('a model still starting is waited for and counts nothing', async () => {
    const bump = jest.fn(async () => 2);
    const s = fakeSession({
      bump,
      mayBecomeReady: () => true,
      seeWithMeta: async () => {
        throw new NoProviderError('see');
      },
    });
    expect(await worker().work(change(doc()), s)).toBe('defer');
    expect(bump).not.toHaveBeenCalled();
  });
  it('a failing model is tried three times, then the image is closed with its text intact', async () => {
    let n = 0;
    const failing = () =>
      fakeSession({
        bump: async () => {
          n += 1;
          return n;
        },
        seeWithMeta: async () => {
          throw new Error('spawn llama-server ENOENT');
        },
      });
    const w = worker();
    expect(await w.work(change(doc()), failing())).toBe('defer');
    expect(await w.work(change(doc()), failing())).toBe('defer');
    const s3 = failing();
    expect(await w.work(change(doc()), s3)).toBe('done');
    expect(s3.enriched).toEqual([
      {
        documentId: 'd',
        metadata: {
          describe: undefined,
          extraction: {
            engine: 'local-ocr',
            at: AT,
            v: 2,
            chars: 17,
            vlm: 'unavailable',
          },
        },
      },
    ]);
  });
  it('no bytes: closed without a description', async () => {
    const s = fakeSession({ fetchBytes: async () => null });
    expect(await worker().work(change(doc()), s)).toBe('done');
    expect(s.enriched[0].metadata).toEqual({
      describe: undefined,
      extraction: {
        engine: 'local-ocr',
        at: AT,
        v: 2,
        chars: 17,
        vlm: 'no-bytes',
      },
    });
  });
});

describe('an image the model cannot open (HEIC, WebP, TIFF)', () => {
  const heic = () =>
    doc(
      { title: 'IMG_1.heic' },
      { ...baseDoc.metadata, mime: 'image/heic', filename: 'IMG_1.heic' },
    );
  it('is converted first where a converter exists', async () => {
    const jpeg = new Uint8Array([9, 9]);
    const convertImage = jest.fn(async () => ({
      bytes: jpeg,
      mime: 'image/jpeg',
    }));
    const s = fakeSession();
    expect(await worker({ convertImage }).work(change(heic()), s)).toBe('done');
    expect(convertImage).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      'image/heic',
    );
    expect(s.seen[0].image).toBe(jpeg);
    expect(s.enriched[0].metadata.extraction.engine).toBe('local-ocr+vlm');
  });
  it('is closed as undecodable where none exists, keeping its text', async () => {
    const s = fakeSession();
    expect(await worker().work(change(heic()), s)).toBe('done');
    expect(s.seen).toEqual([]);
    expect(s.enriched).toEqual([
      {
        documentId: 'd',
        metadata: {
          describe: undefined,
          extraction: {
            engine: 'local-ocr',
            at: AT,
            v: 2,
            chars: 17,
            vlm: 'undecodable',
          },
        },
      },
    ]);
  });
  it('is closed as undecodable when the converter cannot open it either', async () => {
    const s = fakeSession();
    await worker({ convertImage: async () => null }).work(change(heic()), s);
    expect(s.enriched[0].metadata.extraction.vlm).toBe('undecodable');
  });
});

describe('an image finished before descriptions were always made', () => {
  const old = () =>
    doc(
      {},
      {
        mime: 'image/png',
        filename: 'photo.png',
        sizeBytes: 50_000,
        extraction: { engine: 'local-ocr', at: AT },
      },
    );
  it('waits for the re-drive the first time it is seen, so new files go first', async () => {
    const bump = jest.fn(async () => 1);
    const fetchBytes = jest.fn(async () => new Uint8Array(10));
    const s = fakeSession({ bump, fetchBytes });
    expect(await worker().work(change(old()), s)).toBe('defer');
    expect(bump).toHaveBeenCalledWith('requeue');
    expect(fetchBytes).not.toHaveBeenCalled();
  });
  it('is then described, and is no longer taken', async () => {
    const s = fakeSession();
    expect(await worker().work(change(old()), s)).toBe('done');
    expect(s.enriched[0].metadata).toEqual({
      extraction: {
        engine: 'local-ocr+vlm',
        at: AT,
        chars: 17 + 14,
        providers: [{ ...LOCAL, pages: 1 }],
      },
    });
    expect(
      isDescribeCandidate(
        doc({}, { ...old().metadata, ...s.enriched[0].metadata }),
      ),
    ).toBe(false);
  });
  it('with no bytes is closed, and is no longer taken', async () => {
    const s = fakeSession({ fetchBytes: async () => null });
    await worker().work(change(old()), s);
    expect(s.enriched[0].metadata.extraction).toEqual({
      engine: 'local-ocr',
      at: AT,
      chars: 17,
      vlm: 'no-bytes',
    });
    expect(
      isDescribeCandidate(
        doc({}, { ...old().metadata, ...s.enriched[0].metadata }),
      ),
    ).toBe(false);
  });
  it('whose description does not fit beside its text is closed, and is no longer taken', async () => {
    const full = `**Text content (OCR):**\n\n${'a'.repeat(2 * 1024 * 1024 - 30)}`;
    const big = doc({ markdown: full }, old().metadata);
    const s = fakeSession();
    expect(await worker().work(change(big), s)).toBe('done');
    expect(s.enriched[0].markdown).toBeUndefined();
    expect(s.enriched[0].metadata.extraction.vlm).toBe('unavailable');
    expect(
      isDescribeCandidate(
        doc({ markdown: full }, { ...big.metadata, ...s.enriched[0].metadata }),
      ),
    ).toBe(false);
  });
});

describe('a scanned PDF', () => {
  it('each description goes first in its page section; a page with no text gets a section', async () => {
    const { rasterizer, calls } = pages(3);
    const s = fakeSession();
    const d = scan({ pages: [2, 3], at: AT }, TWO_PAGES);
    expect(await worker({ rasterizer }).work(change(d), s)).toBe('done');
    expect(calls).toEqual([{ pages: [2, 3], maxEdge: 896 }]);
    expect(s.seen.map((x) => x.prompt)).toEqual([
      INDEXING_PROMPT,
      `${GROUNDED_PROMPT}third page words`,
    ]);
    expect(s.enriched[0].markdown).toBe(
      [
        '--- page 1 ---\n\n**Text content (OCR):**\n\nfirst page words',
        `--- page 2 ---\n\n${LABEL} what page 1 shows`,
        `--- page 3 ---\n\n${LABEL} what page 2 shows\n\n**Text content (OCR):**\n\nthird page words`,
      ].join('\n\n'),
    );
    expect(s.enriched[0].metadata).toEqual({
      describe: undefined,
      extraction: {
        engine: 'local-ocr+vlm',
        at: AT,
        v: 2,
        chars: 'firstpagewordsthirdpagewords'.length + 28,
        providers: [{ ...LOCAL, pages: 2 }],
      },
    });
  });
  it('four pages a run: the list shrinks, the count of characters follows, the bytes are fetched once', async () => {
    const { rasterizer, calls } = pages(20);
    const fetchBytes = jest.fn(async () => new Uint8Array(1000));
    const w = worker({ rasterizer });
    const list = [1, 2, 3, 4, 5, 6];
    let d = scan({ pages: list, at: AT }, '', {
      engine: 'local-ocr',
      at: AT,
      v: 2,
      chars: 0,
      pagesSkipped: 3,
    });
    const s1 = fakeSession({ fetchBytes });
    expect(await w.work(change(d), s1)).toBe('done');
    expect(calls[0].pages).toEqual([1, 2, 3, 4]);
    expect(s1.enriched[0].metadata).toEqual({
      describe: { pages: [5, 6], at: AT, providers: [{ ...LOCAL, pages: 4 }] },
      extraction: {
        engine: 'local-ocr',
        at: AT,
        v: 2,
        chars: 4 * 14,
        pagesSkipped: 3,
      },
    });
    d = {
      ...d,
      markdown: s1.enriched[0].markdown,
      metadata: { ...d.metadata, ...s1.enriched[0].metadata },
    } as Document;
    const s2 = fakeSession({ fetchBytes });
    expect(await w.work(change(d), s2)).toBe('done');
    expect(calls[1].pages).toEqual([5, 6]);
    expect(s2.enriched[0].metadata).toEqual({
      describe: undefined,
      extraction: {
        engine: 'local-ocr+vlm',
        at: AT,
        v: 2,
        chars: 6 * 14,
        pagesSkipped: 3,
        providers: [{ ...LOCAL, pages: 6 }],
      },
    });
    expect(s2.enriched[0].markdown).toContain('--- page 6 ---');
    expect(fetchBytes).toHaveBeenCalledTimes(1);
  });
  it('a page the renderer does not return leaves the list and is counted', async () => {
    const { rasterizer } = pages(3, [2]);
    const s = fakeSession();
    await worker({ rasterizer }).work(
      change(scan({ pages: [2, 3], at: AT }, TWO_PAGES)),
      s,
    );
    expect(s.enriched[0].metadata.describe).toBeUndefined();
    expect(s.enriched[0].metadata.extraction).toMatchObject({
      engine: 'local-ocr+vlm',
      describeSkipped: 1,
      providers: [{ ...LOCAL, pages: 1 }],
    });
  });
  it('the renderer crashing defers once, then closes the file with its text', async () => {
    const rasterizer: Rasterizer = {
      pdfToPngs: jest.fn(async () => {
        throw new ConverterCrashedError('x');
      }),
    };
    let n = 0;
    const mk = () =>
      fakeSession({
        bump: async () => {
          n += 1;
          return n;
        },
      });
    const d = scan({ pages: [1], at: AT }, TWO_PAGES);
    const w = worker({ rasterizer });
    expect(await w.work(change(d), mk())).toBe('defer');
    const s2 = mk();
    expect(await w.work(change(d), s2)).toBe('done');
    expect(s2.enriched).toEqual([
      {
        documentId: 'd',
        metadata: {
          describe: undefined,
          extraction: {
            engine: 'local-ocr',
            at: AT,
            v: 2,
            chars: 28,
            vlm: 'unavailable',
          },
        },
      },
    ]);
  });
  it('a converter that is not up defers and counts nothing', async () => {
    const bump = jest.fn(async () => 5);
    const rasterizer: Rasterizer = {
      pdfToPngs: jest.fn(async () => {
        throw new ConverterUnavailableError('x');
      }),
    };
    const s = fakeSession({ bump });
    expect(
      await worker({ rasterizer }).work(
        change(scan({ pages: [1], at: AT }, TWO_PAGES)),
        s,
      ),
    ).toBe('defer');
    expect(bump).not.toHaveBeenCalled();
  });
  it('the model failing mid-run keeps the pages already described', async () => {
    const { rasterizer } = pages(3);
    let call = 0;
    const s = fakeSession({
      bump: async () => 1,
      seeWithMeta: async () => {
        call += 1;
        if (call === 2) throw new Error('model crashed');
        return { text: 'a drawing', ...LOCAL };
      },
    });
    const d = scan({ pages: [1, 2, 3], at: AT }, '');
    expect(await worker({ rasterizer }).work(change(d), s)).toBe('done');
    expect(s.enriched[0].markdown).toBe(`--- page 1 ---\n\n${LABEL} a drawing`);
    expect(s.enriched[0].metadata.describe).toEqual({
      pages: [2, 3],
      at: AT,
      providers: [{ ...LOCAL, pages: 1 }],
    });
    expect(s.enriched[0].metadata.extraction.chars).toBe(8);
  });
});

describe('a file on a device with no text recognition (no extraction)', () => {
  it('is asked without grounding and closed by the description', async () => {
    const { rasterizer } = pages(2);
    const s = fakeSession();
    const d = scan({ pages: [1, 2], at: AT, ungrounded: true }, '', null);
    expect(await worker({ rasterizer }).work(change(d), s)).toBe('done');
    expect(s.seen.map((x) => x.prompt)).toEqual([
      INDEXING_PROMPT,
      INDEXING_PROMPT,
    ]);
    expect(s.enriched[0].metadata).toEqual({
      describe: undefined,
      extraction: {
        engine: 'vlm',
        at: '2026-12-04T09:00:00.000Z',
        v: 2,
        chars: 28,
        providers: [{ ...LOCAL, pages: 2 }],
      },
    });
  });
  it('that cannot be described gets no extraction: the list is emptied and the reason kept', async () => {
    const s = fakeSession({ fetchBytes: async () => null });
    const d = scan({ pages: [1, 2], at: AT, ungrounded: true }, '', null);
    expect(await worker().work(change(d), s)).toBe('done');
    expect(s.enriched).toEqual([
      {
        documentId: 'd',
        metadata: {
          describe: { pages: [], at: AT, ungrounded: true, vlm: 'no-bytes' },
        },
      },
    ]);
    expect(
      isDescribeCandidate({
        ...d,
        metadata: { ...d.metadata, ...s.enriched[0].metadata },
      } as Document),
    ).toBe(false);
  });
});
