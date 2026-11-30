import fs from 'node:fs';
import path from 'node:path';

export type MaildirRole = 'message' | 'temporary' | null;
export const MAILDIR_DIRECTORIES = ['cur', 'new', 'tmp'] as const;

function isDeliveryDirectory(dir: string): boolean {
  const name = path.basename(dir);
  return name === 'new' || name === 'cur';
}

export function isMaildirMessagePath(absPath: string): boolean {
  return isDeliveryDirectory(path.dirname(absPath));
}

export function isMaildir(root: string): boolean {
  try {
    return MAILDIR_DIRECTORIES.every((name) =>
      fs
        .lstatSync(path.join(root, name), { throwIfNoEntry: false })
        ?.isDirectory(),
    );
  } catch {
    return false;
  }
}

export function maildirDirectoryRole(dir: string): MaildirRole {
  const temporary = path.basename(dir) === 'tmp';
  if (!temporary && !isDeliveryDirectory(dir)) return null;
  if (!isMaildir(path.dirname(dir))) return null;
  return temporary ? 'temporary' : 'message';
}

/** A selected root can itself be inside a mailbox's delivery scratch tree. */
export function maildirTmpDirectory(dir: string): string | null {
  for (
    let current = dir;
    current !== path.dirname(current);
    current = path.dirname(current)
  ) {
    if (
      path.basename(current) === 'tmp' &&
      maildirDirectoryRole(current) === 'temporary'
    )
      return current;
  }
  return null;
}

export function isInsideMaildirTmp(dir: string): boolean {
  return maildirTmpDirectory(dir) !== null;
}

export function maildirFileRole(absPath: string): MaildirRole {
  const parent = path.dirname(absPath);
  return isInsideMaildirTmp(parent)
    ? 'temporary'
    : maildirDirectoryRole(parent);
}

function deliveryName(filename: string): string {
  return filename.split(':2,', 1)[0];
}

function delivery(absPath: string): { mailbox: string; name: string } {
  return {
    mailbox: path.dirname(path.dirname(absPath)),
    name: deliveryName(path.basename(absPath)),
  };
}

/** A Maildir's delivery name is unique within one mailbox. Flags and the
 * transition from new to cur change the file path, not the delivery. Keep
 * the ID in its own namespace so it cannot collide with an ordinary file. */
export function maildirExternalId(absPath: string): string {
  const { mailbox, name } = delivery(absPath);
  return `maildir:${mailbox.split(path.sep).join('/')}/${name}`;
}

/** v10 could index an ordinary extension on an unflagged delivery. Include
 * the names it could have used before a move that happened during upgrade. */
export function legacyMaildirPaths(absPath: string): Set<string> {
  const { mailbox, name } = delivery(absPath);
  return new Set([
    path.normalize(absPath),
    path.join(mailbox, 'new', name),
    path.join(mailbox, 'cur', name),
  ]);
}

function isMissing(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

export function isGone(absPath: string): boolean {
  try {
    return !fs.lstatSync(absPath, { throwIfNoEntry: false })?.isFile();
  } catch (err) {
    return isMissing(err);
  }
}

/** Resolve a bounded burst of unlinks with one streaming pass per cur.
 * Direct stats cover re-created paths and known unflagged aliases. A path
 * lookup or directory access failure does not prove a delivery is gone. */
export async function missingMaildirDeliveries(
  absPaths: readonly string[],
  inScope: (candidate: string) => boolean,
  signal: AbortSignal,
): Promise<Set<string>> {
  const groups = new Map<string, Map<string, string>>();
  const present = new Set<string>();
  for (const absPath of absPaths) {
    const id = maildirExternalId(absPath);
    if (
      [...legacyMaildirPaths(absPath)].some((p) => inScope(p) && !isGone(p))
    ) {
      present.add(id);
      continue;
    }
    const { mailbox, name } = delivery(absPath);
    const cur = path.join(mailbox, 'cur');
    const wanted = groups.get(cur) ?? new Map<string, string>();
    wanted.set(name, id);
    groups.set(cur, wanted);
  }
  const gone = new Set<string>();
  for (const [cur, wanted] of groups) {
    for (const [name, id] of wanted) if (present.has(id)) wanted.delete(name);
    if (wanted.size === 0) continue;
    if (signal.aborted) return gone;
    if (inScope(cur)) {
      try {
        const dir = await fs.promises.opendir(cur);
        for await (const entry of dir) {
          if (signal.aborted) return gone;
          const name = deliveryName(entry.name);
          if (!wanted.has(name)) continue;
          const candidate = path.join(cur, entry.name);
          if (inScope(candidate) && !isGone(candidate)) wanted.delete(name);
          if (wanted.size === 0) break;
        }
      } catch (err) {
        if (!isMissing(err)) continue;
      }
    }
    for (const id of wanted.values()) gone.add(id);
  }
  return gone;
}
