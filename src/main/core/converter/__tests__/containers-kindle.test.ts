/** @jest-environment node */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decideFileIndexing, newlyAdmitted } from '@shared/file-indexability';
import { containerOf } from '@main/sources/local-folder/scanner';
import { expandPage } from '../containers';
import { DEFAULT_EXPAND_BUDGET, type ChildItem } from '../containers/types';

const clip = (book: string, body: string) =>
  [
    book,
    '- Your Highlight at location 42 | Added on Monday',
    '',
    body,
    '==========',
    '',
  ].join('\r\n');

it('expands only the Kindle filename as a local container, including on upgrade', () => {
  const filename = '/reader/documents/MY CLIPPINGS.TXT';
  expect(containerOf(filename)).toBe('kindle');
  expect(containerOf('/reader/notes.txt')).toBeNull();
  const candidate = {
    profile: 'local-folder' as const,
    filename,
    mime: 'text/plain',
  };
  expect(newlyAdmitted(candidate, 7)).toBe(true);
  expect(newlyAdmitted({ ...candidate, filename: 'notes.txt' }, 7)).toBe(false);
  expect(
    decideFileIndexing({ ...candidate, profile: 'cloud-drive' }),
  ).toMatchObject({ pipeline: 'converter' });
});

it('groups noncontiguous clippings, keeps their metadata and order, and resumes without repeats', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kia-kindle-'));
  const file = path.join(dir, 'My Clippings.txt');
  const collect = async (items: number, bytes: number, ms: number) => {
    const all: ChildItem[] = [];
    let resume: unknown = null;
    for (let page = 0; page < 80; page++) {
      const result = await expandPage(file, 'kindle', resume, {
        items,
        bytes,
        ms,
      });
      all.push(...result.items);
      if (!result.resume) return { all, summary: result.summary };
      resume = JSON.parse(JSON.stringify(result.resume));
    }
    throw new Error('pager did not finish');
  };
  try {
    fs.writeFileSync(
      file,
      `\uFEFF${clip('Zed (Z)', 'First\nline')}${clip(
        'Alpha (A)',
        'Middle',
      )}${clip('Zed (Z)', 'Final')}`,
    );
    const { all, summary } = await collect(1, 10, 0);
    expect(summary).toContain('2 books');
    expect(all.map((b) => b.title).sort()).toEqual(['Alpha (A)', 'Zed (Z)']);
    const zed = all.find((b) => b.title === 'Zed (Z)')!;
    expect(zed).toMatchObject({ type: 'note', metadata: { clippings: 2 } });
    expect(zed.markdown).toContain('location 42 | Added on Monday');
    expect(zed.markdown).toMatch(/First\nline[\s\S]+Final/);
    expect(zed.markdown).not.toMatch(/Middle|==========/);
    const firstKey = zed.key;
    fs.writeFileSync(file, clip('Zed (Z)', 'Revised'));
    expect((await collect(5, 1000, 20000)).all[0]).toMatchObject({
      key: firstKey,
      title: 'Zed (Z)',
    });
    fs.writeFileSync(file, 'Personal notes without Kindle records.');
    const plain = await expandPage(file, 'kindle', null, DEFAULT_EXPAND_BUDGET);
    expect(plain).toMatchObject({
      items: [],
      resume: null,
      summary: 'Personal notes without Kindle records.',
    });
    fs.writeFileSync(file, Buffer.from('binary\0content'));
    await expect(
      expandPage(file, 'kindle', null, DEFAULT_EXPAND_BUDGET),
    ).resolves.toMatchObject({ items: [], resume: null, rejected: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
