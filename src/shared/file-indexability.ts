/**
 * The canonical "can this file be indexed?" policy.
 *
 * kiagent-core used to decide this in four unrelated places: the
 * local-folder ingestion allowlist, the vision worker's visual-extension
 * list, the audio worker's transcribable-extension list, and each cloud
 * connector's `isConvertibleMime`. This module is the single source of
 * truth those all derive from — `workers/vision/classify.ts`,
 * `workers/audio/classify.ts`, `local-folder/mime.ts` and
 * `local-folder/ingestible.ts` import from here and re-export under their
 * existing names, and the connector SDK ships this file verbatim so the two
 * independently released cloud connectors cannot drift from it either.
 *
 * This file is copied verbatim into the SDK by
 * `sdk/connector-sdk/scripts/generate.mjs` and that copy must compile with
 * NO imports (see `contracts.ts` / `source-errors.ts`) — so nothing here may
 * import from `@main/*`. The data lives here; the workers derive from it,
 * never the other way around.
 */

export type FileSourceProfile = 'local-folder' | 'cloud-drive';
export type FilePipeline =
  | 'inline-text'
  | 'converter'
  | 'vision'
  | 'audio'
  /** Local mailbox/archive/address-book/notebook files, expanded into child
   *  documents by the local-folder source; read by path, never buffered. */
  | 'container';
export type FileIgnoreReason =
  | 'sensitive'
  | 'no-extension'
  | 'archive'
  | 'cloud-media'
  | 'unsupported'
  | 'too-large';
export type FileBytes = 'eager' | 'deferred' | 'none';
export type FileIndexDecision =
  | { kind: 'index'; pipeline: FilePipeline; bytes: FileBytes }
  | { kind: 'ignore'; reason: FileIgnoreReason };
export interface FileIndexCandidate {
  profile: FileSourceProfile;
  filename: string;
  mime?: string | null;
  sizeBytes?: number | null;
  path?: string | null;
  /** The local filesystem adapter verified this is a delivered Maildir message. */
  maildir?: boolean;
}

export const MAX_LOCAL_TEXT_BYTES = 2 * 1024 * 1024; // scanner.ts MAX_INLINE_TEXT_BYTES
export const MAX_LOCAL_BINARY_BYTES = 20 * 1024 * 1024; // scanner.ts MAX_BINARY_READ_BYTES
export const MAX_LOCAL_IMAGE_BYTES = 20 * 1024 * 1024; // vision MAX_IMAGE_BYTES
export const MAX_LOCAL_AUDIO_BYTES = 200 * 1024 * 1024; // audio MAX_SOURCE_BYTES
export const MAX_CLOUD_BINARY_BYTES = 25 * 1024 * 1024; // connector MAX_BINARY_BYTES
export const MAX_CLOUD_IMAGE_BYTES = 20 * 1024 * 1024; // vision would skip anything larger
/** One later fetchBytes by a background worker (convert/vision), never a
 *  batch. Separate from the EAGER caps, which bound bytes shipped inside an
 *  ingest batch. */
export const MAX_FETCH_BYTES = 100 * 1024 * 1024;
/** Bumped whenever a policy change makes previously IGNORED files
 *  indexable; each file source re-enumerates once on a mismatch. */
export const MAILDIR_POLICY_VERSION = 11;
export const NUMBERS_POLICY_VERSION = 12;
export const FILE_POLICY_VERSION = NUMBERS_POLICY_VERSION;
/** Extensions first admitted at a given policy version (eager files the
 *  old policy ignored by TYPE, not size), plus any whose parser changed
 *  enough that already-indexed local files must be re-read once. */
