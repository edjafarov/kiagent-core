import {
  decideFileIndexing,
  MAX_CLOUD_BINARY_BYTES,
  MAX_CLOUD_IMAGE_BYTES,
  MAX_LOCAL_AUDIO_BYTES,
  MAX_LOCAL_BINARY_BYTES,
  MAX_LOCAL_TEXT_BYTES,
  MAX_FETCH_BYTES,
  newlyAdmitted,
  FILE_POLICY_VERSION,
} from '../file-indexability';

type Case = [
  string,
  Parameters<typeof decideFileIndexing>[0],
  ReturnType<typeof decideFileIndexing>,
];

const cases: Case[] = [
  [
    'cloud text',
    {
      profile: 'cloud-drive',
      filename: 'a.txt',
      mime: 'text/plain',
      sizeBytes: 10,
    },
    { kind: 'index', pipeline: 'converter', bytes: 'eager' },
  ],
  [
    'cloud pdf at cap',
    {
      profile: 'cloud-drive',
      filename: 'a.pdf',
      mime: 'application/pdf',
      sizeBytes: MAX_CLOUD_BINARY_BYTES,
    },
    { kind: 'index', pipeline: 'converter', bytes: 'eager' },
  ],
  [
    'cloud pdf over cap',
    {
      profile: 'cloud-drive',
      filename: 'a.pdf',
      mime: 'application/pdf',
      sizeBytes: MAX_CLOUD_BINARY_BYTES + 1,
    },
    { kind: 'index', pipeline: 'converter', bytes: 'deferred' },
  ],
  [
    'cloud image at cap',
    {
      profile: 'cloud-drive',
      filename: 'a.png',
      mime: 'image/png',
      sizeBytes: MAX_CLOUD_IMAGE_BYTES,
    },
    { kind: 'index', pipeline: 'vision', bytes: 'eager' },
  ],
  [
    'cloud image over cap',
    {
      profile: 'cloud-drive',
      filename: 'a.png',
      mime: 'image/png',
      sizeBytes: MAX_CLOUD_IMAGE_BYTES + 1,
    },
    { kind: 'ignore', reason: 'too-large' },
  ],
  [
    'cloud audio',
    {
      profile: 'cloud-drive',
      filename: 'song.mp3',
      mime: 'audio/mpeg',
      sizeBytes: 100,
    },
    { kind: 'ignore', reason: 'cloud-media' },
  ],
  [
    'cloud audio mime beats txt suffix',
    {
      profile: 'cloud-drive',
      filename: 'song.txt',
      mime: 'audio/mpeg',
      sizeBytes: 100,
    },
    { kind: 'ignore', reason: 'cloud-media' },
  ],
  [
    'cloud video',
    {
      profile: 'cloud-drive',
      filename: 'movie.mp4',
      mime: 'video/mp4',
      sizeBytes: 100,
    },
    { kind: 'ignore', reason: 'cloud-media' },
  ],
  [
    'cloud archive by extension',
    {
      profile: 'cloud-drive',
      filename: 'BACKUP.ZIP',
      mime: 'application/octet-stream',
      sizeBytes: 1,
    },
    { kind: 'ignore', reason: 'archive' },
  ],
  [
    'cloud archive by mime',
    {
      profile: 'cloud-drive',
      filename: 'payload.bin',
      mime: 'application/x-7z-compressed',
      sizeBytes: 1,
    },
    { kind: 'ignore', reason: 'archive' },
  ],
  [
    'cloud unknown',
    {
      profile: 'cloud-drive',
      filename: 'payload.bin',
      mime: 'application/octet-stream',
      sizeBytes: 1,
    },
    { kind: 'ignore', reason: 'unsupported' },
  ],
  [
    'cloud unknown size supported',
    { profile: 'cloud-drive', filename: 'a.pdf', mime: 'application/pdf' },
    { kind: 'index', pipeline: 'converter', bytes: 'eager' },
  ],
  [
    'local text at cap',
    {
      profile: 'local-folder',
      filename: 'a.ts',
      mime: 'video/mp2t',
      sizeBytes: MAX_LOCAL_TEXT_BYTES,
      path: '/d/a.ts',
    },
    { kind: 'index', pipeline: 'inline-text', bytes: 'eager' },
  ],
  [
    'local text over cap',
    {
      profile: 'local-folder',
      filename: 'a.ts',
      mime: 'video/mp2t',
      sizeBytes: MAX_LOCAL_TEXT_BYTES + 1,
      path: '/d/a.ts',
    },
    { kind: 'index', pipeline: 'inline-text', bytes: 'none' },
  ],
  [
    'local pdf at cap',
    {
      profile: 'local-folder',
      filename: 'a.pdf',
      mime: 'application/pdf',
      sizeBytes: MAX_LOCAL_BINARY_BYTES,
      path: '/d/a.pdf',
    },
    { kind: 'index', pipeline: 'converter', bytes: 'eager' },
  ],
  [
    'local mp3',
    {
      profile: 'local-folder',
      filename: 'meeting.mp3',
      mime: 'audio/mpeg',
      sizeBytes: MAX_LOCAL_AUDIO_BYTES,
      path: '/d/meeting.mp3',
    },
    { kind: 'index', pipeline: 'audio', bytes: 'eager' },
  ],
  [
    'local mp3 over cap',
    {
      profile: 'local-folder',
      filename: 'meeting.mp3',
      mime: 'audio/mpeg',
      sizeBytes: MAX_LOCAL_AUDIO_BYTES + 1,
      path: '/d/meeting.mp3',
    },
    { kind: 'ignore', reason: 'too-large' },
  ],
  [
    'local mp4',
    {
      profile: 'local-folder',
      filename: 'meeting.mp4',
      mime: 'video/mp4',
      sizeBytes: 100,
      path: '/d/meeting.mp4',
    },
    { kind: 'index', pipeline: 'audio', bytes: 'eager' },
  ],
  [
    'local webm video',
    {
      profile: 'local-folder',
      filename: 'movie.webm',
      mime: 'video/webm',
      sizeBytes: 100,
      path: '/d/movie.webm',
    },
    { kind: 'ignore', reason: 'unsupported' },
  ],
  [
    'local archive',
    {
      profile: 'local-folder',
      filename: 'backup.tar.gz',
      mime: 'application/gzip',
      sizeBytes: 1,
      path: '/d/backup.tar.gz',
    },
    { kind: 'ignore', reason: 'archive' },
  ],
  [
    'local no extension',
    {
      profile: 'local-folder',
      filename: 'LICENSE',
      mime: 'text/plain',
      sizeBytes: 10,
      path: '/d/LICENSE',
    },
    { kind: 'ignore', reason: 'no-extension' },
  ],
  [
    'local noindex',
    {
      profile: 'local-folder',
      filename: 'a.pdf',
      mime: 'application/pdf',
      sizeBytes: 10,
      path: '/d/CACHE.noindex/a.pdf',
    },
    { kind: 'ignore', reason: 'sensitive' },
  ],
  [
    'local credential',
    {
      profile: 'local-folder',
      filename: '.env.production',
      mime: 'text/plain',
      sizeBytes: 10,
      path: '/d/.env.production',
    },
    { kind: 'ignore', reason: 'sensitive' },
  ],
  // The local PDF ladder. Middle row is the regression guard: today a 30 MiB
  // local PDF is committed metadata-only and OCR'd by the vision worker, and a
  // single 20 MiB cap would delete that path and archive PDFs already OCR'd.
  [
    'local pdf over converter cap is deferred',
    {
      profile: 'local-folder',
      filename: 'big.pdf',
      mime: 'application/pdf',
      sizeBytes: MAX_LOCAL_BINARY_BYTES + 1,
      path: '/d/big.pdf',
    },
    { kind: 'index', pipeline: 'converter', bytes: 'deferred' },
  ],
  [
    'local pdf at the old 50 MiB vision cap',
    {
      profile: 'local-folder',
      filename: 'big.pdf',
      mime: 'application/pdf',
      sizeBytes: 50 * 1024 * 1024,
      path: '/d/big.pdf',
    },
    { kind: 'index', pipeline: 'converter', bytes: 'deferred' },
  ],
  [
    'local pdf just over the old 50 MiB vision cap',
    {
      profile: 'local-folder',
      filename: 'big.pdf',
      mime: 'application/pdf',
      sizeBytes: 50 * 1024 * 1024 + 1,
      path: '/d/big.pdf',
    },
    { kind: 'index', pipeline: 'converter', bytes: 'deferred' },
  ],
  // Local audio is extension-gated, exactly like isTranscribableExt. A blanket
  // video/* allow would admit these two and produce permanent empty rows.
  [
    'local avi is not transcribable',
    {
      profile: 'local-folder',
      filename: 'clip.avi',
      mime: 'video/x-msvideo',
      sizeBytes: 100,
      path: '/d/clip.avi',
    },
    { kind: 'ignore', reason: 'unsupported' },
  ],
  [
    'local webm stays denied even with an audio mime',
    {
      profile: 'local-folder',
      filename: 'voice.webm',
      mime: 'audio/webm',
      sizeBytes: 100,
      path: '/d/voice.webm',
    },
    { kind: 'ignore', reason: 'unsupported' },
  ],
  [
    'local 3gp',
    {
      profile: 'local-folder',
      filename: 'v.3gp',
      mime: 'video/3gpp',
      sizeBytes: 100,
      path: '/d/v.3gp',
    },
    { kind: 'index', pipeline: 'audio', bytes: 'eager' },
  ],
  // Local images are VISUAL_EXTS membership (isIngestible); cloud is image/*
  // (isConvertibleMime). SVG separates the two.
  [
    'local svg',
    {
      profile: 'local-folder',
      filename: 'logo.svg',
      mime: 'image/svg+xml',
      sizeBytes: 100,
      path: '/d/logo.svg',
    },
    { kind: 'ignore', reason: 'unsupported' },
  ],
  [
    'cloud svg',
    {
      profile: 'cloud-drive',
      filename: 'logo.svg',
      mime: 'image/svg+xml',
      sizeBytes: 100,
    },
    { kind: 'index', pipeline: 'vision', bytes: 'eager' },
  ],
  // Email: both profiles convert it; .msg and cloud .eml since policy v2.
  // Legacy Excel stays local-only.
  [
    'local eml',
    {
      profile: 'local-folder',
      filename: 'm.eml',
      mime: 'message/rfc822',
      sizeBytes: 100,
      path: '/d/m.eml',
    },
    { kind: 'index', pipeline: 'converter', bytes: 'eager' },
  ],
  [
    'cloud eml',
    {
      profile: 'cloud-drive',
      filename: 'm.eml',
      mime: 'message/rfc822',
      sizeBytes: 100,
    },
    { kind: 'index', pipeline: 'converter', bytes: 'eager' },
  ],
  [
    'local xls',
    {
      profile: 'local-folder',
      filename: 'b.xls',
      mime: 'application/vnd.ms-excel',
      sizeBytes: 100,
      path: '/d/b.xls',
    },
    { kind: 'index', pipeline: 'converter', bytes: 'eager' },
  ],
  [
    'cloud xls (admitted since policy v3)',
    {
      profile: 'cloud-drive',
      filename: 'b.xls',
      mime: 'application/vnd.ms-excel',
      sizeBytes: 100,
    },
    { kind: 'index', pipeline: 'converter', bytes: 'eager' },
  ],
  [
    'cloud docx',
    {
      profile: 'cloud-drive',
      filename: 'c.docx',
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      sizeBytes: 100,
    },
    { kind: 'index', pipeline: 'converter', bytes: 'eager' },
  ],
  [
    'cloud jar',
    {
      profile: 'cloud-drive',
      filename: 'lib.jar',
      mime: 'application/java-archive',
      sizeBytes: 100,
    },
    { kind: 'ignore', reason: 'archive' },
  ],
];

