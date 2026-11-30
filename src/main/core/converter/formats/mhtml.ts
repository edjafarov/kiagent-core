import { Readable } from 'node:stream';
import { MIMEType, TextDecoder } from 'node:util';

import type { MimeNode, Splitter, SplitterChunk } from '@zone-eu/mailsplit';

import { MAX_CLOUD_BINARY_BYTES } from '@shared/file-indexability';

function* mimeChunks(bytes: Buffer): Generator<Buffer> {
  // Stop reading after the root part. Align chunks to line endings so the
  // splitter does not repeatedly copy fragments of an unusually long line.
  let offset = 0;
  while (offset < bytes.length) {
    const newline = bytes.indexOf(0x0a, offset + 64 * 1024);
    const end = newline === -1 ? bytes.length : newline + 1;
    yield bytes.subarray(offset, end);
    offset = end;
  }
}

const contentId = (id: string) => id.trim().replace(/^<|>$/g, '');

type BoundaryMatch = 1 | 2 | false;
type CompareBoundary = (
  line: Buffer,
  offset: number,
  boundary: Buffer,
) => BoundaryMatch;

function matchPaddedBoundary(
  line: Buffer,
  offset: number,
  boundary: Buffer,
): BoundaryMatch {
  const start = offset + 2; // The splitter already located the leading `--`.
  const end = start + boundary.length;
  if (!line.subarray(start, end).equals(boundary)) return false;

  const closing = line[end] === 0x2d && line[end + 1] === 0x2d;
  let pos = end + (closing ? 2 : 0);
  const paddingStart = pos;
  while (line[pos] === 0x20 || line[pos] === 0x09) pos += 1;
  if (pos === paddingStart) return false;
  if (closing && pos === line.length) return 2;
  if (line[pos] === 0x0d) pos += 1;
  if (pos !== line.length - 1 || line[pos] !== 0x0a) return false;
  return closing ? 2 : 1;
}

function allowBoundaryPadding(splitter: Splitter): Splitter {
  // The pinned mailsplit version has no option for RFC 2046 transport
  // padding. Extend its comparison on this instance so only active MIME
  // boundaries are matched and every byte of the HTML stays intact.
  const matcher = splitter as Splitter & { compareBoundary: CompareBoundary };
  const compare = matcher.compareBoundary.bind(matcher);
  matcher.compareBoundary = (line, offset, boundary) =>
    compare(line, offset, boundary) ||
    matchPaddedBoundary(line, offset, boundary);
  return splitter;
}

/** Extract the HTML root of a saved page, without decoding other MIME parts. */
export async function extractMhtmlRoot(
  bytes: Uint8Array,
): Promise<string | null> {
  if (bytes.length > MAX_CLOUD_BINARY_BYTES) {
    throw new Error('MHTML exceeds the converter byte limit');
  }
  const { Splitter } = await import('@zone-eu/mailsplit');
  const input = Readable.from(
    mimeChunks(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)),
    { objectMode: false },
  );
  const splitter = input.pipe(
    allowBoundaryPadding(new Splitter({ ignoreEmbedded: true })),
  );
  let envelope: MimeNode | undefined;
  let start = '';
  let root: MimeNode | undefined;
  let htmlPart: MimeNode | undefined;
  let body: Buffer[] = [];
  try {
    for await (const chunk of splitter as AsyncIterable<SplitterChunk>) {
      const node = chunk.type === 'node' ? chunk : chunk.node;
      if (root) {
        if (root === htmlPart && (chunk.type !== 'body' || node !== root))
          break;
        if (
          node === envelope ||
          (node !== root && node.parentNode === envelope)
        )
          break;
        // RFC 2557 permits an alternative group as the root. The last HTML
        // alternative is the preferred one (RFC 2046).
        if (
          chunk.type === 'node' &&
          node.parentNode === root &&
          node.contentType === 'text/html'
        ) {
          htmlPart = node;
          body = [];
        } else if (chunk.type === 'body' && node === htmlPart) {
          body.push(chunk.value);
        }
        continue;
      }
      if (chunk.type !== 'node') continue;
      if (node.root && node.multipart === 'related') {
        envelope = node;
        const type = node.headers && node.headers.getFirst('Content-Type');
        start = contentId(
          (type && new MIMEType(type).params.get('start')) || '',
        );
      } else if (node.root || node.parentNode === envelope) {
        const id = node.headers && node.headers.getFirst('Content-ID');
        if (start && (!id || contentId(id) !== start)) continue;
        // Without start, the first direct part is the root. HTML resources
        // must never substitute for a missing or unusable root.
        root = node;
        if (node.contentType === 'text/html') htmlPart = node;
        else if (node.multipart !== 'alternative') return null;
      }
    }
  } finally {
    input.destroy();
  }
  if (!htmlPart) return null;

  const decoder = Readable.from(body).pipe(htmlPart.getDecoder());
  const decoded: Buffer[] = [];
  for await (const chunk of decoder as AsyncIterable<Buffer>)
    decoded.push(chunk);
  const html = Buffer.concat(decoded);
  const { charset } = htmlPart;
  if (!charset) return html.toString('utf8');
  const { default: iconv } = await import('iconv-lite');
  if (iconv.encodingExists(charset)) return iconv.decode(html, charset);
  try {
    // ICU also handles encodings such as ISO-2022-JP.
    return new TextDecoder(charset).decode(html);
  } catch {
    // Unknown charset labels are common in legacy exports.
    return html.toString('utf8');
  }
}
