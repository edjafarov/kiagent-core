import { MIMEType, TextDecoder } from 'node:util';

import { MAX_CLOUD_BINARY_BYTES } from '@shared/file-indexability';

import { decodeHtmlCharset } from './html-charset';
import { childByLocalName, parseXml } from './xml';

const BINARY_HEADER = 'bplist00';
const MAIN_RESOURCE = 'WebMainResource';
const RESOURCE_MIME = 'WebResourceMIMEType';
const RESOURCE_ENCODING = 'WebResourceTextEncodingName';
const RESOURCE_DATA = 'WebResourceData';
const utf16be = new TextDecoder('utf-16be');

function invalidBinaryPlist(): never {
  throw new Error('Invalid binary WebArchive property list');
}

function readUnsigned(bytes: Buffer, offset: number, width: number): number {
  let value = 0;
  for (let i = 0; i < width; i += 1) value = value * 256 + bytes[offset + i];
  if (!Number.isSafeInteger(value)) invalidBinaryPlist();
  return value;
}

function htmlMime(value: string | undefined): MIMEType | undefined {
  if (!value) return undefined;
  try {
    const mime = new MIMEType(value);
    if (
      mime.essence === 'text/html' ||
      mime.essence === 'application/xhtml+xml'
    )
      return mime;
  } catch {
    // A missing or unreadable media type leaves this archive without HTML.
  }
  return undefined;
}

function decodePage(bytes: Buffer, mime: MIMEType, encoding?: string) {
  return decodeHtmlCharset(
    bytes,
    encoding?.trim() || mime.params.get('charset') || utf16Bom(bytes),
  );
}

function utf16Bom(bytes: Buffer): string | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  return undefined;
}

/** Use the offset table to read only the root dictionary, the main resource
 * dictionary, and its HTML and metadata. No recursively expanded objects. */
function binaryHtml(bytes: Buffer): Promise<string> | null {
  const trailer = bytes.length - 32;
  if (trailer < BINARY_HEADER.length) invalidBinaryPlist();
  const offsetWidth = bytes[trailer + 6];
  const refWidth = bytes[trailer + 7];
  const count = readUnsigned(bytes, trailer + 8, 8);
  const root = readUnsigned(bytes, trailer + 16, 8);
  const table = readUnsigned(bytes, trailer + 24, 8);
  if (
    offsetWidth < 1 ||
    offsetWidth > 8 ||
    refWidth < 1 ||
    refWidth > 8 ||
    root >= count ||
    table < BINARY_HEADER.length ||
    table + count * offsetWidth !== trailer
  ) {
    invalidBinaryPlist();
  }

  function offsetOf(ref: number): number {
    if (ref >= count) invalidBinaryPlist();
    const offset = readUnsigned(bytes, table + ref * offsetWidth, offsetWidth);
    if (offset < BINARY_HEADER.length || offset >= table) invalidBinaryPlist();
    return offset;
  }

  function payload(
    offset: number,
    type: number,
    itemWidth: number,
    expectedCount?: number,
  ): Buffer | undefined {
    const marker = bytes[offset];
    if (marker >> 4 !== type) return undefined;
    let length = marker & 0x0f;
    let start = offset + 1;
    if (length === 0x0f) {
      // Larger counts follow the marker as an inline unsigned integer.
      if (start >= table || bytes[start] >> 4 !== 1) invalidBinaryPlist();
      const width = 2 ** (bytes[start] & 0x0f);
      start += 1;
      if (width > 8 || start + width > table) invalidBinaryPlist();
      length = readUnsigned(bytes, start, width);
      start += width;
    }
    const end = start + length * itemWidth;
    if (end > table) invalidBinaryPlist();
    if (expectedCount !== undefined && length !== expectedCount)
      return undefined;
    return bytes.subarray(start, end);
  }

  function stringAt(
    offset: number,
    expectedLength?: number,
  ): string | undefined {
    const ascii = payload(offset, 5, 1, expectedLength);
    if (ascii) return ascii.toString('utf8');
    const unicode = payload(offset, 6, 2, expectedLength);
    return unicode && utf16be.decode(unicode);
  }

  function valueOffset(dict: number, key: string): number | undefined {
    const entries = payload(dict, 0x0d, 2 * refWidth);
    if (!entries) return undefined;
    // All key references precede the corresponding value references.
    const valueStart = entries.length / 2;
    for (let i = 0; i < valueStart; i += refWidth) {
      const keyOffset = offsetOf(readUnsigned(entries, i, refWidth));
      if (stringAt(keyOffset, key.length) === key)
        return offsetOf(readUnsigned(entries, valueStart + i, refWidth));
    }
    return undefined;
  }

  const main = valueOffset(offsetOf(root), MAIN_RESOURCE);
  if (main === undefined) return null;
  const mimeOffset = valueOffset(main, RESOURCE_MIME);
  const mime = htmlMime(
    mimeOffset === undefined ? undefined : stringAt(mimeOffset),
  );
  if (!mime) return null;
  const dataOffset = valueOffset(main, RESOURCE_DATA);
  const data = dataOffset === undefined ? undefined : payload(dataOffset, 4, 1);
  if (!data?.length) return null;
  const encoding = valueOffset(main, RESOURCE_ENCODING);
  return decodePage(
    data,
    mime,
    encoding === undefined ? undefined : stringAt(encoding),
  );
}

/** Read scalar XML plist values without walking descendant elements. */
function scalarText(element: Element | undefined): string | undefined {
  let out = '';
  for (let node = element?.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === 1) return undefined;
    if (node.nodeType === 3 || node.nodeType === 4) out += node.nodeValue ?? '';
  }
  return element ? out : undefined;
}

function xmlValue(
  dict: Element | null,
  key: string,
  type: string,
): Element | undefined {
  if (dict?.localName !== 'dict') return undefined;
  for (let node = dict.firstChild; node; node = node.nextSibling) {
    if (node.nodeType !== 1) continue;
    const element = node as Element;
    if (element.localName !== 'key' || scalarText(element) !== key) continue;
    let value = node.nextSibling;
    while (value && value.nodeType !== 1) value = value.nextSibling;
    const candidate = value as Element | null;
    return candidate?.localName === type ? candidate : undefined;
  }
  return undefined;
}

function xmlHtml(bytes: Buffer): Promise<string> | null {
  const xml = new TextDecoder(utf16Bom(bytes)).decode(bytes);
  const plist = parseXml(xml).documentElement;
  if (plist.localName !== 'plist') return null;
  const dict = childByLocalName(plist, 'dict');
  const main = xmlValue(dict, MAIN_RESOURCE, 'dict') ?? null;
  const mime = htmlMime(scalarText(xmlValue(main, RESOURCE_MIME, 'string')));
  if (!mime) return null;
  const data = scalarText(xmlValue(main, RESOURCE_DATA, 'data'));
  if (!data) return null;
  const encoding = scalarText(xmlValue(main, RESOURCE_ENCODING, 'string'));
  return decodePage(Buffer.from(data, 'base64'), mime, encoding);
}

export async function extractWebArchiveHtml(
  bytes: Uint8Array,
): Promise<string | null> {
  if (bytes.length > MAX_CLOUD_BINARY_BYTES)
    throw new Error('WebArchive exceeds the converter byte limit');
  const archive = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return archive.toString('latin1', 0, BINARY_HEADER.length) === BINARY_HEADER
    ? binaryHtml(archive)
    : xmlHtml(archive);
}