describe.each(cases)('%s', (_name, input, expected) => {
  it('returns the exact policy decision', () => {
    expect(decideFileIndexing(input)).toEqual(expected);
  });
});

// Every archive extension and exact MIME from the spec, on both profiles —
// archives are denied "at every size, on both profiles" (policy step 3).
const ARCHIVE_EXTENSIONS = [
  'zip',
  'tar',
  'tgz',
  'gz',
  'bz2',
  'xz',
  'zst',
  '7z',
  'rar',
  'cab',
  'iso',
  'dmg',
  'img',
  'vhd',
  'vhdx',
  'ova',
  'war',
  'jar',
  'apk',
  'ipa',
];
const ARCHIVE_MIMES = [
  'application/zip',
  'application/x-7z-compressed',
  'application/x-rar-compressed',
  'application/vnd.rar',
  'application/x-tar',
  'application/gzip',
  'application/x-gzip',
  'application/x-bzip2',
  'application/x-xz',
  'application/zstd',
  'application/x-iso9660-image',
  'application/vnd.android.package-archive',
  'application/java-archive',
];

describe('archives are denied on both profiles, at every extension and mime', () => {
  for (const profile of ['local-folder', 'cloud-drive'] as const) {
    for (const ext of ARCHIVE_EXTENSIONS) {
      it(`${profile}: .${ext} by extension`, () => {
        expect(
          decideFileIndexing({
            profile,
            filename: `payload.${ext}`,
            mime: 'application/octet-stream',
            sizeBytes: 1,
            path: `/d/payload.${ext}`,
          }),
        ).toEqual(
          // A local ZIP is a container (policy v4), expanded by the source.
          profile === 'local-folder' && ext === 'zip'
            ? { kind: 'index', pipeline: 'container', bytes: 'none' }
            : { kind: 'ignore', reason: 'archive' },
        );
      });
    }
    for (const mime of ARCHIVE_MIMES) {
      it(`${profile}: ${mime} by mime`, () => {
        expect(
          decideFileIndexing({
            profile,
            filename: 'payload.bin',
            mime,
            sizeBytes: 1,
            path: '/d/payload.bin',
          }),
        ).toEqual({ kind: 'ignore', reason: 'archive' });
      });
    }
  }
});

