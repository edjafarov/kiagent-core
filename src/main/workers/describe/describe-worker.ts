import type {
  Change,
  Worker,
  WorkerSession,
  WorkOutcome,
} from '@shared/contracts';

import { isAbortError } from '@main/core/abort';
import {
  ConverterCrashedError,
  ConverterTimeoutError,
  ConverterUnavailableError,
} from '@main/core/converter/converter';
import { LaneClosedError, NoProviderError } from '@main/core/inference';
import { inferencePause } from '@shared/inference-pause';

import {
  isPdfDoc,
  isVlmDecodable,
  MAX_IMAGE_BYTES,
  MAX_PDF_BYTES,
} from '../vision/classify';
import {
  passthroughDownscaler,
  VLM_MAX_EDGE,
  type DownscaleResult,
  type ImageDownscaler,
} from '../vision/downscale';
import {
  contentChars,
  groundedPrompt,
  INDEXING_PROMPT,
  pageText,
  withDescription,
} from '../vision/merge';
import { HelperTimeoutError } from '../vision/rasterize';
import type { Rasterizer } from '../vision/rasterize';

import {
  describeMarker,
  isDescribeCandidate,
  type CloseReason,
  type DescribedBy,
} from './classify';
import { DESCRIBE_WORKER } from './identity';

/** Pages described per work() run: the enrich of one run re-feeds the doc,
 *  so a long scan shows progress and a pause loses little. */
const RUN_PAGES = 4;
const MODEL_FAILURES = 3;

/** Turns an image the model cannot open (HEIC, WebP, TIFF) into one it can.
 *  `null` = this image cannot be converted. */
export type ImageConverter = (
  bytes: Uint8Array,
  mime?: string,
) => Promise<DownscaleResult | null>;

/**
 * Descriptions by a vision model (spec §6), for the pages the vision worker
 * left in `metadata.describe` and for images finished before every image got
 * one. The recognised text is already saved; the model is asked with that
 * text in the prompt, so it supplies the layout and the text supplies the
 * facts. Each run writes its descriptions and shrinks the list in ONE enrich,
 * so a described page is never asked for twice.
 */
