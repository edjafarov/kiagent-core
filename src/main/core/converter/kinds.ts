/**
 * Which files the converter reads, by mime and extension. Its own module so
 * that readers of the corpus (the status of a file, the workers'
 * classifiers) can ask without loading a parser.
 */
import {
  MHTML_MIME,
  NUMBERS_MIME,
  WEBARCHIVE_MIME,
} from '@shared/file-indexability';

/** What the converter can parse. `parse()` dispatches on this and the
 *  convert worker (workers/convert) matches on it, so "which documents get
 *  parsed" has exactly one answer whichever path the bytes arrive by. */
export type ConvertibleKind =
  | 'pdf'
  | 'docx'
  | 'presentation'
  | 'odf-text'
  | 'odf-presentation'
  | 'epub'
  | 'notebook'
  | 'word97'
  | 'rtf'
  | 'subtitles'
  | 'html'
  | 'mhtml'
  | 'webarchive'
  | 'csv'
  | 'spreadsheet'
  | 'email'
  | 'text';

export function convertibleKind(
  mime: string | null | undefined,
  filename?: string | null,
): ConvertibleKind | null {
  const m = typeof mime === 'string' ? mime.toLowerCase() : '';
  const ext =
    typeof filename === 'string' && filename.includes('.')
      ? (filename.toLowerCase().split('.').pop() ?? '')
      : '';
  const essence = m.split(';', 1)[0].trim();
  if (ext === 'numbers' || essence === NUMBERS_MIME) return 'spreadsheet';
  if (m === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (
    m ===
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    ext === 'docx'
  )
    return 'docx';
  if (
    m ===
      'application/vnd.openxmlformats-officedocument.presentationml.presentation' ||
    ext === 'pptx'
  )
    return 'presentation';
  if (m === 'application/vnd.oasis.opendocument.text' || ext === 'odt')
    return 'odf-text';
  if (m === 'application/vnd.oasis.opendocument.presentation' || ext === 'odp')
    return 'odf-presentation';
  if (m === 'application/epub+zip' || ext === 'epub') return 'epub';
  if (
    m === 'application/x-ipynb+json' ||
    m === 'application/vnd.google.colaboratory' ||
    ext === 'ipynb'
  )
    return 'notebook';
  if (m === 'application/msword' || ext === 'doc') return 'word97';
  if (m === 'application/rtf' || m === 'text/rtf' || ext === 'rtf')
    return 'rtf';
  if (
    m === 'application/x-subrip' ||
    m === 'text/vtt' ||
    ext === 'srt' ||
    ext === 'vtt'
  )
    return 'subtitles';
  if (ext === 'webarchive' || essence === WEBARCHIVE_MIME) return 'webarchive';
  if (ext === 'mht' || ext === 'mhtml' || essence === MHTML_MIME)
    return 'mhtml';
  if (m === 'text/html' || ext === 'html' || ext === 'htm') return 'html';
  if (m === 'text/csv' || ext === 'csv') return 'csv';
  if (
    m === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
    m === 'application/vnd.oasis.opendocument.spreadsheet' ||
    ext === 'xlsx' ||
    ext === 'ods' ||
    ext === 'xls'
  )
    return 'spreadsheet';
  if (
    m === 'message/rfc822' ||
    m === 'application/mbox' ||
    m === 'application/vnd.ms-outlook' ||
    ['eml', 'emlx', 'mbox', 'msg'].includes(ext)
  )
    return 'email';
  if (m.startsWith('text/') || ['md', 'txt', 'json', 'log'].includes(ext))
    return 'text';
  return null;
}