describe('mime parameters and malformed sizes', () => {
  it('strips mime parameters before matching (cloud audio with codecs)', () => {
    expect(
      decideFileIndexing({
        profile: 'cloud-drive',
        filename: 'song.mp3',
        mime: 'audio/mpeg; codecs=x',
        sizeBytes: 100,
      }),
    ).toEqual({ kind: 'ignore', reason: 'cloud-media' });
  });

  it('strips mime parameters before matching (local mp3 with codecs)', () => {
    expect(
      decideFileIndexing({
        profile: 'local-folder',
        filename: 'meeting.mp3',
        mime: 'audio/mpeg; codecs=x',
        sizeBytes: 100,
        path: '/d/meeting.mp3',
      }),
    ).toEqual({ kind: 'index', pipeline: 'audio', bytes: 'eager' });
  });

  it.each([-1, -1024, NaN, Infinity, -Infinity])(
    'treats a negative or non-finite size (%p) as unknown, not "too large"',
    (sizeBytes) => {
      expect(
        decideFileIndexing({
          profile: 'cloud-drive',
          filename: 'a.pdf',
          mime: 'application/pdf',
          sizeBytes,
        }),
      ).toEqual({ kind: 'index', pipeline: 'converter', bytes: 'eager' });
    },
  );
});

