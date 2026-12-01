import test from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const sdkRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
// Import from the BUILT root entrypoint (`dist/index.js`), not `src` — this
// is the test that matters most in the SDK: contracts.ts and
// source-errors.ts are types and error classes, so nothing else proves the
// generated copy of file-indexability.ts ships working RUNTIME code.
const sdk = await import(join(sdkRoot, 'dist', 'index.js'));
const { decideFileIndexing } = sdk;

test('cloud mp3 is cloud-media', () => {
  assert.deepEqual(
    decideFileIndexing({
      profile: 'cloud-drive',
      filename: 'song.mp3',
      mime: 'audio/mpeg',
      sizeBytes: 100,
    }),
    { kind: 'ignore', reason: 'cloud-media' },
  );
});

test('local mp3 is audio', () => {
  assert.deepEqual(
    decideFileIndexing({
      profile: 'local-folder',
      filename: 'meeting.mp3',
      mime: 'audio/mpeg',
      sizeBytes: 100,
      path: '/d/meeting.mp3',
    }),
    { kind: 'index', pipeline: 'audio', bytes: 'eager' },
  );
});

test('zip is archive', () => {
  assert.deepEqual(
    decideFileIndexing({
      profile: 'cloud-drive',
      filename: 'backup.zip',
      mime: 'application/zip',
      sizeBytes: 1,
    }),
    { kind: 'ignore', reason: 'archive' },
  );
});

test('a 30 MiB local pdf is a deferred converter row', () => {
  assert.deepEqual(
    decideFileIndexing({
      profile: 'local-folder',
      filename: 'big.pdf',
      mime: 'application/pdf',
      sizeBytes: 30 * 1024 * 1024,
      path: '/d/big.pdf',
    }),
    { kind: 'index', pipeline: 'converter', bytes: 'deferred' },
  );
});

test('exports the bytes-aware policy', () => {
  assert.equal(sdk.FILE_POLICY_VERSION, 12);
  assert.equal(sdk.MAX_FETCH_BYTES, 100 * 1024 * 1024);
  assert.deepEqual(
    sdk.decideFileIndexing({
      profile: 'cloud-drive',
      filename: 'a.pdf',
      mime: 'application/pdf',
      sizeBytes: 60 * 1024 * 1024,
    }),
    { kind: 'index', pipeline: 'converter', bytes: 'deferred' },
  );
});

