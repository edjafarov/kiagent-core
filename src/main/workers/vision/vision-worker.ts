import type {
  Change,
  Document,
  Worker,
  WorkerSession,
  WorkOutcome,
} from '@shared/contracts';

import {
  capMarkdown,
  parsePdfPages as inlinePdfPages,
} from '@main/core/engine/convert';
import { assessPage } from '@main/core/engine/text-quality';
import { LaneClosedError, NoProviderError } from '@main/core/inference';
import { MAX_LOCAL_BINARY_BYTES } from '@shared/file-indexability';

import { isAbortError } from '@main/core/abort';
import {
  ConverterCrashedError,
  ConverterTimeoutError,
  ConverterUnavailableError,
} from '@main/core/converter/converter';
import { logPeak } from '../mem-probe';

import {
  classifyDocument,
  isPdfDoc,
  MAX_IMAGE_BYTES,
  MAX_OCR_PAGES,
  MAX_PAGES,
  MAX_PDF_BYTES,
  OCR_WINDOW,
} from './classify';
import { VISION_WORKER } from './identity';
import {
  contentChars,
  isVisualPage,
  MAX_MERGED_CHARS,
  mergeExtraction,
  mergeLayer,
} from './merge';
import type { PageResult } from './merge';
import { HelperTimeoutError } from './rasterize';
import type { RasterResult, Rasterizer } from './rasterize';

const READ_RETRY_MS = 25 * 60_000;

/** needs-ocr rendering: every page in order, text layer or recognised text.
 *  Not mergeExtraction: a long text-layer PDF keeps up to
 *  MAX_MARKDOWN_CHARS, and layer text carries no label. */
function renderListedPages(texts: string[]) {
  const body =
    texts.length > 1
      ? texts.map((t, i) => `--- page ${i + 1} ---\n\n${t.trim()}`).join('\n\n')
      : (texts[0] ?? '').trim();
  return capMarkdown(body);
}

/** Windowed OCR state on a PDF in flight: OCR text per page read so far
 *  (keys are 1-based page numbers; `''` = read, nothing found). */
interface OcrProgress {
  pageCount: number;
  pages: Record<string, string>;
  /** Pages the renderer did not return: stored empty, counted at the end. */
  failed?: number[];
}

/** What is left for the describe worker (spec §6): the pages a vision model
 *  should describe. `ungrounded`: nothing on this device can recognise text,
 *  so the model is the only reader. */
interface DescribeMarker {
  pages: number[];
  at: string;
  ungrounded?: true;
}

/** The first MAX_PAGES visual pages among `pages` (recognised text by page),
 *  and how many more were left out. */
function visualPages(pages: [number, string][]) {
  const visual = pages.filter(([, text]) => isVisualPage(text)).map(([n]) => n);
  return {
    pages: visual.slice(0, MAX_PAGES),
    skipped: Math.max(0, visual.length - MAX_PAGES),
  };
}

/**
 * Text recognition (`read`) for images and for the PDF pages the parser
 * could not take text from. Its job ends when the recognised text is saved:
 * `extraction` closes the file here, and `describe` lists the pages a vision
 * model should describe, which is the describe worker's work (spec §5, §6).
 *
 * PDFs are read in windows of OCR_WINDOW pages (up to MAX_OCR_PAGES): each run
 * reads the next window, writes `ocrProgress` + the markdown so far, and
 * returns done; that enrich re-feeds the doc, which classifies as a
 * candidate while `ocrProgress` is set, so the next window follows.
 */
