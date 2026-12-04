import type {
  Change,
  Document,
  Worker,
  WorkerSession,
  WorkOutcome,
} from '@shared/contracts';
import {
  MAX_CLOUD_BINARY_BYTES,
  MAX_FETCH_BYTES,
  MAX_LOCAL_BINARY_BYTES,
} from '@shared/file-indexability';

import { isAbortError } from '@main/core/abort';
import {
  ConverterCrashedError,
  ConverterTimeoutError,
  ConverterUnavailableError,
  createInlineConverter,
  type Converter,
  type ParseResult,
} from '@main/core/converter/converter';
import { QUALITY_VERSION } from '@main/core/engine/text-quality';
import {
  capMarkdown,
  convertibleKind,
  needsOcrMarker,
  type ConvertibleKind,
} from '@main/core/engine/convert';

import { logPeak } from '../mem-probe';

import {
  HAS_TEXT_CHARS,
  type ConversionOutcome,
  type ConversionStatus,
} from './outcome';

/** Largest file the worker fetches+parses, per kind: PDFs up to the fetch
 *  cap; everything else up to the LARGEST eager cap (cloud, 25 MiB) — their
 *  parsers inline images and are not hardened for huge inputs. The worker
 *  does not know the source's profile; a local file over ITS eager cap is
 *  `bytes: 'none'`, whose fetchBytes returns null without reading. */
export function convertCapFor(kind: ConvertibleKind): number {
  return kind === 'pdf' ? MAX_FETCH_BYTES : MAX_CLOUD_BINARY_BYTES;
}

