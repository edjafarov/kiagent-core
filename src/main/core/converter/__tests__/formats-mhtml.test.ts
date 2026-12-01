/** @jest-environment node */
import fs from 'node:fs';
import path from 'node:path';

import { parse } from '../parsers';

const fixture = fs.readFileSync(
  path.join(__dirname, 'fixtures', 'formats', 'start-root.mhtml'),
);

it('decodes the HTML part named by start without indexing embedded resources', async () => {
  expect(await parse(fixture, 'message/rfc822', 'saved.MHTML')).toBe(
    '# Café\n\nPrice: **€5**.',
  );
});

it('uses the first part as the root when start is absent', async () => {
  const archive = [
    'Content-Type: multipart/related; boundary=archive; type="text/html"',
    '',
    '--archive',
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('<h1>Crème brûlée</h1>').toString('base64'),
    '--archive',
    'Content-Type: text/html',
    '',
    '<h1>Resource</h1>',
    '--archive--',
    '',
  ].join('\r\n');
  expect(
    await parse(Buffer.from(archive), 'application/octet-stream', 'saved.mht'),
  ).toBe('# Crème brûlée');
});

it('returns no text when the named root is missing', async () => {
  const archive = fixture
    .toString()
    .replace('start="<root@archive>"', 'start="<missing@archive>"');
  expect(
    await parse(Buffer.from(archive), 'multipart/related', 'saved.mht'),
  ).toBeNull();
});

it('bounds direct MHTML parsing by the document byte limit', async () => {
  const oversized = Buffer.alloc(25 * 1024 * 1024 + 1);
  await expect(
    parse(oversized, 'multipart/related', 'oversized.mhtml'),
  ).rejects.toThrow('MHTML exceeds the converter byte limit');
});

it('preserves words across a large root HTML part', async () => {
  const longText = 'a'.repeat(70 * 1024);
  const archive = [
    'Content-Type: multipart/related; boundary=archive',
    '',
    '--archive',
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    `<p>${longText}</p>`,
    '<p>Text at the end of the page.</p>',
    '--archive--',
    '',
  ].join('\r\n');
  expect(await parse(Buffer.from(archive), 'multipart/related')).toBe(
    `${longText}\n\nText at the end of the page.`,
  );
});

it.each([
  ['IBM850', 'Caf=82', '# Café'],
  ['ISO-2022-JP', '=1B$BF|K\\=1B(B', '# 日本'],
  ['unrecognized', 'Caf=C3=A9', '# Café'],
])(
  'decodes an HTML part with the MIME charset %s',
  async (charset, text, expected) => {
    const archive = [
      'Content-Type: multipart/related; boundary=archive',
      '',
      '--archive',
      `Content-Type: text/html; charset=${charset}`,
      'Content-Transfer-Encoding: quoted-printable',
      '',
      `<h1>${text}</h1>`,
      '--archive--',
      '',
    ].join('\r\n');
    expect(await parse(Buffer.from(archive), 'multipart/related')).toBe(
      expected,
    );
  },
);

it('takes the last HTML alternative from the named root part', async () => {
  const archive = [
    'Content-Type: multipart/related; boundary=archive;',
    ' type="multipart/alternative"; start="<root@archive>"',
    '',
    '--archive',
    'Content-Type: text/html',
    '',
    '<h1>Other page before the root</h1>',
    '--archive',
    'Content-Type: multipart/alternative; boundary=alternatives',
    'Content-ID: <root@archive>',
    '',
    '--alternatives',
    'Content-Type: text/plain',
    '',
    'Plain text alternative',
    '--alternatives',
    'Content-Type: text/html',
    '',
    '<h1>Less preferred HTML alternative</h1>',
    '--alternatives',
    'Content-Type: text/html',
    '',
    '<h1>Preferred HTML alternative</h1>',
    '--alternatives--',
    '--archive',
    'Content-Type: text/html',
    '',
    '<h1>Other page after the root</h1>',
    '--archive--',
    '',
  ].join('\r\n');
  expect(await parse(Buffer.from(archive), 'multipart/related')).toBe(
    '# Preferred HTML alternative',
  );
});

it.each([
  ['opening delimiter', '--archive \t', '--archive'],
  ['separator', '--archive', '--archive \t'],
])('accepts transport padding on the %s', async (_, opening, separator) => {
  const archive = [
    'Content-Type: multipart/related; boundary=archive',
    '',
    opening,
    'Content-Type: text/html; charset=UTF-8',
    '',
    '<h1>Root page</h1><pre><code>First line.\r\n--ordinary-line \t\r\nKeep this line.</code></pre>',
    separator,
    'Content-Type: text/html',
    '',
    '<h1>Embedded HTML resource</h1>',
    '--archive--',
    '',
  ].join('\r\n');
  expect(await parse(Buffer.from(archive), 'multipart/related')).toBe(
    '# Root page\n\n```\nFirst line.\n--ordinary-line \t\nKeep this line.\n```',
  );
});

it('separates the root HTML from the epilogue at a padded closing delimiter', async () => {
  const archive = [
    'Content-Type: multipart/related; boundary=archive',
    '',
    '--archive',
    'Content-Type: text/html',
    '',
    '<h1>Root page</h1>',
    '--archive-- \t',
    '<h1>Epilogue</h1>',
    '',
  ].join('\r\n');
  expect(await parse(Buffer.from(archive), 'multipart/related')).toBe(
    '# Root page',
  );
});
