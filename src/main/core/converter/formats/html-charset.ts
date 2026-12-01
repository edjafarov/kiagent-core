import { TextDecoder } from 'node:util';

/** Decode the declared charset of an archived HTML page. */
export async function decodeHtmlCharset(
  html: Buffer,
  charset?: string,
): Promise<string> {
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
