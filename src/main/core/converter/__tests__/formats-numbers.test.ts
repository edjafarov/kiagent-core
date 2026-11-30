/** @jest-environment node */
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';

import JSZip from 'jszip';

import { parse } from '../parsers';

const nativeIndex = fs.readFileSync(
  path.join(__dirname, 'fixtures', 'formats', 'orchard-index.numbers'),
);
const mime = 'application/vnd.apple.numbers';

function expectOrchard(markdown: string | null): void {
  expect(markdown).toContain('## Inventory');
  expect(markdown).toContain('| Café pears | 7 | 3.5 | 24.5 |');
  expect(markdown).toContain('## Notes');
  expect(markdown).toContain('| ORCHARD | 1 |');
}

it('extracts two sheets and cached values from a native Numbers workbook', async () => {
  expectOrchard(await parse(nativeIndex, 'application/zip', 'Orchard.NUMBERS'));
});

it('passes only a newly written index to the spreadsheet reader', async () => {
  const loadOriginal = jest.spyOn(JSZip, 'loadAsync');
  try {
    expectOrchard(await parse(nativeIndex, mime));
    expect(loadOriginal).not.toHaveBeenCalled();
  } finally {
    loadOriginal.mockRestore();
  }
});

it('extracts a modern Index.zip wrapper by Numbers MIME alone', async () => {
  const wrapped = await new JSZip()
    .file('Index.zip', nativeIndex)
    .generateAsync({ type: 'nodebuffer' });
  expectOrchard(await parse(wrapped, mime));
});

it('enforces the entry limit inside a wrapped Numbers index', async () => {
  const inner = await JSZip.loadAsync(nativeIndex);
  for (let i = 0; i < 4096; i += 1) inner.file(`extra-${i}`, '');
  const wrapped = await new JSZip()
    .file('Index.zip', await inner.generateAsync({ type: 'nodebuffer' }))
    .generateAsync({ type: 'nodebuffer' });
  await expect(parse(wrapped, mime)).rejects.toThrow(/entry limit/);
});

it('checks ZIP inflation inside the wrapped index', async () => {
  const inner = await JSZip.loadAsync(nativeIndex);
  const chunk = Buffer.alloc(1024 * 1024);
  inner.file(
    'extra-data',
    Readable.from(
      (function* blocks() {
        for (let i = 0; i < 201; i += 1) yield chunk;
      })(),
    ),
    { compression: 'DEFLATE' },
  );
  const wrapped = await new JSZip()
    .file(
      'Index.zip',
      await inner.generateAsync({ type: 'nodebuffer', streamFiles: true }),
    )
    .generateAsync({ type: 'nodebuffer' });
  await expect(parse(wrapped, mime)).rejects.toThrow(/inflate budget/);
}, 15_000);

it('rejects legacy iWork and repeated index wrappers', async () => {
  const nested = new JSZip().file('Index.zip', nativeIndex);
  const files = await Promise.all([
    new JSZip()
      .file('index.xml', '<document/>')
      .generateAsync({ type: 'nodebuffer' }),
    new JSZip()
      .file('Index.zip', await nested.generateAsync({ type: 'nodebuffer' }))
      .generateAsync({ type: 'nodebuffer' }),
  ]);
  await Promise.all(
    files.map((bytes) =>
      expect(parse(bytes, mime)).rejects.toThrow(/unsupported Numbers/i),
    ),
  );
});
