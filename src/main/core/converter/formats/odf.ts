/** OpenDocument text and presentations share the same ZIP parts and XML namespaces. */
import { openZipParts } from './zip-parts';
import { attr, byLocalName, parseXml, textContent } from './xml';

const OFFICE_NS = 'urn:oasis:names:tc:opendocument:xmlns:office:1.0';
const DRAW_NS = 'urn:oasis:names:tc:opendocument:xmlns:drawing:1.0';
const TEXT_NS = 'urn:oasis:names:tc:opendocument:xmlns:text:1.0';
const PRESENTATION_NS =
  'urn:oasis:names:tc:opendocument:xmlns:presentation:1.0';

function block(el: Element): string | null {
  switch (el.localName) {
    case 'h': {
      const level = Number(attr(el, 'outline-level')) || 1;
      const t = textContent(el).trim();
      return t ? `${'#'.repeat(Math.min(level, 6))} ${t}` : null;
    }
    case 'p':
      return textContent(el).trim() || null;
    case 'list':
      return (
        byLocalName(el, 'list-item')
          .map((li) => {
            const t = [...byLocalName(li, 'p'), ...byLocalName(li, 'h')]
              .filter((p) => p.parentNode === li)
              .map((p) => textContent(p).trim())
              .filter(Boolean)
              .join(' ');
            return t ? `- ${t}` : '';
          })
          .filter(Boolean)
          .join('\n') || null
      );
    case 'table':
      return (
        byLocalName(el, 'table-row')
          .map((row) =>
            byLocalName(row, 'table-cell')
              .map((c) =>
                [...byLocalName(c, 'p'), ...byLocalName(c, 'h')]
                  .map((p) => textContent(p).trim())
                  .filter(Boolean)
                  .join(' '),
              )
              .join(' | '),
          )
          .filter((r) => r.replace(/[|\s]/g, ''))
          .join('\n') || null
      );
    case 'section':
    case 'index-body':
      return blocks(el).join('\n\n') || null;
    default:
      return null;
  }
}

function blocks(parent: Element): string[] {
  const out: string[] = [];
  for (let c = parent.firstChild; c; c = c.nextSibling)
    if (c.nodeType === 1) {
      const b = block(c as Element);
      if (b) out.push(b);
    }
  return out;
}

function slideParagraphs(el: Element, body: string[], notes: string[]): void {
  if (
    el.namespaceURI === TEXT_NS &&
    (el.localName === 'p' || el.localName === 'h')
  ) {
    const text = textContent(el).trim();
    if (text) body.push(text);
    return;
  }
  const target =
    el.namespaceURI === PRESENTATION_NS && el.localName === 'notes'
      ? notes
      : body;
  for (let c = el.firstChild; c; c = c.nextSibling)
    if (c.nodeType === 1) slideParagraphs(c as Element, target, notes);
}

export async function odfToMarkdown(
  bytes: Uint8Array,
  kind: 'text' | 'presentation',
): Promise<string> {
  const parts = await openZipParts(bytes);
  const content = await parts.text('content.xml');
  if (!content) throw new Error('OpenDocument has no content.xml');
  const out: string[] = [];
  const meta = await parts.text('meta.xml');
  const title = meta ? byLocalName(parseXml(meta), 'title')[0] : undefined;
  if (title && textContent(title).trim())
    out.push(`# ${textContent(title).trim()}`);
  const root = parseXml(content)
    .getElementsByTagNameNS(OFFICE_NS, 'body')
    .item(0);
  const body = root?.getElementsByTagNameNS(OFFICE_NS, kind).item(0);
  if (body && kind === 'text') out.push(...blocks(body));
  if (body && kind === 'presentation') {
    const slides = Array.from(
      body.getElementsByTagNameNS(DRAW_NS, 'page'),
    ).filter((page) => page.parentNode === body);
    slides.forEach((slide, index) => {
      const paragraphs: string[] = [];
      const notes: string[] = [];
      slideParagraphs(slide, paragraphs, notes);
      out.push(`## Slide ${index + 1}`);
      if (paragraphs.length) out.push(paragraphs.join('\n'));
      if (notes.length) out.push('### Notes', notes.join('\n'));
    });
  }
  return out.join('\n\n');
}
