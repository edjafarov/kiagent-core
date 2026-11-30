/** @jest-environment node */
import JSZip from 'jszip';
import { decideFileIndexing, newlyAdmitted } from '@shared/file-indexability';
import { localCandidate } from '@main/sources/local-folder/ingestible';
import { parse } from '../parsers';
import { epubBytes, odsBytes, odtBytes } from './office-fixtures';

describe('odt', () => {
  it('headings, paragraphs, lists and tables, with the meta title first', async () => {
    const body =
      '<text:h text:outline-level="1">Contract</text:h>' +
      '<text:p>The term is <text:span>two</text:span> years.</text:p>' +
      '<text:list><text:list-item><text:p>Clause A</text:p></text:list-item><text:list-item><text:p>Clause B</text:p></text:list-item></text:list>' +
      '<table:table><table:table-row><table:table-cell><text:p>Fee</text:p></table:table-cell><table:table-cell><text:p>100 EUR</text:p></table:table-cell></table:table-row></table:table>';
    const md = await parse(
      await odtBytes(body, 'Mietvertrag'),
      'application/vnd.oasis.opendocument.text',
      'a.odt',
    );
    expect(md).toBe(
      [
        '# Mietvertrag',
        '# Contract',
        'The term is two years.',
        '- Clause A\n- Clause B',
        'Fee | 100 EUR',
      ].join('\n\n'),
    );
  });
});

it('odt table cells with several paragraphs keep a space between them', async () => {
  const md = await parse(
    await odtBytes(
      '<table:table><table:table-row><table:table-cell><text:p>First para</text:p><text:p>Second para</text:p></table:table-cell></table:table-row></table:table>',
    ),
    'application/vnd.oasis.opendocument.text',
    'a.odt',
  );
  expect(md).toBe('First para Second para');
});

describe('odp', () => {
  const mime = 'application/vnd.oasis.opendocument.presentation';
  it('renders only slides from the presentation body, in order, with notes and ODF spacing', async () => {
    const zip = new JSZip();
    zip.file(
      'content.xml',
      `<o:document-content
      xmlns:o="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
      xmlns:d="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"
      xmlns:t="urn:oasis:names:tc:opendocument:xmlns:text:1.0"
      xmlns:p="urn:oasis:names:tc:opendocument:xmlns:presentation:1.0">
      <o:automatic-styles><d:page><t:p>Template</t:p></d:page></o:automatic-styles>
      <o:body><o:presentation>
        <d:page><d:frame><d:text-box><t:h>Sales</t:h><t:p>Q1<t:s/>report</t:p></d:text-box></d:frame>
          <p:notes><d:frame><t:p>Speak slowly</t:p></d:frame></p:notes></d:page>
        <d:page/><d:page><d:frame><t:p>Last slide</t:p></d:frame></d:page>
      </o:presentation></o:body></o:document-content>`,
    );
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const md =
      '## Slide 1\n\nSales\nQ1 report\n\n### Notes\n\nSpeak slowly\n\n## Slide 2\n\n## Slide 3\n\nLast slide';
    await expect(parse(bytes, mime)).resolves.toBe(md);
    await expect(
      parse(bytes, 'application/octet-stream', 'DECK.ODP'),
    ).resolves.toBe(md);
  });
  it('routes local and cloud decks and recovers existing local files', () => {
    const local = localCandidate('/slides/a.odp', 100);
    const expected = { kind: 'index', pipeline: 'converter', bytes: 'eager' };
    expect(decideFileIndexing(local)).toEqual(expected);
    expect(newlyAdmitted(local, 6)).toBe(true);
    expect(newlyAdmitted(local, 7)).toBe(false);
    for (const cloudMime of [mime, 'application/octet-stream'])
      expect(
        decideFileIndexing({
          profile: 'cloud-drive',
          filename: 'deck.odp',
          mime: cloudMime,
        }),
      ).toEqual(expected);
  });
});

describe('ods', () => {
  it('goes through the spreadsheet path', async () => {
    const md = await parse(
      await odsBytes([
        ['Item', 'Cost'],
        ['Rent', '900'],
      ]),
      'application/vnd.oasis.opendocument.spreadsheet',
      'budget.ods',
    );
    expect(md).toContain('## Budget');
    expect(md).toContain('| Rent | 900 |');
  });
});

describe('epub', () => {
  it('reads metadata and chapters in spine order from an OPF in a subdirectory', async () => {
    const md = await parse(
      await epubBytes({
        opfDir: 'OEBPS',
        title: 'Der Prozess',
        author: 'Franz Kafka',
        chapters: [
          {
            href: 'text/ch%201.xhtml',
            html: '<html><body><h1>Verhaftung</h1><p>Jemand musste Josef K. verleumdet haben.</p></body></html>',
          },
          {
            href: 'text/ch2.xhtml',
            html: '<html><body><h1>Gespräch</h1><p>K. war telefonisch verständigt.</p></body></html>',
          },
        ],
      }),
      'application/epub+zip',
      'kafka.epub',
    );
    expect(md!.startsWith('# Der Prozess\n\n**Author:** Franz Kafka')).toBe(
      true,
    );
    expect(md!.indexOf('Verhaftung')).toBeLessThan(md!.indexOf('Gespräch'));
    expect(md).toContain('Jemand musste Josef K. verleumdet haben.');
  });

  it('chapter <head>, <title> and <style> text never reaches the markdown', async () => {
    const md = await parse(
      await epubBytes({
        opfDir: '',
        chapters: [
          {
            href: 'c.xhtml',
            html: '<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>HeadTitle</title><style>p{color:red}</style></head><body><p>Body</p></body></html>',
          },
        ],
      }),
      'application/epub+zip',
      'x.epub',
    );
    expect(md).toBe('Body');
  });

  it('an epub without container.xml throws', async () => {
    const z = new JSZip();
    z.file('mimetype', 'application/epub+zip');
    await expect(
      parse(
        await z.generateAsync({ type: 'uint8array' }),
        'application/epub+zip',
        'x.epub',
      ),
    ).rejects.toThrow('epub');
  });
});