export function createVisionWorker(deps: {
  rasterizer: Rasterizer;
  laneOpen(): boolean;
  /** #147: wait (bounded) while the user's foreground calls are in flight. */
  foregroundIdle?(signal: AbortSignal): Promise<void>;
  /** The text-layer parse of a needs-ocr PDF. Production passes the
   *  converter child's; default = in-process (tests). */
  parsePdfPages?: (
    bytes: Uint8Array,
    signal?: AbortSignal,
  ) => Promise<string[]>;
}): Worker {
  // One doc's bytes, kept across its consecutive windows (the enrich of window
  // N re-feeds the doc immediately). Dropped on completion or a different doc.
  // rssBefore: the memory probe's baseline, taken before the doc's first
  // fetch — one per document, so growth across windows shows up.
  // layer: the per-page text-layer text of a needs-ocr PDF, parsed once.
  let cache: {
    key: string;
    bytes: Uint8Array;
    rssBefore: number;
    layer?: string[];
  } | null = null;
  // One probe per cadence across ALL needs-ocr docs while no read provider
  // exists (a Linux host, or Windows before OCR ships). Without it every
  // needs-ocr doc re-downloads, parses and rasterizes every 30 min.
  let readUnavailableUntil = 0;
  const keyOf = (d: Document) => `${d.id}:${d.contentHash}`;

  const parsePdfPages =
    deps.parsePdfPages ?? ((b: Uint8Array) => inlinePdfPages(b));

  /** The converter failed on this doc's PDF (#136 §1). Transient failures
   *  (child unavailable, cancelled) defer and never count. A crash or a
   *  timeout counts; from the second one the doc gets a metadata-only
   *  marker: its existing markdown (a needs-ocr text layer) and its index
   *  survive, partial OCR is dropped, and the run is `done` — never a throw,
   *  so the engine does not re-run fetch + raster three more times.
   *  `null` = not a converter failure; the caller keeps its own handling. */
  async function rasterFailure(
    session: WorkerSession,
    doc: Document,
    err: unknown,
  ): Promise<WorkOutcome | null> {
    if (err instanceof ConverterUnavailableError || isAbortError(err))
      return 'defer';
    if (
      !(err instanceof ConverterCrashedError) &&
      !(err instanceof ConverterTimeoutError)
    )
      return null;
    if ((await session.bump('raster')) <= 1) return 'defer';
    cache = null;
    session.enrich({
      documentId: doc.id,
      metadata: {
        ocrProgress: undefined,
        extraction: {
          raster: 'failed',
          at: new Date().toISOString(),
          v: 2,
          chars: contentChars(doc.markdown ?? ''),
        },
      },
    });
    return 'done';
  }

  return {
    name: VISION_WORKER.name,
    version: VISION_WORKER.version,
    lendable: true,
    schedule: { every: '5m' }, // durable retry and repair cadence; the live tail always runs
    matches: (change: Change) =>
      change.kind === 'document' &&
      classifyDocument(change.document) === 'candidate',

    async work(change: Change, session: WorkerSession): Promise<WorkOutcome> {
      // Only a 'done' window is followed at once by the next one; anything
      // else parks the doc (re-drive, lane window), so never hold its bytes
      // (up to MAX_PDF_BYTES) while it waits.
      let out: WorkOutcome | undefined;
      try {
        out = await workOne(change, session);
        return out;
      } finally {
        if (out !== 'done') cache = null;
      }
    },
  };

  async function workOne(
    change: Change,
    session: WorkerSession,
  ): Promise<WorkOutcome> {
    if (change.kind !== 'document') return 'skip';
    const doc = change.document;
    // Outside the processing window: park instead of blocking on the lane
    // gate — a parked ledger row is free, a blocked work() stalls the tail.
    await deps.foregroundIdle?.(session.signal);
    if (!deps.laneOpen()) return 'defer';

    const pdf = isPdfDoc(doc);
    const meta = doc.metadata as {
      mime?: string;
      conversion?: unknown;
      ocrProgress?: OcrProgress;
      describe?: DescribeMarker;
    };
    // needs-ocr: the parser kept the text layer and listed the pages that
    // are scans or whose layer is missing or garbled; only those are read.
    const conv = meta.conversion as
      | { status?: unknown; pages?: unknown }
      | undefined;
    const listedAll =
      pdf && conv?.status === 'needs-ocr' && Array.isArray(conv.pages)
        ? [
            ...new Set(
              conv.pages.filter(
                (n): n is number => Number.isInteger(n) && n >= 1,
              ),
            ),
          ].sort((a, b) => a - b)
        : null;
    const listed = listedAll?.slice(0, MAX_OCR_PAGES) ?? null;
    // Nothing on this device recognises text (absent probe = assume it does).
    const noRead = session.hasProvider?.('read') === false;
    // Already left for the model alone (spec §5.5): nothing to do here, and
    // nothing to fetch, until recognition appears.
    const parked = meta.describe?.ungrounded === true;
    if (parked && noRead) return 'defer';
    if (listed && Date.now() < readUnavailableUntil) return 'defer';
    const key = keyOf(doc);
    let bytes = cache?.key === key ? cache.bytes : null;
    if (!bytes) {
      const rssBefore = process.memoryUsage().rss;
      // A fetch that fails right now (source still registering, offline)
      // throws FetchDeferredError, which the engine parks for the re-drive.
      bytes = await session.fetchBytes(doc);
      if (!bytes) return 'skip'; // source can't serve bytes — terminal
      if (bytes.length > (pdf ? MAX_PDF_BYTES : MAX_IMAGE_BYTES)) return 'skip';
      cache = pdf ? { key, bytes, rssBefore } : null;
    }

    const now = () => new Date().toISOString();
    /** No recognition here and none coming: the vision model is the only
     *  reader. Nothing is closed, so recognition that appears later (a
     *  helper device, a later build) still reads the file. */
    const leaveToModel = (pages: number[]): WorkOutcome => {
      if (parked) return 'defer';
      cache = null;
      session.enrich({
        documentId: doc.id,
        metadata: { describe: { pages, at: now(), ungrounded: true } },
      });
      return 'done';
    };
    /** The ONE completion writer: the text is saved and the file is closed
     *  for this worker; `describe` hands its visual pages to the model. */
    const complete = (
      markdown: string,
      visual: { pages: number[]; skipped: number },
      counts: { truncated?: boolean; skipped?: number; failed?: number } = {},
    ): WorkOutcome => {
      cache = null;
      session.enrich({
        documentId: doc.id,
        markdown,
        metadata: {
          ocrProgress: undefined,
          extraction: {
            engine: 'local-ocr',
            at: now(),
            v: 2,
            chars: contentChars(markdown),
            ...(counts.truncated ? { truncated: true } : {}),
            ...(counts.skipped ? { pagesSkipped: counts.skipped } : {}),
            ...(counts.failed ? { pagesFailed: counts.failed } : {}),
            ...(visual.skipped ? { describeSkipped: visual.skipped } : {}),
          },
          ...(visual.pages.length
            ? { describe: { pages: visual.pages, at: now() } }
            : parked
              ? { describe: undefined }
              : {}),
        },
      });
      return 'done';
    };
    /** `read` threw. A crashed helper is transient: retry with the engine's
     *  durable limit. `null` = no recognition on this device at all. */
    const readFailure = (err: unknown, what: string): WorkOutcome | null => {
      if (!(err instanceof NoProviderError)) {
        if (err instanceof LaneClosedError) return 'defer';
        session.log(
          'info',
          `vision: text recognition failed on ${what}, will retry: ${String(err)}`,
        );
        return 'retry';
      }
      // A provider still starting is not "no recognition": wait for it.
      return session.mayBecomeReady('read') ? 'defer' : null;
    };

    if (!pdf) {
      let text: string;
      try {
        text = (await session.read(bytes, { mime: meta.mime })) ?? '';
      } catch (err) {
        return readFailure(err, doc.id) ?? leaveToModel([1]);
      }
      // An image always gets a description, whatever was read on it.
      return complete(mergeExtraction([{ page: 1, ocrText: text }]), {
        pages: [1],
        skipped: 0,
      });
    }

    const prog = meta.ocrProgress ?? null;
    const done: Record<string, string> = { ...(prog?.pages ?? {}) };
    const failed = new Set(prog?.failed ?? []);
    // First window: pageCount is unknown until the rasterizer reports it.
    const limit = Math.min(
      prog?.pageCount ?? Number.MAX_SAFE_INTEGER,
      MAX_OCR_PAGES,
    );
    // One windowed loop, two candidate lists: the listed pages, or 1..limit.
    const candidates = listed ?? Array.from({ length: limit }, (_, i) => i + 1);
    const window = candidates
      .filter((n) => !(String(n) in done))
      .slice(0, OCR_WINDOW);
    // With no recognition one page is rendered, only to count the pages.
    const next = noRead && !listed ? window.slice(0, 1) : window;

    // Only the listed path can reach an empty window (all listed pages done).
    let raster: RasterResult | null = null;
    if (next.length) {
      try {
        raster = await deps.rasterizer.pdfToPngs(bytes, {
          pages: next,
          signal: session.signal,
        });
      } catch (err) {
        const failure = await rasterFailure(session, doc, err);
        if (failure) return failure;
        // A demoted raster helper past its deadline is load, not a bad PDF:
        // defer (re-driven when idle) instead of exhausting engine retries.
        if (err instanceof HelperTimeoutError) return 'defer';
        return 'skip'; // unreadable/corrupt PDF cannot be helped by another call
      }
    }
    const pageCount = raster?.pageCount ?? prog?.pageCount ?? 0;
    const cap = Math.min(pageCount, MAX_OCR_PAGES);
    for (const { page, png } of raster?.pages ?? []) {
      try {
        // eslint-disable-next-line no-await-in-loop
        done[String(page)] =
          (await session.read(png, { mime: 'image/png' })) ?? '';
      } catch (err) {
        const outcome = readFailure(err, `${doc.id} page ${page}`);
        if (outcome) return outcome;
        if (listed) {
          // Its text layer is already indexed: park every needs-ocr doc for
          // a while instead of re-fetching each.
          readUnavailableUntil = Date.now() + READ_RETRY_MS;
          return 'defer';
        }
        // Recognition vanished between windows: closing now would leave the
        // unread pages unsearchable for good.
        if (prog) return 'defer';
        return leaveToModel(
          Array.from(
            { length: Math.min(pageCount, MAX_PAGES) },
            (_, i) => i + 1,
          ),
        );
      }
    }
    // A requested page the rasterizer did not return (kia-vision skips a
    // page it cannot load) is recorded empty and counted — else every window
    // would re-request it and the doc would re-feed forever. Listed pages
    // come from pdf.js, renders from pdfium: a listed page pdfium cannot
    // render keeps its layer text.
    for (const n of next)
      if ((listed || n <= cap) && !(String(n) in done)) {
        done[String(n)] = '';
        failed.add(n);
      }
    if (cache && next.length && bytes.length > MAX_LOCAL_BINARY_BYTES)
      logPeak(
        session,
        `ocr window ${next[0]}-${next.at(-1)}`,
        bytes.length,
        cache.rssBefore,
      );
    const progress: OcrProgress = {
      pageCount,
      pages: done,
      ...(failed.size ? { failed: [...failed] } : {}),
    };
    /** Recognised text of the pages that were rendered, in page order. */
    const recognised = (pages: number[]): [number, string][] =>
      pages
        .filter((n) => !failed.has(n))
        .map((n) => [n, done[String(n)] ?? '']);

    if (listed) {
      // The text layer, parsed lazily (only when rendering, so a deferred doc
      // never pays for it).
      let layer: string[];
      try {
        layer = cache?.layer ?? (await parsePdfPages(bytes, session.signal));
      } catch (err) {
        return (await rasterFailure(session, doc, err)) ?? 'defer';
      }
      if (layer.length === 0) return 'defer'; // never render from nothing
      if (cache) cache.layer = layer;
      const out = renderListedPages(
        layer.map((t, i) => {
          const o = done[String(i + 1)];
          return o && o.trim() ? mergeLayer(t, assessPage(t), o) : t;
        }),
      );
      if (listed.some((n) => !(String(n) in done))) {
        session.enrich({
          documentId: doc.id,
          markdown: out.markdown,
          metadata: { ocrProgress: progress },
        });
        return 'done';
      }
      return complete(out.markdown, visualPages(recognised(listed)), {
        truncated: out.truncated,
        skipped: Math.max(0, (listedAll?.length ?? 0) - MAX_OCR_PAGES),
        failed: failed.size,
      });
    }

    const all = Array.from({ length: cap }, (_, i) => i + 1);
    const markdown = mergeExtraction(
      Object.keys(done)
        .map(Number)
        .sort((a, b) => a - b)
        .map((n): PageResult => ({ page: n, ocrText: done[String(n)] })),
    );
    if (all.some((n) => !(String(n) in done))) {
      session.enrich({
        documentId: doc.id,
        markdown,
        metadata: { ocrProgress: progress },
      });
      return 'done';
    }
    return complete(markdown, visualPages(recognised(all)), {
      truncated: markdown.length >= MAX_MERGED_CHARS,
      skipped: Math.max(0, pageCount - MAX_OCR_PAGES),
      failed: failed.size,
    });
  }
}
