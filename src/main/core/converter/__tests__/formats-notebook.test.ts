/** @jest-environment node */
import { decideFileIndexing, newlyAdmitted } from '@shared/file-indexability';
import { localCandidate } from '@main/sources/local-folder/ingestible';
import { parse } from '../parsers';

const mime = 'application/x-ipynb+json';
const bytes = (data: unknown) => Buffer.from(JSON.stringify(data));

it('indexes markdown and code in order and omits outputs, raw cells and attachments', async () => {
  const notebook = {
    cells: [
      {
        cell_type: 'markdown',
        source: ['# Intro\n', 'First'],
        attachments: { image: 'secret' },
      },
      {
        cell_type: 'code',
        source: ['if ready:\n', '    run()\n'],
        outputs: [{ data: { 'image/png': 'base64' } }],
      },
      { cell_type: 'raw', source: 'ignored' },
      { cell_type: 'markdown', source: 'Last.' },
    ],
  };
  const md = '# Intro\nFirst\n\n    if ready:\n        run()\n\nLast.';
  await expect(parse(bytes(notebook), mime)).resolves.toBe(md);
  await expect(
    parse(bytes(notebook), 'application/vnd.google.colaboratory'),
  ).resolves.toBe(md);
  await expect(
    parse(bytes(notebook), 'application/json', 'Analysis.IPYNB'),
  ).resolves.toBe(md);
});

it('reads code input from legacy worksheets in order', async () => {
  await expect(
    parse(
      bytes({
        worksheets: [
          { cells: [{ cell_type: 'code', input: 'first()' }] },
          { cells: [{ cell_type: 'markdown', source: ['Second'] }] },
        ],
      }),
      mime,
    ),
  ).resolves.toBe('    first()\n\nSecond');
});

it('handles empty notebooks and rejects invalid input without indexing raw JSON', async () => {
  await expect(parse(bytes({ cells: [] }), mime)).resolves.toBeNull();
  await expect(parse(Buffer.from('{'), mime)).rejects.toThrow();
  await expect(parse(bytes({ metadata: {} }), mime)).rejects.toThrow();
});

it('admits local and cloud notebooks under the converter policy and recovers old cursors', () => {
  const local = localCandidate('/books/Work.IPYNB', 1200);
  const expected = { kind: 'index', pipeline: 'converter', bytes: 'eager' };
  expect(decideFileIndexing(local)).toEqual(expected);
  expect(newlyAdmitted(local, 5)).toBe(true);
  expect(newlyAdmitted(local, 6)).toBe(false);
  for (const providerMime of [
    mime,
    'application/vnd.google.colaboratory',
    'application/json',
    'application/octet-stream',
  ]) {
    expect(
      decideFileIndexing({
        profile: 'cloud-drive',
        filename: 'Work.ipynb',
        mime: providerMime,
      }),
    ).toEqual(expected);
  }
  expect(
    decideFileIndexing({
      profile: 'cloud-drive',
      filename: 'data.json',
      mime: 'application/json',
    }).kind,
  ).toBe('ignore');
});