interface ConvertMeta {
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

const str = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : undefined;
const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

function fileName(doc: Document): string | undefined {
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
function needsRecheck(doc: Document, kind: ConvertibleKind): boolean {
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

/**
 * The parse stage of the extraction chain for documents that arrive without
 * bytes: fetch through the document's own source, run the SAME parser the
 * commit path uses, and record the outcome in `metadata.conversion`. A PDF
 * the parser gives up on is then picked up by the vision worker (OCR), which
 * waits for that marker. No inference is involved, so the re-drive is not
 * held to the processing window.
 */
export function createConvertWorker(
  deps: {
    now?: () => Date;
    /** The crash-isolated converter (CorePlatform.converter). Absent =
     *  in-process parsers (tests, KIA_CONVERTER_INLINE hosts that pass none). */
    converter?: Pick<Converter, 'parseDetailed'>;
    /** Test seam only; wins over `converter`. */
    parse?: (
      bytes: Uint8Array,
      mime: string,
      filename?: string,
      signal?: AbortSignal,
    ) => Promise<ParseResult>;
  } = {},
): Worker {
  const now = deps.now ?? (() => new Date());
  const converter = deps.converter ?? createInlineConverter();
  const parse =
    deps.parse ??
    ((
      bytes: Uint8Array,
      mime: string,
      filename?: string,
      signal?: AbortSignal,
    ) => converter.parseDetailed(bytes, mime, filename, signal));
  return {
    name: 'convert',
    lendable: true,
    // Every stored text PDF passes once more: scan pages and watermark text.
    version: 5,
    schedule: { every: '5m' }, // re-drive for docs deferred while their source was registering
    matches: (change: Change) =>
      change.kind === 'document' && isConvertCandidate(change.document),

    async work(change: Change, session: WorkerSession): Promise<WorkOutcome> {
      if (change.kind !== 'document') return 'skip';
      const doc = change.document;
      const meta = doc.metadata as ConvertMeta;
      const name = fileName(doc);

      const record = (
        status: ConversionStatus,
        extra: {
          markdown?: string;
          error?: string;
          truncated?: true;
          bytes?: number;
          quality?: number;
        } = {},
      ): WorkOutcome => {
        const conversion: ConversionOutcome = {
          status,
          at: now().toISOString(),
          ...(extra.error ? { error: extra.error.slice(0, 500) } : {}),
          ...(extra.truncated ? { truncated: true as const } : {}),
          ...(extra.bytes !== undefined ? { bytes: extra.bytes } : {}),
          ...(extra.quality ? { quality: extra.quality } : {}),
        };
        session.enrich({
          documentId: doc.id,
          ...(extra.markdown !== undefined ? { markdown: extra.markdown } : {}),
          metadata: { conversion },
        });
        return 'done';
      };

      const kind = convertibleKind(str(meta.mime), name);
      if (kind === null) return 'skip';
      // An old text PDF being re-checked: it is not new work, so it waits
      // for the re-drive, and nothing that goes wrong may make a file that
      // reads fine look damaged.
      const recheck = needsRecheck(doc, kind);
      if (recheck && (await session.bump('recheck')) === 1) return 'defer';
      const prior = meta.conversion as ConversionOutcome | undefined;
      // The re-check could not look at the file: what was known about it
      // stays (a file listed for recognition stays listed), marked checked.
      const keep = (): WorkOutcome => {
        session.enrich({
          documentId: doc.id,
          metadata: {
            conversion: prior
              ? { ...prior, quality: QUALITY_VERSION }
              : {
                  status: 'ok',
                  at: now().toISOString(),
                  quality: QUALITY_VERSION,
                },
          },
        });
        return 'done';
      };
      const capBytes = convertCapFor(kind);
      const declared = num(meta.sizeBytes) ?? num(meta.size);
      if (declared !== undefined && declared > capBytes)
        return recheck ? keep() : record('too-large');

      // A fetch that fails right now (source still registering, offline,
      // re-auth needed) throws FetchDeferredError; the engine parks it for
      // the re-drive. Only a definite "no bytes" (null) is recorded here.
      // Before the fetch: the memory probe's peak covers fetch, transport
      // copies and parse together.
      const rssBefore = process.memoryUsage().rss;
      const bytes = await session.fetchBytes(doc);
      if (!bytes) return recheck ? keep() : record('unavailable');
      if (bytes.length > capBytes)
        return recheck ? keep() : record('too-large', { bytes: bytes.length });
      const large =
        Math.max(declared ?? 0, bytes.length) > MAX_LOCAL_BINARY_BYTES;
      // No crash fence: the parse runs in the kia-converter child (#136), so
      // a hostile file can no longer take main down. The slot is taken only
      // now — the bytes are in hand — and covers the parse alone.
      let res: ParseResult;
      const release = (await session.admit?.()) ?? (() => {});
      try {
        res = await parse(bytes, str(meta.mime) ?? '', name, session.signal);
      } catch (err) {
        // Transient: the child could not start, or this run was cancelled.
        if (err instanceof ConverterUnavailableError || isAbortError(err))
          return 'defer';
        if (recheck) return keep();
        if (err instanceof ConverterCrashedError)
          return record('failed', { error: 'converter crashed' });
        if (err instanceof ConverterTimeoutError)
          return record('failed', { error: 'converter timed out' });
        session.log(
          'warn',
          `parse failed for ${name ?? doc.id}: ${String(err)}`,
        );
        return record('failed', { error: String(err) });
      } finally {
        release();
      }
      if (large) logPeak(session, name ?? doc.id, bytes.length, rssBefore); // the memory probe
      if (res.markdown === null || res.markdown.trim().length === 0) {
        // A re-checked file whose only text was the watermark loses it and
        // goes to recognition; any other empty re-parse changes nothing.
        if (recheck && !res.watermark)
          return record('ok', { quality: QUALITY_VERSION });
        return record('text-poor', recheck ? { markdown: '' } : {});
      }
      const capped = capMarkdown(res.markdown);
      // A re-checked file's stored text may have come from its connector and
      // not from this parser: it is replaced only when the parser took
      // watermark text out of it.
      const write = !recheck || res.watermark === true;
      const text = write ? { markdown: capped.markdown } : {};
      if (res.ocrPages) {
        // Deterministic marker, no `at` (the commit path writes the same
        // one; contentHash covers metadata). All text is kept: recognition
        // decides per listed page what to store (vision worker).
        session.enrich({
          documentId: doc.id,
          ...text,
          metadata: { conversion: needsOcrMarker(res.ocrPages, res.readable) },
        });
        return 'done';
      }
      return record('ok', {
        ...text,
        // Text left as it is keeps the note that it was cut.
        ...((write ? capped.truncated : prior?.truncated)
          ? { truncated: true as const }
          : {}),
        // Assessed by the current text-quality rules.
        ...(kind === 'pdf' ? { quality: QUALITY_VERSION } : {}),
      });
    },
  };
}