export const ADMITTED_SINCE: Record<number, ReadonlySet<string>> = {
  2: new Set(['msg']),
  3: new Set([
    'pptx',
    'odt',
    'ods',
    'epub',
    'doc',
    'rtf',
    'srt',
    'vtt',
    // Not new, but re-read once: RTF-only Outlook bodies parse since v3.
    'msg',
  ]),
  // Local containers (bytes:'none' rows re-emit on any bump anyway; listed
  // so the version that admitted them is on record).
  4: new Set(['mbox', 'zip', 'vcf', 'enex']),
  5: new Set(['pst']),
  6: new Set(['ipynb']),
  7: new Set(['odp']),
  // v8 promotes My Clippings.txt to a container. Containers re-emit on a bump.
  9: new Set(['mht', 'mhtml']),
  10: new Set(['webarchive']),
  [NUMBERS_POLICY_VERSION]: new Set(['numbers']),
};

/** Local files the local-folder source expands into child documents. */
const CONTAINER_EXTENSIONS = new Set(['mbox', 'zip', 'vcf', 'enex', 'pst']);
export const KINDLE_CLIPPINGS_BASENAME = 'my clippings.txt';

// Verbatim from local-folder/ingestible.ts:22-23 and :31. `ingestible.ts`
// re-exports the first as INGESTIBLE_DENY_RE, the name its test imports.
export const SENSITIVE_BASENAME_RE =
  /^(\.env(\..+)?|\.npmrc|\.netrc|\.git-credentials|\.htpasswd|id_[a-z0-9]+|.*\.(pem|key|p12|pfx|jks|keystore|asc|gpg|crt|cer|der)|.*\.min\.(js|css)|.*\.map|package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|composer\.lock)$/i;
export const NOINDEX_DIR_RE = /(^|\/)[^/]*\.noindex(\/|$)/i;

const ARCHIVE_EXTENSIONS = new Set([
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
]);
const ARCHIVE_MIMES = new Set([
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
]);

// Verbatim from audio/classify.ts's AUDIO_EXT_RE / VIDEO_EXT_RE / DENY_EXT_RE.
export const AUDIO_EXTENSIONS = new Set([
  'mp3',
  'm4a',
  'm4b',
  'aac',
  'wav',
  'wave',
  'aif',
  'aiff',
  'caf',
  'flac',
  'ogg',
  'oga',
  'opus',
  'weba',
  'amr',
  'wma',
  '3gp',
]);
export const LOCAL_VIDEO_EXTENSIONS = new Set(['mp4', 'm4v', 'mov']);
export const UNDEMUXABLE_EXTENSIONS = new Set(['mkv', 'webm']);

// Verbatim from vision/classify.ts's VISUAL_EXTS (which includes 'pdf').
export const VISUAL_EXTENSIONS = new Set([
  'pdf',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'heic',
  'heif',
  'tif',
  'tiff',
  'bmp',
]);

// Verbatim from local-folder/mime.ts's TEXT_EXTS.
export const LOCAL_TEXT_EXTENSIONS = new Set([
  // notes and markup
  'text',
  'rst',
  'org',
  'adoc',
  'asciidoc',
  'tex',
  'bib',
  // structured data and config
  'json',
  'jsonl',
  'geojson',
  'ndjson',
  'yaml',
  'yml',
  'toml',
  'ini',
  'cfg',
  'conf',
  'xml',
  'tsv',
  'sql',
  'log',
  'properties',
  // calendars and contacts — plain text by spec (subtitles are converted)
  'ics',
  'vcf',
  // scripts and source people keep alongside documents
  'sh',
  'bash',
  'zsh',
  'ps1',
  'py',
  'rb',
  'pl',
  'lua',
  'r',
  'js',
  'mjs',
  'cjs',
  'jsx',
  'ts',
  'tsx',
  'css',
  'scss',
  'go',
  'rs',
  'java',
  'kt',
  'swift',
  'c',
  'h',
  'cpp',
  'hpp',
  'cs',
  'php',
]);

const PPTX_MIME =
  'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const ODT_MIME = 'application/vnd.oasis.opendocument.text';