// The `isIngestible`-equivalence describe block that lived here (added in
// Task 1) has been DELETED, not kept as a smoke test. Its purpose was
// guarding Task 1's verbatim move of the local-folder rules into this shared
// module, by asserting decideFileIndexing's `kind` agreed with the OLD,
// independently-implemented `isIngestible`. Task 2 (this change) makes
// `isIngestible` itself delegate to `decideFileIndexing` (see
// `local-folder/ingestible.ts`'s `decideLocalFile`), so the block would now
// assert `f(x) === f(x)` for every extension — a tautology that can never
// fail, which is worse than no test at all. The real regression coverage for
// local-folder eligibility now lives in `local-folder/__tests__/*.test.ts`,
// which exercises `decideLocalFile`/`isIngestible` against real files.

const more: Case[] = [
  [
    'cloud pdf just over eager cap',
    {
      profile: 'cloud-drive',
      filename: 'a.pdf',
      mime: 'application/pdf',
      sizeBytes: MAX_CLOUD_BINARY_BYTES + 1,
    },
    { kind: 'index', pipeline: 'converter', bytes: 'deferred' },
  ],
  [
    'cloud pdf at fetch cap',
    {
      profile: 'cloud-drive',
      filename: 'a.pdf',
      mime: 'application/pdf',
      sizeBytes: MAX_FETCH_BYTES,
    },
    { kind: 'index', pipeline: 'converter', bytes: 'deferred' },
  ],
  [
    'cloud pdf over fetch cap',
    {
      profile: 'cloud-drive',
      filename: 'a.pdf',
      mime: 'application/pdf',
      sizeBytes: MAX_FETCH_BYTES + 1,
    },
    { kind: 'index', pipeline: 'converter', bytes: 'none' },
  ],
  [
    'local pdf 30 MiB',
    { profile: 'local-folder', filename: 'a.pdf', sizeBytes: 30 * 1024 * 1024 },
    { kind: 'index', pipeline: 'converter', bytes: 'deferred' },
  ],
  [
    'local pdf 150 MiB',
    {
      profile: 'local-folder',
      filename: 'a.pdf',
      sizeBytes: 150 * 1024 * 1024,
    },
    { kind: 'index', pipeline: 'converter', bytes: 'none' },
  ],
  [
    'cloud docx over eager cap',
    {
      profile: 'cloud-drive',
      filename: 'a.docx',
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      sizeBytes: MAX_CLOUD_BINARY_BYTES + 1,
    },
    { kind: 'index', pipeline: 'converter', bytes: 'none' },
  ],
  [
    'local docx over eager cap',
    {
      profile: 'local-folder',
      filename: 'a.docx',
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      sizeBytes: MAX_LOCAL_BINARY_BYTES + 1,
    },
    { kind: 'index', pipeline: 'converter', bytes: 'none' },
  ],
  [
    'local text over inline cap',
    {
      profile: 'local-folder',
      filename: 'a.log',
      sizeBytes: MAX_LOCAL_TEXT_BYTES + 1,
    },
    { kind: 'index', pipeline: 'inline-text', bytes: 'none' },
  ],
  [
    'cloud image over cap stays ignored',
    {
      profile: 'cloud-drive',
      filename: 'a.png',
      mime: 'image/png',
      sizeBytes: 30 * 1024 * 1024,
    },
    { kind: 'ignore', reason: 'too-large' },
  ],
  [
    'local audio over cap stays ignored',
    {
      profile: 'local-folder',
      filename: 'a.mp3',
      sizeBytes: MAX_LOCAL_AUDIO_BYTES + 1,
    },
    { kind: 'ignore', reason: 'too-large' },
  ],
];
it.each(more)('%s', (_n, c, want) =>
  expect(decideFileIndexing(c)).toEqual(want),
);