export function createDescribeWorker(deps: {
  rasterizer: Rasterizer;
  laneOpen(): boolean;
  /** #147: wait (bounded) while the user's foreground calls are in flight. */
  foregroundIdle?(signal: AbortSignal): Promise<void>;
  /** Can a vision model answer right now (a local one, a lent one, or a
   *  route for the describe task)? Absent = the session's own probe. */
  seeReady?(): boolean;
  /** Clamps an image to the model's usable resolution. Absent = identity. */
  downscale?: ImageDownscaler;
  /** Absent where the platform has no converter (Windows, Linux). */
  convertImage?: ImageConverter;
  now?: () => Date;
}): Worker {
  const downscale = deps.downscale ?? passthroughDownscaler;
  const now = () => (deps.now?.() ?? new Date()).toISOString();
  // One PDF's bytes, kept across its consecutive runs (see the vision worker).
  let cache: { key: string; bytes: Uint8Array } | null = null;

  return {
    name: DESCRIBE_WORKER.name,
    version: DESCRIBE_WORKER.version,
    lendable: true,
    tasks: ['vision.describe'],
    schedule: { every: '5m' },
    matches: (change: Change) =>
      change.kind === 'document' && isDescribeCandidate(change.document),

    async work(change: Change, session: WorkerSession): Promise<WorkOutcome> {
      // Only a 'done' run is followed at once by the next one: never hold
      // a parked document's bytes.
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
    await deps.foregroundIdle?.(session.signal);
    if (!deps.laneOpen()) return 'defer';
    // No model: a parked row costs nothing, and nothing is closed for it.
    const ready = deps.seeReady?.() ?? session.hasProvider?.('see') !== false;
    if (!ready) return 'defer';

    const marker = describeMarker(doc);
    // An old image is not new work: it waits for the re-drive.
    if (!marker && (await session.bump('requeue')) === 1) return 'defer';
    const pdf = isPdfDoc(doc);
    const meta = doc.metadata as { mime?: string; extraction?: unknown };
    const extraction =
      meta.extraction && typeof meta.extraction === 'object'
        ? (meta.extraction as Record<string, unknown>)
        : null;
    const pages = marker ? [...marker.pages].sort((a, b) => a - b) : [1];
    const run = pages.slice(0, RUN_PAGES);

    let markdown = doc.markdown ?? '';
    const described: number[] = [];
    /** Pages of this run that cannot be described: not rendered, or the
     *  description would not fit. They leave the list and are counted. */
    const dropped: number[] = [];
    const byModel = new Map<string, DescribedBy>(
      (marker?.providers ?? []).map((p) => [
        `${p.providerId}\u0000${p.modelId}`,
        { ...p },
      ]),
    );

    /** The ONE writer. Without `close`: this run's descriptions, and the
     *  list without this run's pages. With `close`: the file is closed
     *  without (more) descriptions, for that reason. */
    const save = (close?: CloseReason): WorkOutcome => {
      const handled = new Set([...described, ...dropped]);
      const remaining = close ? [] : pages.filter((n) => !handled.has(n));
      const providers = [...byModel.values()];
      const text = described.length ? { markdown } : {};
      const counted = {
        chars: contentChars(markdown),
        ...(dropped.length
          ? {
              describeSkipped:
                (Number(extraction?.describeSkipped) || 0) + dropped.length,
            }
          : {}),
      };
      if (remaining.length) {
        session.enrich({
          documentId: doc.id,
          ...text,
          metadata: {
            describe: {
              ...marker,
              pages: remaining,
              ...(providers.length ? { providers } : {}),
            },
            ...(extraction
              ? { extraction: { ...extraction, ...counted } }
              : {}),
          },
        });
        return 'done';
      }
      cache = null;
      // An old image has no list to empty: with nothing described (its
      // description did not fit) the reason is what takes it out.
      const closed =
        close ??
        (!marker && providers.length === 0 ? 'unavailable' : undefined);
      if (!extraction && providers.length === 0) {
        // No recognition on this device and no description: nothing is
        // closed. The empty list takes the file out of this worker; the
        // vision worker keeps it for the day recognition appears.
        session.enrich({
          documentId: doc.id,
          metadata: {
            describe: { ...marker, pages: [], vlm: close ?? 'unavailable' },
          },
        });
        return 'done';
      }
      session.enrich({
        documentId: doc.id,
        ...text,
        metadata: {
          ...(marker ? { describe: undefined } : {}),
          // The whole object: metadata merges one level deep.
          extraction: {
            ...(extraction ?? { at: now(), v: 2 }),
            ...(providers.length
              ? { engine: extraction ? 'local-ocr+vlm' : 'vlm', providers }
              : {}),
            ...counted,
            ...(closed ? { vlm: closed } : {}),
          },
        },
      });
      return 'done';
    };
    /** Stopped before the run was through: what was described is kept. */
    const pause = (): WorkOutcome =>
      described.length || dropped.length ? save() : 'defer';

    const key = `${doc.id}:${doc.contentHash}`;
    let bytes = cache?.key === key ? cache.bytes : null;
    if (!bytes) {
      // A fetch that fails right now throws FetchDeferredError, which the
      // engine parks for the re-drive.
      bytes = await session.fetchBytes(doc);
      if (!bytes || bytes.length > (pdf ? MAX_PDF_BYTES : MAX_IMAGE_BYTES))
        return save('no-bytes');
      cache = pdf ? { key, bytes } : null;
    }

    // What the model is shown, at the edge it uses.
    const images: { page: number; bytes: Uint8Array; mime?: string }[] = [];
    if (pdf) {
      try {
        const raster = await deps.rasterizer.pdfToPngs(bytes, {
          pages: run,
          maxEdge: VLM_MAX_EDGE,
          signal: session.signal,
        });
        for (const p of raster.pages)
          images.push({ page: p.page, bytes: p.png, mime: 'image/png' });
      } catch (err) {
        if (
          err instanceof ConverterUnavailableError ||
          err instanceof HelperTimeoutError ||
          isAbortError(err)
        )
          return 'defer';
        // A crash or a timeout may be load: once more, then give up. Any
        // other error is a file the renderer cannot open at all.
        const transient =
          err instanceof ConverterCrashedError ||
          err instanceof ConverterTimeoutError;
        if (transient && (await session.bump('raster')) <= 1) return 'defer';
        return save('unavailable');
      }
      for (const n of run)
        if (!images.some((i) => i.page === n)) dropped.push(n);
    } else if (isVlmDecodable(doc)) {
      images.push({ page: 1, ...(await downscale(bytes, meta.mime)) });
    } else {
      const converted = await deps.convertImage?.(bytes, meta.mime);
      if (!converted) return save('undecodable');
      images.push({ page: 1, ...converted });
    }

    for (const image of images) {
      const text = marker?.ungrounded ? '' : pageText(markdown, image.page);
      try {
        // eslint-disable-next-line no-await-in-loop
        const seen = await session.seeWithMeta(
          image.bytes,
          text ? groundedPrompt(text) : INDEXING_PROMPT,
          { mime: image.mime, task: 'vision.describe' },
        );
        if (!seen.text.trim()) throw new Error('the model answered nothing');
        const next = withDescription(markdown, image.page, seen.text, { pdf });
        if (next === null) {
          dropped.push(image.page); // over the size cap
          continue;
        }
        markdown = next;
        described.push(image.page);
        const k = `${seen.providerId}\u0000${seen.modelId}`;
        const row = byModel.get(k) ?? {
          providerId: seen.providerId,
          modelId: seen.modelId,
          pages: 0,
        };
        row.pages += 1;
        byModel.set(k, row);
      } catch (err) {
        // Scheduling, never a failure: the window closed, the model
        // answering changed, or a model is still starting.
        if (
          err instanceof LaneClosedError ||
          inferencePause(err) === 'model-changed' ||
          (err instanceof NoProviderError && session.mayBecomeReady('see'))
        )
          return pause();
        // A real failure of a ready model.
        // eslint-disable-next-line no-await-in-loop
        if ((await session.bump('vlm')) >= MODEL_FAILURES)
          return save('unavailable');
        return pause();
      }
    }
    return save();
  }
}