const ODS_MIME = 'application/vnd.oasis.opendocument.spreadsheet';
const ODP_MIME = 'application/vnd.oasis.opendocument.presentation';
export const MHTML_MIME = 'multipart/related';
export const WEBARCHIVE_MIME = 'application/x-webarchive';
export const NUMBERS_MIME = 'application/vnd.apple.numbers';

const MIME_ADMITTED_SINCE: Record<string, number> = {
  [MHTML_MIME]: 9,
  [WEBARCHIVE_MIME]: 10,
  [NUMBERS_MIME]: NUMBERS_POLICY_VERSION,
};

// What the local source hands to the engine converter (local-folder/mime.ts
// re-exports it as BINARY_PARSEABLE_MIMES). The cloud set is SMALLER: no
// mailbox and no subtitles (each connector's isConvertibleMime mirrors it).
export const LOCAL_CONVERTER_MIMES = new Set([
  'text/html',
  MHTML_MIME,
  WEBARCHIVE_MIME,
  NUMBERS_MIME,
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'text/csv',
  'message/rfc822',
  'application/mbox',
  'application/vnd.ms-outlook',
  PPTX_MIME,
  ODT_MIME,
  ODS_MIME,
  ODP_MIME,
  'application/x-ipynb+json',
  'application/epub+zip',
  'application/msword',
  'application/rtf',
  'text/rtf',
  'application/x-subrip',
  'text/vtt',
]);
const CLOUD_CONVERTER_MIMES = new Set([
  MHTML_MIME,
  'application/x-ipynb+json',
  'application/vnd.google.colaboratory',
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'application/vnd.ms-outlook',
  'message/rfc822',
  PPTX_MIME,
  ODT_MIME,
  ODS_MIME,
  ODP_MIME,
  'application/epub+zip',
  'application/msword',
  'application/rtf',
]);
/** No cloud subtitles in v1, whatever text/* MIME the drive reports. */
const CLOUD_SUBTITLE_EXTENSIONS = new Set(['srt', 'vtt']);
/** Extensions Graph/Drive commonly report with no or a generic MIME; the
 *  converter dispatches on the extension, so they are safe to admit. */
const CLOUD_EXT_RESCUE = new Set([
  'ipynb',
  'msg',
  'eml',
  'pptx',
  'odt',
  'odp',
  'ods',
  'epub',
  'doc',
  'rtf',
  'csv',
  'xls',
  'html',
  'mht',
  'mhtml',
]);

const normalizedSize = (v: number | null | undefined): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
const normalizedMime = (v: string | null | undefined): string =>
  typeof v === 'string' ? v.toLowerCase().split(';', 1)[0].trim() : '';
const extension = (name: string): string => {
  const base = name.toLowerCase().split(/[\\/]/).pop() ?? '';
  const i = base.lastIndexOf('.');
  return i <= 0 || i === base.length - 1 ? '' : base.slice(i + 1);
};
const over = (size: number | null, cap: number): boolean =>
  size !== null && size > cap;
const eager = (pipeline: FilePipeline): FileIndexDecision => ({
  kind: 'index',
  pipeline,
  bytes: 'eager',
});
/** Media over their cap stay ignored: no later worker could use them. */
const mediaCap = (
  size: number | null,
  limit: number,
  pipeline: FilePipeline,
): FileIndexDecision =>
  over(size, limit) ? { kind: 'ignore', reason: 'too-large' } : eager(pipeline);
/** Documents over their eager cap still get a row (name, path, size) —
 *  findable by name — with no bytes shipped. */
const docCap = (
  size: number | null,
  limit: number,
  pipeline: FilePipeline,
): FileIndexDecision =>
  over(size, limit)
    ? { kind: 'index', pipeline, bytes: 'none' }
    : eager(pipeline);