describe('newlyAdmitted', () => {
  // The local source always passes the path-derived MIME (decideLocalFile).
  const local = (filename: string, sizeBytes: number, mime?: string) => ({
    profile: 'local-folder' as const,
    filename,
    sizeBytes,
    mime,
    path: `/r/${filename}`,
  });
  it('a version-1 cursor re-emits deferred and none rows', () => {
    expect(newlyAdmitted(local('a.pdf', 60 * 1024 * 1024), 1)).toBe(true);
    expect(
      newlyAdmitted(
        local(
          'a.docx',
          30 * 1024 * 1024,
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        ),
        1,
      ),
    ).toBe(true);
  });
  it('a version-1 cursor does NOT re-emit eager files', () => {
    expect(newlyAdmitted(local('a.pdf', 1024), 1)).toBe(false);
    expect(newlyAdmitted(local('notes.txt', 10), 1)).toBe(false);
  });
  it('never re-emits ignored files', () => {
    expect(newlyAdmitted(local('a.7z', 10), 1)).toBe(false);
  });
  it('is false once the cursor is current', () => {
    expect(
      newlyAdmitted(local('a.pdf', 60 * 1024 * 1024), FILE_POLICY_VERSION),
    ).toBe(false);
  });
});

const msgCases: Case[] = [
  [
    'local msg',
    {
      profile: 'local-folder',
      filename: 'm.msg',
      mime: 'application/vnd.ms-outlook',
      sizeBytes: 100,
      path: '/d/m.msg',
    },
    { kind: 'index', pipeline: 'converter', bytes: 'eager' },
  ],
  [
    'cloud msg (outlook mime)',
    {
      profile: 'cloud-drive',
      filename: 'm.msg',
      mime: 'application/vnd.ms-outlook',
      sizeBytes: 100,
    },
    { kind: 'index', pipeline: 'converter', bytes: 'eager' },
  ],
  [
    'cloud msg (octet-stream, ext rescue)',
    {
      profile: 'cloud-drive',
      filename: 'm.msg',
      mime: 'application/octet-stream',
      sizeBytes: 100,
    },
    { kind: 'index', pipeline: 'converter', bytes: 'eager' },
  ],
  [
    'cloud eml (octet-stream, ext rescue)',
    {
      profile: 'cloud-drive',
      filename: 'm.eml',
      mime: 'application/octet-stream',
      sizeBytes: 100,
    },
    { kind: 'index', pipeline: 'converter', bytes: 'eager' },
  ],
  [
    'cloud msg (no mime, ext rescue)',
    { profile: 'cloud-drive', filename: 'm.msg', sizeBytes: 100 },
    { kind: 'index', pipeline: 'converter', bytes: 'eager' },
  ],
  [
    'cloud octet-stream without msg/eml ext stays unsupported',
    {
      profile: 'cloud-drive',
      filename: 'blob',
      mime: 'application/octet-stream',
      sizeBytes: 100,
    },
    { kind: 'ignore', reason: 'unsupported' },
  ],
  [
    'cloud msg over eager cap → none',
    {
      profile: 'cloud-drive',
      filename: 'm.msg',
      mime: 'application/vnd.ms-outlook',
      sizeBytes: MAX_CLOUD_BINARY_BYTES + 1,
    },
    { kind: 'index', pipeline: 'converter', bytes: 'none' },
  ],
];
it.each(msgCases)('%s', (_n, c, want) =>
  expect(decideFileIndexing(c)).toEqual(want),
);