test('cloud converts Office, e-book and RTF files', () => {
  for (const [filename, mime] of [
    ['deck.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    ['notes.odt', 'application/vnd.oasis.opendocument.text'],
    ['slides.odp', 'application/vnd.oasis.opendocument.presentation'],
    ['notebook.ipynb', 'application/x-ipynb+json'],
    ['sheet.ods', 'application/vnd.oasis.opendocument.spreadsheet'],
    ['book.epub', 'application/epub+zip'],
    ['old.doc', 'application/msword'],
    ['memo.rtf', 'application/rtf'],
    ['old.xls', 'application/vnd.ms-excel'],
  ]) {
    assert.deepEqual(
      decideFileIndexing({ profile: 'cloud-drive', filename, mime, sizeBytes: 1000 }),
      { kind: 'index', pipeline: 'converter', bytes: 'eager' },
      filename,
    );
  }
});

test('cloud rescues the new formats by extension under a generic MIME', () => {
  for (const filename of ['deck.pptx', 'notes.odt', 'sheet.ods', 'book.epub', 'old.doc', 'memo.rtf']) {
    assert.deepEqual(
      decideFileIndexing({
        profile: 'cloud-drive',
        filename,
        mime: 'application/octet-stream',
        sizeBytes: 1000,
      }),
      { kind: 'index', pipeline: 'converter', bytes: 'eager' },
      filename,
    );
  }
});

test('subtitles and mail archives stay local-only', () => {
  for (const [filename, mime] of [
    ['talk.srt', 'application/x-subrip'],
    ['talk.vtt', 'text/vtt'],
    ['mail.mbox', 'application/mbox'],
  ]) {
    assert.equal(
      decideFileIndexing({ profile: 'cloud-drive', filename, mime, sizeBytes: 1000 }).kind,
      'ignore',
      filename,
    );
  }
});

test('admits MHTML within the existing local and cloud document byte limits', () => {
  for (const [profile, filename, mime, maxBytes] of [
    ['local-folder', 'page.mht', 'multipart/related', sdk.MAX_LOCAL_BINARY_BYTES],
    [
      'cloud-drive',
      'page.mhtml',
      'application/octet-stream',
      sdk.MAX_CLOUD_BINARY_BYTES,
    ],
  ]) {
    const file = { profile, filename, mime, sizeBytes: maxBytes };
    assert.deepEqual(decideFileIndexing(file), {
      kind: 'index',
      pipeline: 'converter',
      bytes: 'eager',
    });
    assert.deepEqual(decideFileIndexing({ ...file, sizeBytes: maxBytes + 1 }), {
      kind: 'index',
      pipeline: 'converter',
      bytes: 'none',
    });
  }
});

test('admits Safari WebArchives within the existing document byte limits', () => {
  for (const [profile, filename, mime, maxBytes] of [
    ['local-folder', 'page.webarchive', 'application/x-webarchive', sdk.MAX_LOCAL_BINARY_BYTES],
    ['local-folder', 'page.webarchive', 'application/octet-stream', sdk.MAX_LOCAL_BINARY_BYTES],
    ['cloud-drive', 'page.webarchive', 'application/octet-stream', sdk.MAX_CLOUD_BINARY_BYTES],
    ['cloud-drive', 'page.webarchive', 'application/xml', sdk.MAX_CLOUD_BINARY_BYTES],
    ['cloud-drive', 'page', 'application/x-webarchive', sdk.MAX_CLOUD_BINARY_BYTES],
  ]) {
    const file = { profile, filename, mime, sizeBytes: maxBytes };
    assert.deepEqual(decideFileIndexing(file), {
      kind: 'index',
      pipeline: 'converter',
      bytes: 'eager',
    });
    assert.deepEqual(decideFileIndexing({ ...file, sizeBytes: maxBytes + 1 }), {
      kind: 'index',
      pipeline: 'converter',
      bytes: 'none',
    });
    assert.equal(sdk.newlyAdmitted(file, 9), true);
    assert.equal(sdk.newlyAdmitted(file, sdk.FILE_POLICY_VERSION), false);
  }
});

test('opaque Maildir delivery names route to email only with a local layout match', () => {
  const file = {
    profile: 'local-folder',
    filename: 'delivered.zip',
    mime: 'message/rfc822',
    path: '/Maildir/new/delivered.zip',
    sizeBytes: 120,
    maildir: true,
  };
  assert.deepEqual(decideFileIndexing(file), {
    kind: 'index',
    pipeline: 'converter',
    bytes: 'eager',
  });
  assert.deepEqual(decideFileIndexing({ ...file, profile: 'cloud-drive' }), {
    kind: 'ignore',
    reason: 'archive',
  });
  assert.equal(sdk.newlyAdmitted(file, 10), true);
  assert.equal(sdk.newlyAdmitted(file, 11), false);
});

test('admits flat Numbers workbooks including generic ZIP MIME', () => {
  for (const [profile, filename, mime, maxBytes] of [
    ['local-folder', 'orchard.NUMBERS', 'application/zip', sdk.MAX_LOCAL_BINARY_BYTES],
    ['cloud-drive', 'orchard.numbers', 'application/octet-stream', sdk.MAX_CLOUD_BINARY_BYTES],
    ['cloud-drive', 'orchard', 'application/vnd.apple.numbers', sdk.MAX_CLOUD_BINARY_BYTES],
  ]) {
    const file = { profile, filename, mime, sizeBytes: maxBytes };
    assert.deepEqual(decideFileIndexing(file), {
      kind: 'index',
      pipeline: 'converter',
      bytes: 'eager',
    });
    assert.deepEqual(decideFileIndexing({ ...file, sizeBytes: maxBytes + 1 }), {
      kind: 'index',
      pipeline: 'converter',
      bytes: 'none',
    });
    assert.equal(sdk.newlyAdmitted(file, 11), true);
    assert.equal(sdk.newlyAdmitted(file, 12), false);
  }
});

test('recovers MIME-only converter files from the version before admission', () => {
  for (const [mime, version] of [
    ['multipart/related; boundary=example', 9],
    ['application/x-webarchive', 10],
    ['application/vnd.apple.numbers', 12],
  ]) {
    const file = { profile: 'cloud-drive', filename: 'Export', mime, sizeBytes: 100 };
    assert.equal(sdk.newlyAdmitted(file, version - 1), true);
    assert.equal(sdk.newlyAdmitted(file, version), false);
    assert.equal(sdk.newlyAdmitted(file, sdk.FILE_POLICY_VERSION), false);
  }
});