export function decideFileIndexing(c: FileIndexCandidate): FileIndexDecision {
  const local = c.profile === 'local-folder';
  const name = typeof c.filename === 'string' ? c.filename : '';
  const base = name.split(/[\\/]/).pop() ?? '';
  const ext = extension(name);
  const mime = normalizedMime(c.mime);
  const size = normalizedSize(c.sizeBytes);
  const path = typeof c.path === 'string' ? c.path.split('\\').join('/') : '';

  // 1. Credential/noise basenames and macOS .noindex subtrees — local only,
  //    because a cloud provider has no such convention.
  if (
    local &&
    (NOINDEX_DIR_RE.test(path) || SENSITIVE_BASENAME_RE.test(base))
  ) {
    return { kind: 'ignore', reason: 'sensitive' };
  }
  // Maildir delivery names are opaque, including any apparent extension.
  if (local && c.maildir)
    return docCap(size, MAX_LOCAL_BINARY_BYTES, 'converter');
  // 2. Extensionless local files: sniffing content would defeat a gate whose
  //    whole point is being cheap at enumeration time.
  //    A Thunderbird mailbox (extensionless, `.msf` sibling) arrives with
  //    `application/mbox` from the local adapter.
  if (local && !ext && mime !== 'application/mbox')
    return { kind: 'ignore', reason: 'no-extension' };
  // 2b. Local containers, before the archive/text/converter steps would
  //     claim `.zip`, `.vcf` and `application/mbox`. No size cap: they are
  //     read by path, a page at a time.
  if (
    local &&
    (CONTAINER_EXTENSIONS.has(ext) ||
      mime === 'application/mbox' ||
      base.toLowerCase() === KINDLE_CLIPPINGS_BASENAME)
  )
    return { kind: 'index', pipeline: 'container', bytes: 'none' };
  // Providers can report a modern Numbers workbook as application/zip.
  if (ext === 'numbers' || mime === NUMBERS_MIME) {
    return docCap(
      size,
      local ? MAX_LOCAL_BINARY_BYTES : MAX_CLOUD_BINARY_BYTES,
      'converter',
    );
  }
  // 3. Archives, at every size, on both profiles. The extension test is the
  //    backstop for a generic or missing provider MIME.
  if (ARCHIVE_EXTENSIONS.has(ext) || ARCHIVE_MIMES.has(mime)) {
    return { kind: 'ignore', reason: 'archive' };
  }
  // 4. Cloud media, before any positive branch could rescue it.
  if (
    !local &&
    (mime.startsWith('audio/') ||
      mime.startsWith('video/') ||
      AUDIO_EXTENSIONS.has(ext) ||
      LOCAL_VIDEO_EXTENSIONS.has(ext) ||
      UNDEMUXABLE_EXTENSIONS.has(ext))
  ) {
    return { kind: 'ignore', reason: 'cloud-media' };
  }
  // 5. PDFs, before the generic image branch (VISUAL_EXTENSIONS holds 'pdf').
  //    Within the eager cap the bytes ride the ingest batch. Above it the row
  //    is committed metadata-only and a background worker fetches the bytes
  //    later (`deferred`), up to MAX_FETCH_BYTES; beyond that the row stays
  //    name-only (`none`).
  if (mime === 'application/pdf' || ext === 'pdf') {
    const eagerCap = local ? MAX_LOCAL_BINARY_BYTES : MAX_CLOUD_BINARY_BYTES;
    if (!over(size, eagerCap)) return eager('converter');
    if (!over(size, MAX_FETCH_BYTES)) {
      return { kind: 'index', pipeline: 'converter', bytes: 'deferred' };
    }
    return { kind: 'index', pipeline: 'converter', bytes: 'none' };
  }
  // Providers may identify an XML WebArchive as a generic XML document.
  if (ext === 'webarchive' || mime === WEBARCHIVE_MIME) {
    return docCap(
      size,
      local ? MAX_LOCAL_BINARY_BYTES : MAX_CLOUD_BINARY_BYTES,
      'converter',
    );
  }
  // 6. Images. Local matches isIngestible (VISUAL_EXTS membership); cloud
  //    matches each connector's isConvertibleMime (any image/*).
  const image = local
    ? VISUAL_EXTENSIONS.has(ext)
    : mime.startsWith('image/') || VISUAL_EXTENSIONS.has(ext);
  if (image) {
    return mediaCap(
      size,
      local ? MAX_LOCAL_IMAGE_BYTES : MAX_CLOUD_IMAGE_BYTES,
      'vision',
    );
  }
  // 7. Local inline text. Extension wins here: mime@3 calls .ts video/mp2t,
  //    and testing video before this branch would send source code to ASR.
  if (
    local &&
    (LOCAL_TEXT_EXTENSIONS.has(ext) ||
      mime === 'text/plain' ||
      mime === 'text/markdown')
  ) {
    return docCap(size, MAX_LOCAL_TEXT_BYTES, 'inline-text');
  }
  // 8. Local audio/video — EXACTLY isTranscribableExt: deny .mkv/.webm, then
  //    allow the two extension sets. An audio/* MIME still needs a known
  //    extension, because the local source has never ingested anything else.
  //    Looks like a bug but isn't: a local .webm is 'unsupported' even when
  //    its MIME says audio/webm, because isTranscribableExt denies the
  //    extension outright and the local source has therefore never ingested
  //    one.
  if (local) {
    if (UNDEMUXABLE_EXTENSIONS.has(ext)) {
      return { kind: 'ignore', reason: 'unsupported' };
    }
    if (AUDIO_EXTENSIONS.has(ext) || LOCAL_VIDEO_EXTENSIONS.has(ext)) {
      return mediaCap(size, MAX_LOCAL_AUDIO_BYTES, 'audio');
    }
  }
  // 9. Converter. Cloud admits text/* (except subtitles) plus the
  //    document/PDF MIMEs and saved email — by MIME or, for a generic MIME,
  //    by extension; local admits exactly LOCAL_CONVERTER_MIMES.
  const generic = mime === '' || mime === 'application/octet-stream';
  const converter = local
    ? LOCAL_CONVERTER_MIMES.has(mime)
    : (mime.startsWith('text/') &&
        mime !== 'text/vtt' &&
        !CLOUD_SUBTITLE_EXTENSIONS.has(ext)) ||
      CLOUD_CONVERTER_MIMES.has(mime) ||
      (ext === 'ipynb' && mime === 'application/json') ||
      (generic && CLOUD_EXT_RESCUE.has(ext));
  if (converter) {
    return docCap(
      size,
      local ? MAX_LOCAL_BINARY_BYTES : MAX_CLOUD_BINARY_BYTES,
      'converter',
    );
  }
  return { kind: 'ignore', reason: 'unsupported' };
}

/** Would a source whose cursor was written under `fromVersion` have
 *  ignored this file? Pure, candidate-only (the local scanner has no
 *  store). Deferred/none rows are cheap to re-emit (no bytes are read), so
 *  every one is re-emitted; eager rows only when their file type is newly
 *  admitted since `fromVersion`. */
export function newlyAdmitted(
  c: FileIndexCandidate,
  fromVersion: number,
): boolean {
  if (fromVersion >= FILE_POLICY_VERSION) return false;
  const d = decideFileIndexing(c);
  if (d.kind === 'ignore') return false;
  if (d.bytes !== 'eager') return true;
  if (c.profile === 'local-folder' && c.maildir)
    return fromVersion < MAILDIR_POLICY_VERSION;
  if (
    d.pipeline === 'converter' &&
    fromVersion < (MIME_ADMITTED_SINCE[normalizedMime(c.mime)] ?? 0)
  )
    return true;
  const ext = extension(typeof c.filename === 'string' ? c.filename : '');
  for (let v = fromVersion + 1; v <= FILE_POLICY_VERSION; v += 1) {
    if (ADMITTED_SINCE[v]?.has(ext)) return true;
  }
  return false;
}
