import path from 'node:path';

export const caseInsensitiveLocalPaths =
  process.platform === 'win32' || process.platform === 'darwin';

/** Native separators with exact casing for configured roots and document IDs.
 *  Shared-folder exclusions can request their existing case-folding policy. */
export function isWithinLocalPath(
  candidate: string,
  root: string,
  ignoreCase = false,
): boolean {
  const normalize = (p: string): string =>
    path.resolve(ignoreCase ? p.toLowerCase() : p);
  const p = normalize(candidate);
  const dir = normalize(root);
  return (
    p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep)
  );
}