it('newlyAdmitted re-emits an eager local .msg for a version-1 cursor only', () => {
  const c = {
    profile: 'local-folder' as const,
    filename: 'm.msg',
    mime: 'application/vnd.ms-outlook',
    sizeBytes: 100,
    path: '/d/m.msg',
  };
  expect(newlyAdmitted(c, 1)).toBe(true);
  expect(newlyAdmitted(c, FILE_POLICY_VERSION)).toBe(false);
  // local eml was always admitted
  expect(
    newlyAdmitted(
      { ...c, filename: 'm.eml', mime: 'message/rfc822', path: '/d/m.eml' },
      1,
    ),
  ).toBe(false);
});

const PPTX =
  'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const ODT = 'application/vnd.oasis.opendocument.text';
const ODS = 'application/vnd.oasis.opendocument.spreadsheet';

describe('policy v3: new single-file formats', () => {
  const local = (filename: string, mime: string, sizeBytes = 1000) => ({
    profile: 'local-folder' as const,
    filename,
    mime,
    sizeBytes,
    path: `/r/${filename}`,
  });
  const cloud = (filename: string, mime: string, sizeBytes = 1000) => ({
    profile: 'cloud-drive' as const,
    filename,
    mime,
    sizeBytes,
  });
  const conv = { kind: 'index', pipeline: 'converter', bytes: 'eager' };
  const NEW_LOCAL: Array<[string, string]> = [
    ['deck.pptx', PPTX],
    ['a.odt', ODT],
    ['a.ods', ODS],
    ['b.epub', 'application/epub+zip'],
    ['c.doc', 'application/msword'],
    ['d.rtf', 'application/rtf'],
    ['e.srt', 'application/x-subrip'],
    ['f.vtt', 'text/vtt'],
  ];

  it.each(NEW_LOCAL)('local %s is a converter file', (name, mime) => {
    expect(decideFileIndexing(local(name, mime))).toEqual(conv);
  });

  it('a local new-format file over the binary cap is name-only, like docx', () => {
    expect(
      decideFileIndexing(local('deck.pptx', PPTX, MAX_LOCAL_BINARY_BYTES + 1)),
    ).toEqual(
      decideFileIndexing(
        local(
          'a.docx',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          MAX_LOCAL_BINARY_BYTES + 1,
        ),
      ),
    );
  });

  it.each([
    ['deck.pptx', PPTX],
    ['a.odt', ODT],
    ['a.ods', ODS],
    ['b.epub', 'application/epub+zip'],
    ['c.doc', 'application/msword'],
    ['d.rtf', 'application/rtf'],
    ['d.rtf', 'text/rtf'],
    ['g.xls', 'application/vnd.ms-excel'],
  ])('cloud %s (%s) is a converter file', (name, mime) => {
    expect(decideFileIndexing(cloud(name, mime))).toEqual(conv);
  });

  it.each([
    'deck.pptx',
    'a.odt',
    'a.ods',
    'b.epub',
    'c.doc',
    'd.rtf',
    'e.csv',
    'g.xls',
    'h.html',
    'm.msg',
    'm.eml',
  ])('cloud %s with a generic MIME is rescued by extension', (name) => {
    expect(decideFileIndexing(cloud(name, 'application/octet-stream'))).toEqual(
      conv,
    );
    expect(decideFileIndexing(cloud(name, ''))).toEqual(conv);
  });

  it('cloud subtitles are not admitted (no cloud subtitles in v1)', () => {
    expect(decideFileIndexing(cloud('e.srt', 'application/x-subrip'))).toEqual({
      kind: 'ignore',
      reason: 'unsupported',
    });
    expect(decideFileIndexing(cloud('f.vtt', 'text/vtt'))).toEqual({
      kind: 'ignore',
      reason: 'unsupported',
    });
    expect(decideFileIndexing(cloud('e.srt', ''))).toEqual({
      kind: 'ignore',
      reason: 'unsupported',
    });
    expect(decideFileIndexing(cloud('e.srt', 'text/plain'))).toEqual({
      kind: 'ignore',
      reason: 'unsupported',
    });
  });

  it('a v2 cursor re-emits eager files of every extension admitted in v3', () => {
    for (const [name, mime] of NEW_LOCAL)
      expect(newlyAdmitted(local(name, mime), 2)).toBe(true);
    // RTF-only bodies parse since v3: local .msg files are re-read once.
    expect(newlyAdmitted(local('m.msg', 'application/vnd.ms-outlook'), 2)).toBe(
      true,
    );
    // Already indexed locally before v3: never re-read on the upgrade.
    for (const [name, mime] of [
      ['g.csv', 'text/csv'],
      ['h.xls', 'application/vnd.ms-excel'],
      ['i.html', 'text/html'],
    ])
      expect(newlyAdmitted(local(name, mime), 2)).toBe(false);
    expect(newlyAdmitted(local('notes.txt', 'text/plain'), 2)).toBe(false);
    expect(newlyAdmitted(local('deck.pptx', PPTX), 3)).toBe(false);
    expect(newlyAdmitted(local('m.msg', 'application/vnd.ms-outlook'), 1)).toBe(
      true,
    );
  });
});

