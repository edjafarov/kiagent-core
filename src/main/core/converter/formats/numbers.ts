import JSZip from 'jszip';

import { MAX_CLOUD_BINARY_BYTES } from '@shared/file-indexability';

import { boundedZipReader, MAX_SPREADSHEET_INFLATE_BYTES } from './zip-parts';

export const NUMBERS_INDEX_DIRECTORY = 'Index';
export const NUMBERS_INDEX_ZIP = 'Index.zip';
export const NUMBERS_DOCUMENT = 'Index/Document.iwa';
export const MAX_NUMBERS_ENTRIES = 4096;
export const MAX_NUMBERS_PATH_BYTES = 1024;
export const MAX_NUMBERS_INDEX_DEPTH = 32;

export function isNumbersIndexPath(name: string): boolean {
  return (
    name.startsWith(`${NUMBERS_INDEX_DIRECTORY}/`) &&
    Buffer.byteLength(name) <= MAX_NUMBERS_PATH_BYTES &&
    name.endsWith('.iwa') &&
    name.split('/').length <= MAX_NUMBERS_INDEX_DEPTH &&
    !name.includes('\\')
  );
}

/** SheetJS needs the modern IWA index. Establish the format and size limits
 *  once here, then give SheetJS a ZIP made solely from the validated parts. */
export async function numbersIndexArchive(bytes: Buffer): Promise<Buffer> {
  if (bytes.length > MAX_CLOUD_BINARY_BYTES)
    throw new Error('Numbers workbook exceeds byte limit');
  const read = boundedZipReader(
    MAX_SPREADSHEET_INFLATE_BYTES,
    MAX_NUMBERS_ENTRIES,
  );
  const archive = await read(bytes, (name) => {
    if (name === 'index.xml' || name === 'index.xml.gz')
      throw new Error('Unsupported Numbers workbook (iWork 08/09)');
    return name === NUMBERS_INDEX_ZIP || isNumbersIndexPath(name);
  });
  const inner = archive.get(NUMBERS_INDEX_ZIP);
  archive.delete(NUMBERS_INDEX_ZIP);
  const index =
    !archive.has(NUMBERS_DOCUMENT) && inner
      ? await read(inner, isNumbersIndexPath)
      : archive;
  if (!index.has(NUMBERS_DOCUMENT))
    throw new Error('Unsupported Numbers workbook (missing modern index)');
  const zip = new JSZip();
  for (const [name, data] of index)
    zip.file(name, data, { createFolders: false });
  return zip.generateAsync({ type: 'nodebuffer' });
}
