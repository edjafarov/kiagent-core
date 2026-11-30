import type { ContainerKind } from '@main/core/converter/containers/types';

/**
 * Local-folder's persisted Cursor shape.
 *
 * One account now tracks several folder ROOTS (see local-folder-source.ts's
 * `connect()`/`getRootPaths()`), so the watermark distinguishing "still
 * catching up" from "caught up, watch for changes" is PER ROOT rather than a
 * single value for the whole account — mirrors imap's per-mailbox cursor
 * (`imap/types.ts`'s `ImapCursor`/`FolderCursorEntry`).
 *
 * - `null`: no root has EVER completed a pass (freshly connected account,
 *   before its very first batch commits).
 * - `{ roots: { [absRootPath]: { completedAt } } }`: one entry per root that
 *   has completed at least one full pass, keyed by the root's own absolute
 *   path.
 *   - Entry ABSENT for a configured root (not yet seen, or configured but
 *     still mid-backfill) → that root is backfilled from scratch: walk the
 *     whole tree, yielding ~50-file batches. Every INTERMEDIATE batch keeps
 *     that root's entry absent from the snapshot (still catching up); only
 *     the FINAL batch of that root's walk stamps `{ completedAt }`, taken
 *     from BEFORE the walk started so nothing that changed during the walk
 *     is missed once incremental mode takes over. A crash/restart mid-walk
 *     simply restarts that one root's walk from scratch — safe because
 *     `externalId` is stable for the file or Maildir delivery, so
 *     re-ingesting it is an idempotent upsert, never a
 *     duplicate. This is a deliberate simplification over kiagent-ref, which
 *     paginated resumably by content-addressing every file with a SHA-256
 *     `source_id` (kiagent-ref scanner.ts:124) — a scheme the new
 *     `externalId` vocabulary has no room for (see concept/gaps.md #11); the
 *     redesign accepts "recompute on restart" instead of "resume exactly".
 *   - Entry PRESENT → that root is incrementally rescanned by mtime OR ctime
 *     from its `completedAt` watermark, refreshed on every subsequent rescan
 *     / live watch event. A rename/move keeps mtime but bumps ctime, so files
 *     reorganised while the app was closed must be re-emitted at their new
 *     path. Reconcile archives an ordinary file's old ID, while a Maildir
 *     rename updates the existing delivery's path. A ctime-only bump (chmod, xattr/Finder tag) re-reads the file once, but
 *     the store's same-content-hash short-circuit (`store/write-tx.ts`
 *     `upsertDocument`: existing row, same `content_hash`, not archived →
 *     returns null, no feed churn) makes that a no-op write. This mirrors
 *     kiagent-ref's analogous restart-catch-up step, `reconcileRoot()`
 *     (kiagent-ref instance.ts:68-85).
 *   - A root removed from config is dropped from this map the next time a
 *     batch commits (see `pull()`'s pruning step in local-folder-source.ts).
 */
export type LocalFolderCursor = {
  roots: Record<string, RootCursor>;
  /** Containers (mailboxes, ZIPs, address books, note exports) keyed by
   *  their externalId: where each expansion stands. See expansion.ts. */
  expansions?: Record<string, Expansion>;
  /** FILE_POLICY_VERSION the roots were last enumerated under; absent = 1.
   *  A lower value makes the incremental rescan also emit files the old
   *  policy ignored (see `newlyAdmitted`), once, before `pull()` stamps it. */
  policyVersion?: number;
} | null;

export interface RootCursor {
  completedAt: string;
  /** Mailboxes already indexed with their cur/new/tmp layout in this scope. */
  maildirs?: string[];
}

/** A container's expansion state. `pending` is scheduled one page at a
 *  time; `done`/`failed` are compact and kept until the file changes (or
 *  `v`, the expander version for its kind, moves on). `cleared` records
 *  that the full path's deletion batch committed, so a restart between it
 *  and the re-emission does not delete again. */
export type Expansion =
  | {
      state: 'pending';
      kind: ContainerKind;
      v: number;
      size: number;
      mtimeMs: number;
      resume: unknown | null;
      cleared: boolean;
      attempts: number;
      /** Epoch ms before which the step is not retried. */
      notBefore?: number;
    }
  | {
      state: 'done';
      kind: ContainerKind;
      v: number;
      size: number;
      mtimeMs: number;
      /** The pager's continuation if the file grows by appending (mbox). */
      tail?: unknown;
      /** Not a container after all (a `.pst` without the PST magic — Logic
       *  presets use the extension): no row, nothing to page, until the
       *  file changes. */
      rejected?: true;
    }
  | {
      state: 'failed';
      kind: ContainerKind;
      v: number;
      size: number;
      mtimeMs: number;
    };

export type PendingExpansion = Extract<Expansion, { state: 'pending' }>;

/**
 * Return a new cursor with one root's entry replaced — every OTHER root's
 * entry is carried over unchanged (each Batch.cursor is a full,
 * self-consistent snapshot, per the Source contract). Mirrors
 * `imap/cursor.ts`'s `advanceCursor`.
 */
export function advanceCursor(
  cur: LocalFolderCursor,
  root: string,
  completedAt: string,
): NonNullable<LocalFolderCursor> {
  return {
    ...(cur ?? {}),
    roots: {
      ...(cur?.roots ?? {}),
      [root]: { ...cur?.roots[root], completedAt },
    },
  };
}

export function withMaildirs(
  cursor: NonNullable<LocalFolderCursor>,
  root: string,
  maildirs: ReadonlySet<string>,
): NonNullable<LocalFolderCursor> {
  const { completedAt, maildirs: previous = [] } = cursor.roots[root];
  if (
    previous.length === maildirs.size &&
    previous.every((p) => maildirs.has(p))
  )
    return cursor;
  const entry: RootCursor = { completedAt };
  if (maildirs.size > 0) entry.maildirs = [...maildirs].sort();
  return { ...cursor, roots: { ...cursor.roots, [root]: entry } };
}