describe('policy v4: local containers', () => {
  const container = { kind: 'index', pipeline: 'container', bytes: 'none' };
  const local = (filename: string, mime: string, sizeBytes = 1000) => ({
    profile: 'local-folder' as const,
    filename,
    mime,
    sizeBytes,
    path: `/r/${filename}`,
  });
  const cloud = (filename: string, mime: string) => ({
    profile: 'cloud-drive' as const,
    filename,
    mime,
    sizeBytes: 1000,
  });

  it.each([
    ['a.mbox', 'application/mbox'],
    ['a.mbox', 'application/octet-stream'],
    ['a.zip', 'application/zip'],
    ['a.vcf', 'text/vcard'],
    ['a.enex', 'application/xml'],
    ['Inbox', 'application/mbox'],
  ])('local %s (%s) is a container at any size', (name, mime) => {
    expect(decideFileIndexing(local(name, mime))).toEqual(container);
    expect(decideFileIndexing(local(name, mime, 5 * 1024 ** 3))).toEqual(
      container,
    );
  });

  it('cloud keeps its pre-container routing', () => {
    expect(decideFileIndexing(cloud('a.zip', 'application/zip'))).toEqual({
      kind: 'ignore',
      reason: 'archive',
    });
    for (const [name, mime] of [
      ['a.vcf', 'text/vcard'],
      ['a.mbox', 'application/mbox'],
      ['a.enex', 'application/xml'],
    ])
      expect(decideFileIndexing(cloud(name, mime))).not.toMatchObject({
        pipeline: 'container',
      });
  });

  it('an extensionless local file without the mbox mime stays ignored', () => {
    expect(
      decideFileIndexing(local('Inbox', 'application/octet-stream')),
    ).toEqual({ kind: 'ignore', reason: 'no-extension' });
  });

  it('a v3 cursor re-emits local containers once', () => {
    expect(newlyAdmitted(local('a.mbox', 'application/mbox'), 3)).toBe(true);
    expect(newlyAdmitted(local('a.vcf', 'text/vcard'), 3)).toBe(true);
    expect(
      newlyAdmitted(local('a.mbox', 'application/mbox'), FILE_POLICY_VERSION),
    ).toBe(false);
  });
});

describe('policy v5: Outlook PST', () => {
  const local = (sizeBytes: number, mime = 'application/vnd.ms-outlook') => ({
    profile: 'local-folder' as const,
    filename: 'archive.pst',
    mime,
    sizeBytes,
    path: '/r/archive.pst',
  });

  it('a local .pst is a container at any size', () => {
    for (const size of [1000, 20 * 1024 ** 3])
      for (const mime of [
        'application/vnd.ms-outlook',
        'application/octet-stream',
      ])
        expect(decideFileIndexing(local(size, mime))).toEqual({
          kind: 'index',
          pipeline: 'container',
          bytes: 'none',
        });
  });

  it('the cloud never expands a .pst (its routing is unchanged)', () => {
    expect(
      decideFileIndexing({
        profile: 'cloud-drive',
        filename: 'archive.pst',
        mime: 'application/vnd.ms-outlook',
        sizeBytes: 1000,
      }),
    ).not.toMatchObject({ pipeline: 'container' });
  });

  it('re-emits local PSTs after a policy bump and skips a current cursor', () => {
    expect(newlyAdmitted(local(1000), 4)).toBe(true);
    expect(newlyAdmitted(local(1000), FILE_POLICY_VERSION)).toBe(false);
  });
});
