/** @jest-environment node */
import fs from 'node:fs';
import path from 'node:path';

import { MAX_CLOUD_BINARY_BYTES } from '@shared/file-indexability';

import { createInlineConverter } from '../converter';
import { MAX_MARKDOWN_CHARS, parse } from '../parsers';

const fixture = fs.readFileSync(
  path.join(__dirname, 'fixtures', 'formats', 'reading.webarchive'),
);
const mime = 'application/x-webarchive';

function xmlArchive(mainResource: string): Buffer {
  const auxiliaryPage =
    '<dict><key>WebResourceMIMEType</key><string>text/html</string>' +
    '<key>WebResourceData</key><data>PH A+QXV4aWxpYXJ5PC9wPg==</data></dict>';
  return Buffer.from(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>WebSubframeArchives</key>
  <array><dict><key>WebMainResource</key>${auxiliaryPage}</dict></array>
  <key>WebSubresources</key><array>${auxiliaryPage}</array>
  ${mainResource}
</dict></plist>`);
}

it('extracts the primary HTML from a native WebKit binary archive', async () => {
  expect(
    await parse(fixture, 'application/octet-stream', 'reading.WEBARCHIVE'),
  ).toBe('# Reading Room\n\nCafé notes.');
});

it('decodes XML plist data with the declared encoding and ignores nested pages', async () => {
  const data = Buffer.concat([
    Buffer.from('<h1>Caf'),
    Buffer.from([0xe9]),
    Buffer.from('</h1><p>Price: <b>'),
    Buffer.from([0x80]),
    Buffer.from('5</b>.</p>'),
  ]).toString('base64');
  const archive = xmlArchive(`<key>WebMainResource</key><dict>
  <key>WebResourceTextEncodingName</key><string>windows-1252</string>
  <key>WebResourceData</key><data>${data.slice(0, 20)}
    ${data.slice(20)}</data>
  <key>WebResourceMIMEType</key><string>text/html</string>
</dict>`);
  expect(await parse(archive, mime)).toBe('# Café\n\nPrice: **€5**.');
});

it.each([
  '',
  '<key>WebMainResource</key><dict><key>WebResourceMIMEType</key>' +
    '<string>image/png</string><key>WebResourceData</key>' +
    '<data>PH A+UHJpbWFyeTwvcD4=</data></dict>',
])(
  'returns no text when the main HTML is unavailable (%#)',
  async (resource) => {
    expect(await parse(xmlArchive(resource), mime)).toBeNull();
  },
);

it('rejects a truncated binary property list', async () => {
  await expect(parse(fixture.subarray(0, 35), mime)).rejects.toThrow();
});

it('rejects direct input above the document byte limit', async () => {
  const oversized = Buffer.alloc(MAX_CLOUD_BINARY_BYTES + 1);
  await expect(parse(oversized, mime)).rejects.toThrow(/byte limit/);
});

it('applies the converter markdown cap to the primary page', async () => {
  const html = `<p>${'a'.repeat(MAX_MARKDOWN_CHARS + 1)}</p>`;
  const archive = xmlArchive(`<key>WebMainResource</key><dict>
  <key>WebResourceMIMEType</key><string>text/html</string>
  <key>WebResourceData</key><data>${Buffer.from(html).toString('base64')}</data>
</dict>`);
  const result = await createInlineConverter().parseDetailed(archive, mime);
  expect(result.markdown?.slice(0, 20)).toBe('a'.repeat(20));
  expect(result.markdown?.endsWith('\n\n[truncated]')).toBe(true);
  expect(result.markdown?.length).toBe(
    MAX_MARKDOWN_CHARS + '\n\n[truncated]'.length,
  );
});
