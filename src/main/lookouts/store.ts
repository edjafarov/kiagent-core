import type BetterSqlite3 from 'better-sqlite3';

import { SyncReadOnly } from '../core/sync/role';
import type {
  KeyStatus,
  Lookout,
  LookoutCheckOutcome,
  LookoutCounts,
  LookoutDefinition,
  LookoutFiring,
  LookoutItem,
  LookoutItemRow,
  LookoutState,
  LookoutVersion,
} from './types';
import { NOT_YOURS } from './types';

export interface LookoutStoreOptions {
  readOnly(): boolean;
  now(): number;
}

export interface LookoutKey {
  key: string;
  status: KeyStatus;
  firstSeenAt: number;
  waitUntil: number | null;
  firedAt: number | null;
}

export interface LookoutRuntime {
  nextRunAt: number | null;
  lastCheckAt: number | null;
  lastResult: string | null;
  lastOutcome: LookoutCheckOutcome | null;
  errors: number;
}

export interface KeyChange {
  key: string;
  status: KeyStatus;
  firstSeenAt?: number;
  waitUntil?: number | null;
  firedAt?: number | null;
  goneAt?: number | null;
  /** The firing this key was committed to. */
  firingId?: string | null;
}

/** What one returned item says, kept on its key. Written only when it
 *  differs from what is stored: every UPDATE on a copied table is shipped. */
export interface KeyText {
  key: string;
  title: string | null;
  detail: string | null;
  docId: string | null;
}

/** A draft that was not activated within this long is gone. */
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

/** Why an edit draft cannot be applied: the lookout has ended, is gone, is not
 *  the caller's, is another kind of check, changed since the preview, or has a
 *  heads-up still being delivered. */
export type EditRefusal =
  | 'ended'
  | 'gone'
  | 'not_yours'
  | 'switch'
  | 'changed'
  | 'delivering'
  | 'end_passed';

export type ActivateResult =
  | {
      ok: true;
      lookout: Lookout;
      activated: boolean;
      /** Set when the draft was a change: the version it added. */
      editedTo?: number;
      /** The change sentence of the version it added. */
      changeRequest?: string;
      /** The lookout was broken and the change made it active again. */
      wasBroken?: boolean;
    }
  | { ok: false; reason: 'expired' | 'full' | 'end_passed' }
  | { ok: false; reason: 'edit'; why: EditRefusal };

/** Parameters compared as data: key order does not matter. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (typeof v === 'object' && v !== null) {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

export type ManageAction = 'pause' | 'resume' | 'stop' | 'delete';

export type ManageResult =
  | { ok: true; lookout: Lookout; wasBroken: boolean }
  | { ok: false; reason: string };

export interface LookoutOverviewRow extends Lookout {
  description: string;
  lastResult: string | null;
  lastOutcome: LookoutCheckOutcome | null;
  lastToldAt: number | null;
}

/** What a version is saved with; the new words default to none. */
export type NewVersion = Omit<
  LookoutVersion,
  | 'lookoutId'
  | 'version'
  | 'createdAt'
  | 'display'
  | 'steps'
  | 'request'
  | 'recipe'
> &
  Partial<Pick<LookoutVersion, 'display' | 'steps' | 'request' | 'recipe'>>;

/** Items shown for a lookout, newest first. */
export const ITEMS_LIMIT = 30;
/** Versions listed for a lookout, newest first. */
export const VERSIONS_LIMIT = 10;

export interface LookoutDetailRow {
  lookout: Lookout;
  version: LookoutVersion | null;
  firings: LookoutFiring[];
  items: LookoutItemRow[];
  counts: LookoutCounts;
  versions: { version: number; createdAt: number; request: string }[];
  runtime: LookoutRuntime | null;
  runs: { at: number; line: string }[];
}

export interface LookoutStore {
  saveDraft(input: {
    id: string;
    name: string;
    request: string;
    createdBy: { client: string | null; transport: string; ext?: string };
    endAt: number | null;
    /** The lookout this draft would change, and the version it saw. */
    editOf?: string;
    baseVersion?: number;
    version: NewVersion;
  }): Lookout;
  /** Activates a draft in ONE transaction: it must exist and be younger than
   *  `DRAFT_TTL_MS`, fewer than `max` lookouts may be live, and an
   *  already-active one is returned as it is. */
  activateDraft(
    draftId: string,
    opts: { max: number; now: number; onlyExt?: string },
  ): ActivateResult;
  /** pause / resume / stop / delete in ONE transaction, with the rules of each. */
  manage(
    id: string,
    action: ManageAction,
    now: number,
    /** Only a lookout that extension set up may be changed. */
    onlyExt?: string,
  ): ManageResult;
  /** Every listed lookout with what the list shows. */
  overview(): LookoutOverviewRow[];
  detail(id: string, firingLimit: number): LookoutDetailRow | null;
  /** Active lookouts whose time has come, earliest first, with their cadence. */
  due(now: number): { id: string; everyMin: number }[];
  /** Active lookouts and the block each one's source uses. */
  activeSources(): { id: string; block: string }[];
  /** Ends active, paused or broken lookouts whose end time has passed. */
  expireEnded(now: number): string[];
  /** The bookkeeping after one pass, in one transaction. */
  recordRun(
    id: string,
    run: {
      nextRunAt: number;
      lastCheckAt: number;
      lastResult: string;
      lastOutcome: LookoutCheckOutcome;
      line: string;
    },
  ): void;
  get(id: string): Lookout | null;
  list(): Lookout[];
  version(lookoutId: string, version: number): LookoutVersion | null;
  setState(id: string, state: LookoutState, reason?: string): void;
  countLive(): number;
  keys(lookoutId: string): LookoutKey[];
  /** Waiting, fired and gone keys (never baseline), newest activity first,
   *  at most `ITEMS_LIMIT`, with how each was told. */
  items(lookoutId: string): LookoutItemRow[];
  counts(lookoutId: string): LookoutCounts;
  /** Every version, newest first, at most `VERSIONS_LIMIT`. */
  versions(
    lookoutId: string,
  ): { version: number; createdAt: number; request: string }[];
  /** null until a pass has completed for the lookout; then the source's saved
   *  state (itself null when the source keeps none). */
  sourceState(lookoutId: string): { state: unknown } | null;
  commitPass(input: {
    lookoutId: string;
    keyChanges: KeyChange[];
    keyText?: KeyText[];
    sourceState?: unknown;
    firing?: Omit<LookoutFiring, 'attentionId' | 'note'>;
  }): void;
  finishFiring(
    id: string,
    patch: {
      status: LookoutFiring['status'];
      attentionId?: string | null;
      note?: string | null;
    },
  ): void;
  firing(id: string): LookoutFiring | null;
  pendingFirings(): LookoutFiring[];
  firings(lookoutId: string, limit: number): LookoutFiring[];
  /** The attention item id of every firing the lookout raised. */
  firingAttentionIds(lookoutId: string): string[];
  runtime(id: string): LookoutRuntime | null;
  setRuntime(id: string, patch: Partial<LookoutRuntime>): void;
  logRun(id: string, line: string): void;
  runs(id: string, limit: number): { at: number; line: string }[];
  markDue(ids: string[]): void;
  earliestDue(): number | null;
  prune(cutoffs: {
    firingsBefore: number;
    runsBefore: number;
    draftsBefore: number;
  }): void;
}

interface LookoutRow {
  id: string;
  name: string;
  request: string;
  state: LookoutState;
  state_reason: string | null;
  end_at: number | null;
  created_client: string | null;
  created_transport: string;
  created_ext: string | null;
  active_version: number | null;
  created_at: number;
  deleted_at: number | null;
  edit_of: string | null;
  base_version: number | null;
}

interface FiringRow {
  id: string;
  lookout_id: string;
  version: number;
  at: number;
  status: LookoutFiring['status'];
  told: LookoutFiring['told'];
  items_json: string;
  title: string;
  body: string | null;
  attention_id: string | null;
  note: string | null;
}

const LISTED = `active_version IS NOT NULL AND deleted_at IS NULL`;

const toLookout = (r: LookoutRow): Lookout => ({
  id: r.id,
  name: r.name,
  request: r.request,
  state: r.state,
  stateReason: r.state_reason,
  endAt: r.end_at,
  createdBy: {
    client: r.created_client,
    transport: r.created_transport,
    ...(r.created_ext ? { ext: r.created_ext } : {}),
  },
  activeVersion: r.active_version,
  createdAt: r.created_at,
  deletedAt: r.deleted_at,
});

const toFiring = (r: FiringRow): LookoutFiring => ({
  id: r.id,
  lookoutId: r.lookout_id,
  version: r.version,
  at: r.at,
  status: r.status,
  told: r.told,
  items: JSON.parse(r.items_json) as LookoutItem[],
  title: r.title,
  body: r.body,
  attentionId: r.attention_id,
  note: r.note,
});

/** Lookouts over a raw better-sqlite3 connection. Reads work on any device;
 *  every write, including the device-local bookkeeping, is refused on a
 *  read-only copy (a follower does not evaluate). Times are epoch ms. */
export function createLookoutStore(
  db: BetterSqlite3.Database,
  opts: LookoutStoreOptions,
): LookoutStore {
  const writable = (what: string): void => {
    if (opts.readOnly()) throw new SyncReadOnly(what);
  };

  const getRow = (id: string): LookoutRow | undefined =>
    db.prepare(`SELECT * FROM lookouts WHERE id = ?`).get(id) as
      | LookoutRow
      | undefined;

  /** A change draft becomes the next version of the lookout it is for, in the
   *  caller's transaction. Nothing the lookout found is touched except what
   *  the new version's own words change (see the comments below). */
  const applyEdit = (
    draft: LookoutRow,
    now: number,
    onlyExt: string | undefined,
  ): ActivateResult => {
    const refuse = (why: EditRefusal): ActivateResult => ({
      ok: false,
      reason: 'edit',
      why,
    });
    const target = getRow(draft.edit_of as string);
    if (
      !target ||
      target.deleted_at !== null ||
      target.active_version === null
    ) {
      return refuse('gone');
    }
    if (onlyExt !== undefined && target.created_ext !== onlyExt) {
      return refuse('not_yours');
    }
    if (target.state === 'stopped' || target.state === 'expired') {
      return refuse('ended');
    }
    const was = store.version(target.id, target.active_version);
    const next = store.version(draft.id, 1);
    if (!was || !next) return { ok: false, reason: 'expired' };
    if (
      was.definition.source.block !== next.definition.source.block ||
      (was.recipe !== null && was.recipe !== (next.recipe ?? null))
    ) {
      return refuse('switch');
    }
    if (target.active_version !== draft.base_version) return refuse('changed');
    const pending = db
      .prepare(
        `SELECT 1 FROM lookout_firings WHERE lookout_id = ? AND status = 'pending' LIMIT 1`,
      )
      .get(target.id);
    if (pending) return refuse('delivering');

    const n =
      (
        db
          .prepare(
            `SELECT MAX(version) v FROM lookout_versions WHERE lookout_id = ?`,
          )
          .get(target.id) as { v: number }
      ).v + 1;
    db.prepare(
      `INSERT INTO lookout_versions(lookout_id, version, created_at,
         definition_json, description, blocks_json, egress_json,
         display_json, steps_json, request, recipe)
       SELECT ?, ?, ?, definition_json, description, blocks_json, egress_json,
              display_json, steps_json, request, recipe
         FROM lookout_versions WHERE lookout_id = ? AND version = 1`,
    ).run(target.id, n, now, draft.id);
    // The ask stays; the name changes only when the preview gave one.
    db.prepare(
      `UPDATE lookouts SET active_version = ?, end_at = ?,
              name = CASE WHEN ? <> '' THEN ? ELSE name END
        WHERE id = ?`,
    ).run(n, draft.end_at, draft.name, draft.name, target.id);

    // Keys are all kept. A waiting key's wait is counted again from when it was
    // first seen; without a wait it is told on the next pass if still there.
    const { waitMin } = next.definition.when;
    db.prepare(
      `UPDATE lookout_keys
          SET wait_until = ${waitMin === undefined ? 'NULL' : 'first_seen_at + ?'}
        WHERE lookout_id = ? AND status = 'waiting'
          AND wait_until IS NOT ${waitMin === undefined ? 'NULL' : '(first_seen_at + ?)'}`,
    ).run(
      ...(waitMin === undefined
        ? [target.id]
        : [waitMin * 60_000, target.id, waitMin * 60_000]),
    );
    // New source parameters: the next pass has no saved state, so it is a
    // baseline pass for the keys not yet known.
    if (
      canonical(was.definition.source.params) !==
      canonical(next.definition.source.params)
    ) {
      db.prepare(`DELETE FROM lookout_source_state WHERE lookout_id = ?`).run(
        target.id,
      );
    }
    const wasBroken = target.state === 'broken';
    if (wasBroken) store.setState(target.id, 'active');
    store.setRuntime(target.id, { errors: 0, nextRunAt: now });
    // The draft is consumed: its words go, a marker stays for a retried create.
    db.prepare(`DELETE FROM lookout_versions WHERE lookout_id = ?`).run(
      draft.id,
    );
    db.prepare(`UPDATE lookouts SET deleted_at = ? WHERE id = ?`).run(
      now,
      draft.id,
    );
    return {
      ok: true,
      lookout: toLookout(getRow(target.id) as LookoutRow),
      activated: true,
      editedTo: n,
      changeRequest: next.request,
      wasBroken,
    };
  };

  const store: LookoutStore = {
    saveDraft(input) {
      writable('save a lookout');
      return db.transaction((): Lookout => {
        const existing = getRow(input.id);
        if (existing) return toLookout(existing);
        const at = opts.now();
        db.prepare(
          `INSERT INTO lookouts(id, name, request, state, end_at, created_client,
             created_transport, created_ext, active_version, created_at,
             edit_of, base_version)
           VALUES(?, ?, ?, 'active', ?, ?, ?, ?, NULL, ?, ?, ?)`,
        ).run(
          input.id,
          input.name,
          input.request,
          input.endAt,
          input.createdBy.client,
          input.createdBy.transport,
          input.createdBy.ext ?? null,
          at,
          input.editOf ?? null,
          input.baseVersion ?? null,
        );
        db.prepare(
          `INSERT INTO lookout_versions(lookout_id, version, created_at,
             definition_json, description, blocks_json, egress_json,
             display_json, steps_json, request, recipe)
           VALUES(?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          input.id,
          at,
          JSON.stringify(input.version.definition),
          input.version.description,
          JSON.stringify(input.version.blocks),
          JSON.stringify(input.version.egress),
          input.version.display ? JSON.stringify(input.version.display) : null,
          input.version.steps ? JSON.stringify(input.version.steps) : null,
          input.version.request ?? input.request,
          input.version.recipe ?? null,
        );
        return toLookout(getRow(input.id) as LookoutRow);
      })();
    },

    activateDraft(draftId, { max, now, onlyExt }) {
      writable('activate a lookout');
      return db.transaction((): ActivateResult => {
        const row = getRow(draftId);
        if (!row) return { ok: false, reason: 'expired' };
        // A draft someone else previewed is as good as gone to this caller.
        if (onlyExt !== undefined && row.created_ext !== onlyExt) {
          return { ok: false, reason: 'expired' };
        }
        if (row.deleted_at !== null) {
          // A consumed edit draft stays as a marker (deleted, its words gone):
          // a retried create finds the change already made.
          const done =
            row.edit_of !== null && row.base_version !== null
              ? getRow(row.edit_of)
              : undefined;
          if (
            done &&
            done.deleted_at === null &&
            done.active_version !== null &&
            done.active_version > (row.base_version as number)
          ) {
            return { ok: true, lookout: toLookout(done), activated: false };
          }
          return { ok: false, reason: 'expired' };
        }
        if (row.active_version !== null) {
          return { ok: true, lookout: toLookout(row), activated: false };
        }
        if (row.created_at < now - DRAFT_TTL_MS) {
          return { ok: false, reason: 'expired' };
        }
        if (row.end_at !== null && row.end_at <= now) {
          return { ok: false, reason: 'end_passed' };
        }
        if (row.edit_of !== null) return applyEdit(row, now, onlyExt);
        if (store.countLive() >= max) return { ok: false, reason: 'full' };
        db.prepare(`UPDATE lookouts SET active_version = 1 WHERE id = ?`).run(
          draftId,
        );
        return {
          ok: true,
          lookout: toLookout(getRow(draftId) as LookoutRow),
          activated: true,
        };
      })();
    },

    manage(id, action, now, onlyExt) {
      writable('change a lookout');
      return db.transaction((): ManageResult => {
        const row = getRow(id);
        const none = {
          ok: false,
          reason: 'There is no such lookout.',
        } as const;
        if (!row || row.active_version === null) return none;
        if (onlyExt !== undefined && row.created_ext !== onlyExt) {
          return { ok: false, reason: NOT_YOURS };
        }
        if (row.deleted_at !== null && action !== 'delete') return none;
        const wasBroken = row.state === 'broken';
        const done = (): ManageResult => ({
          ok: true,
          lookout: toLookout(getRow(id) as LookoutRow),
          wasBroken,
        });
        if (action === 'delete') {
          if (row.deleted_at === null) {
            db.prepare(`UPDATE lookouts SET deleted_at = ? WHERE id = ?`).run(
              now,
              id,
            );
          }
          // What the lookout found is the person's to remove: keys, the
          // source's saved state and the words of every heads-up go with it.
          // The counts are derived from the keys, so they go with them: a
          // deleted lookout reads all zeros and no items. Only the deleted row
          // stays (a deleted lookout is never shown).
          db.prepare(`DELETE FROM lookout_keys WHERE lookout_id = ?`).run(id);
          db.prepare(
            `DELETE FROM lookout_source_state WHERE lookout_id = ?`,
          ).run(id);
          db.prepare(
            `UPDATE lookout_firings SET items_json = '[]', body = NULL, title = ''
              WHERE lookout_id = ?`,
          ).run(id);
          return done();
        }
        if (action === 'pause') {
          if (row.state !== 'active') {
            return {
              ok: false,
              reason: `It is ${row.state}, so it cannot be paused.`,
            };
          }
          store.setState(id, 'paused');
          return done();
        }
        if (action === 'resume') {
          if (row.state !== 'paused' && row.state !== 'broken') {
            return {
              ok: false,
              reason: 'Only a paused or broken lookout can be resumed.',
            };
          }
          store.setState(id, 'active');
          store.setRuntime(id, { errors: 0, nextRunAt: now });
          return done();
        }
        if (row.state !== 'stopped')
          store.setState(id, 'stopped', 'Stopped by you');
        return done();
      })();
    },

    overview() {
      return (
        db
          .prepare(
            `SELECT l.*, COALESCE(v.description, '') AS description,
                    r.last_result AS last_result,
                    r.last_outcome AS last_outcome,
                    (SELECT MAX(f.at) FROM lookout_firings f
                      WHERE f.lookout_id = l.id AND f.status = 'told') AS last_told_at
               FROM lookouts l
               LEFT JOIN lookout_versions v
                 ON v.lookout_id = l.id AND v.version = l.active_version
               LEFT JOIN lookout_runtime r ON r.lookout_id = l.id
              WHERE ${LISTED.replace(/\b(active_version|deleted_at)\b/g, 'l.$1')}
              ORDER BY l.created_at, l.id`,
          )
          .all() as (LookoutRow & {
          description: string;
          last_result: string | null;
          last_outcome: LookoutCheckOutcome | null;
          last_told_at: number | null;
        })[]
      ).map((r) => ({
        ...toLookout(r),
        description: r.description,
        lastResult: r.last_result,
        lastOutcome: r.last_outcome,
        lastToldAt: r.last_told_at,
      }));
    },

    detail(id, firingLimit) {
      const lookout = store.get(id);
      if (!lookout) return null;
      return {
        lookout,
        version: store.version(id, lookout.activeVersion ?? 1),
        firings: store.firings(id, firingLimit),
        items: store.items(id),
        counts: store.counts(id),
        versions: store.versions(id),
        runtime: store.runtime(id),
        runs: store.runs(id, 24),
      };
    },

    due(now) {
      return (
        db
          .prepare(
            `SELECT l.id, v.definition_json FROM lookouts l
               JOIN lookout_versions v
                 ON v.lookout_id = l.id AND v.version = l.active_version
               LEFT JOIN lookout_runtime r ON r.lookout_id = l.id
              WHERE l.deleted_at IS NULL AND l.state = 'active'
                AND COALESCE(r.next_run_at, ?) <= ?
              ORDER BY COALESCE(r.next_run_at, ?), l.id`,
          )
          .all(now, now, now) as { id: string; definition_json: string }[]
      ).map((r) => ({
        id: r.id,
        everyMin: (JSON.parse(r.definition_json) as LookoutDefinition).when
          .everyMin,
      }));
    },

    activeSources() {
      return (
        db
          .prepare(
            `SELECT l.id, v.definition_json FROM lookouts l
               JOIN lookout_versions v
                 ON v.lookout_id = l.id AND v.version = l.active_version
              WHERE l.deleted_at IS NULL AND l.state = 'active'
              ORDER BY l.created_at, l.id`,
          )
          .all() as { id: string; definition_json: string }[]
      ).map((r) => ({
        id: r.id,
        block: (JSON.parse(r.definition_json) as LookoutDefinition).source
          .block,
      }));
    },

    expireEnded(now) {
      writable('expire lookouts');
      return db.transaction(() => {
        const ids = (
          db
            .prepare(
              `SELECT id FROM lookouts
                WHERE ${LISTED} AND state IN ('active', 'paused', 'broken')
                  AND end_at IS NOT NULL AND end_at <= ?
                ORDER BY created_at, id`,
            )
            .all(now) as { id: string }[]
        ).map((r) => r.id);
        for (const id of ids) {
          store.setState(id, 'expired', 'It reached its end date');
        }
        return ids;
      })();
    },

    recordRun(id, run) {
      writable('log a lookout run');
      db.transaction(() => {
        store.setRuntime(id, {
          nextRunAt: run.nextRunAt,
          lastCheckAt: run.lastCheckAt,
          lastResult: run.lastResult,
          lastOutcome: run.lastOutcome,
        });
        store.logRun(id, run.line);
      })();
    },

    get(id) {
      const r = getRow(id);
      return r ? toLookout(r) : null;
    },

    list() {
      return (
        db
          .prepare(
            `SELECT * FROM lookouts WHERE ${LISTED} ORDER BY created_at, id`,
          )
          .all() as LookoutRow[]
      ).map(toLookout);
    },

    version(lookoutId, version) {
      const r = db
        .prepare(
          `SELECT * FROM lookout_versions WHERE lookout_id = ? AND version = ?`,
        )
        .get(lookoutId, version) as
        | {
            created_at: number;
            definition_json: string;
            description: string;
            blocks_json: string;
            egress_json: string;
            display_json: string | null;
            steps_json: string | null;
            request: string;
            recipe: string | null;
          }
        | undefined;
      if (!r) return null;
      return {
        lookoutId,
        version,
        createdAt: r.created_at,
        definition: JSON.parse(r.definition_json) as LookoutDefinition,
        description: r.description,
        blocks: JSON.parse(r.blocks_json) as LookoutVersion['blocks'],
        egress: JSON.parse(r.egress_json) as string[],
        display: r.display_json
          ? (JSON.parse(r.display_json) as LookoutVersion['display'])
          : null,
        steps: r.steps_json
          ? (JSON.parse(r.steps_json) as LookoutVersion['steps'])
          : null,
        request: r.request,
        recipe: r.recipe,
      };
    },

    versions(lookoutId) {
      return (
        db
          .prepare(
            `SELECT version, created_at, request FROM lookout_versions
              WHERE lookout_id = ? ORDER BY version DESC LIMIT ?`,
          )
          .all(lookoutId, VERSIONS_LIMIT) as {
          version: number;
          created_at: number;
          request: string;
        }[]
      ).map((r) => ({
        version: r.version,
        createdAt: r.created_at,
        request: r.request,
      }));
    },

    items(lookoutId) {
      return (
        db
          .prepare(
            `SELECT k.key, k.status, k.title, k.detail, k.doc_id, k.first_seen_at,
                    k.wait_until, k.fired_at, k.gone_at,
                    f.status AS f_status, f.told AS f_told
               FROM lookout_keys k
               LEFT JOIN lookout_firings f ON f.id = k.firing_id
              WHERE k.lookout_id = ? AND k.status IN ('waiting', 'fired', 'gone')
              ORDER BY MAX(k.first_seen_at, COALESCE(k.fired_at, 0),
                           COALESCE(k.gone_at, 0)) DESC, k.key DESC
              LIMIT ?`,
          )
          .all(lookoutId, ITEMS_LIMIT) as {
          key: string;
          status: LookoutItemRow['status'];
          title: string | null;
          detail: string | null;
          doc_id: string | null;
          first_seen_at: number;
          wait_until: number | null;
          fired_at: number | null;
          gone_at: number | null;
          f_status: LookoutFiring['status'] | null;
          f_told: LookoutFiring['told'] | null;
        }[]
      ).map((r) => ({
        key: r.key,
        status: r.status,
        title: r.title,
        detail: r.detail,
        docId: r.doc_id,
        firstSeenAt: r.first_seen_at,
        waitUntil: r.wait_until,
        firedAt: r.fired_at,
        goneAt: r.gone_at,
        told:
          r.f_status === null
            ? null
            : r.f_status === 'pending'
              ? 'pending'
              : r.f_status === 'skipped'
                ? 'could-not-tell'
                : r.f_told,
      }));
    },

    counts(lookoutId) {
      const r = db
        .prepare(
          `SELECT
             COUNT(*) FILTER (WHERE fired_at IS NOT NULL) AS told,
             COUNT(*) FILTER (WHERE status = 'waiting') AS waiting,
             COUNT(*) FILTER (WHERE status = 'baseline') AS already_there,
             COUNT(*) FILTER (WHERE status = 'gone' AND fired_at IS NULL) AS quiet
             FROM lookout_keys WHERE lookout_id = ?`,
        )
        .get(lookoutId) as {
        told: number;
        waiting: number;
        already_there: number;
        quiet: number;
      };
      return {
        told: r.told,
        waiting: r.waiting,
        alreadyThere: r.already_there,
        endedQuietly: r.quiet,
      };
    },

    setState(id, state, reason) {
      writable('change a lookout');
      db.prepare(
        `UPDATE lookouts SET state = ?, state_reason = ? WHERE id = ?`,
      ).run(state, reason ?? null, id);
    },

    countLive() {
      const r = db
        .prepare(
          `SELECT count(*) n FROM lookouts
            WHERE ${LISTED} AND state IN ('active', 'broken')`,
        )
        .get() as { n: number };
      return r.n;
    },

    keys(lookoutId) {
      return (
        db
          .prepare(
            `SELECT key, status, first_seen_at, wait_until, fired_at
               FROM lookout_keys WHERE lookout_id = ? ORDER BY key`,
          )
          .all(lookoutId) as {
          key: string;
          status: KeyStatus;
          first_seen_at: number;
          wait_until: number | null;
          fired_at: number | null;
        }[]
      ).map((r) => ({
        key: r.key,
        status: r.status,
        firstSeenAt: r.first_seen_at,
        waitUntil: r.wait_until,
        firedAt: r.fired_at,
      }));
    },

    sourceState(lookoutId) {
      const r = db
        .prepare(
          `SELECT state_json FROM lookout_source_state WHERE lookout_id = ?`,
        )
        .get(lookoutId) as { state_json: string } | undefined;
      return r ? { state: JSON.parse(r.state_json) as unknown } : null;
    },

    commitPass(input) {
      writable('record a lookout pass');
      db.transaction(() => {
        const at = opts.now();
        const upsert = db.prepare(
          `INSERT INTO lookout_keys(lookout_id, key, status, first_seen_at, wait_until, fired_at, gone_at, firing_id)
           VALUES(@lookoutId, @key, @status, @firstSeenAt, @waitUntil, @firedAt, @goneAt, @firingId)
           ON CONFLICT(lookout_id, key) DO UPDATE SET
             status = excluded.status,
             wait_until = CASE WHEN @hasWait THEN excluded.wait_until ELSE wait_until END,
             fired_at = CASE WHEN @hasFired THEN excluded.fired_at ELSE fired_at END,
             gone_at = CASE WHEN @hasGone THEN excluded.gone_at ELSE gone_at END,
             firing_id = CASE WHEN @hasFiring THEN excluded.firing_id ELSE firing_id END`,
        );
        for (const c of input.keyChanges) {
          upsert.run({
            lookoutId: input.lookoutId,
            key: c.key,
            status: c.status,
            firstSeenAt: c.firstSeenAt ?? at,
            waitUntil: c.waitUntil ?? null,
            firedAt: c.firedAt ?? null,
            hasWait: c.waitUntil !== undefined ? 1 : 0,
            hasFired: c.firedAt !== undefined ? 1 : 0,
            goneAt: c.goneAt ?? null,
            firingId: c.firingId ?? null,
            hasGone: c.goneAt !== undefined ? 1 : 0,
            hasFiring: c.firingId !== undefined ? 1 : 0,
          });
        }
        // The WHERE keeps an unchanged key from being updated at all, so no
        // trigger runs and nothing is shipped to followers.
        const text = db.prepare(
          `UPDATE lookout_keys SET title = @title, detail = @detail, doc_id = @docId
            WHERE lookout_id = @lookoutId AND key = @key
              AND (title IS NOT @title OR detail IS NOT @detail OR doc_id IS NOT @docId)`,
        );
        for (const t of input.keyText ?? []) {
          text.run({ lookoutId: input.lookoutId, ...t });
        }
        // Always leave a row: its presence is what says "a pass has completed".
        // Without new state an existing one is kept; a first one is `null`.
        db.prepare(
          `INSERT INTO lookout_source_state(lookout_id, state_json) VALUES(?, ?)
           ON CONFLICT(lookout_id) DO ${
             input.sourceState !== undefined
               ? 'UPDATE SET state_json = excluded.state_json'
               : 'NOTHING'
           }`,
        ).run(input.lookoutId, JSON.stringify(input.sourceState ?? null));
        const f = input.firing;
        if (f) {
          db.prepare(
            `INSERT INTO lookout_firings(id, lookout_id, version, at, status, told,
               items_json, title, body)
             VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            f.id,
            f.lookoutId,
            f.version,
            f.at,
            f.status,
            f.told,
            JSON.stringify(f.items),
            f.title,
            f.body,
          );
        }
      })();
    },

    finishFiring(id, patch) {
      writable('finish a lookout firing');
      db.prepare(
        `UPDATE lookout_firings SET status = ?, attention_id = ?, note = ? WHERE id = ?`,
      ).run(patch.status, patch.attentionId ?? null, patch.note ?? null, id);
    },

    firing(id) {
      const r = db
        .prepare(`SELECT * FROM lookout_firings WHERE id = ?`)
        .get(id) as FiringRow | undefined;
      return r ? toFiring(r) : null;
    },

    pendingFirings() {
      return (
        db
          .prepare(
            `SELECT * FROM lookout_firings WHERE status = 'pending' ORDER BY at, rowid`,
          )
          .all() as FiringRow[]
      ).map(toFiring);
    },

    firings(lookoutId, limit) {
      return (
        db
          .prepare(
            `SELECT * FROM lookout_firings WHERE lookout_id = ?
              ORDER BY at DESC, rowid DESC LIMIT ?`,
          )
          .all(lookoutId, limit) as FiringRow[]
      ).map(toFiring);
    },

    firingAttentionIds(lookoutId) {
      return (
        db
          .prepare(
            `SELECT id, attention_id FROM lookout_firings WHERE lookout_id = ?`,
          )
          .all(lookoutId) as { id: string; attention_id: string | null }[]
      ).map((r) => r.attention_id ?? `core.lookouts:${r.id}`);
    },

    runtime(id) {
      const r = db
        .prepare(`SELECT * FROM lookout_runtime WHERE lookout_id = ?`)
        .get(id) as
        | {
            next_run_at: number | null;
            last_check_at: number | null;
            last_result: string | null;
            last_outcome: LookoutCheckOutcome | null;
            errors: number;
          }
        | undefined;
      return r
        ? {
            nextRunAt: r.next_run_at,
            lastCheckAt: r.last_check_at,
            lastResult: r.last_result,
            lastOutcome: r.last_outcome,
            errors: r.errors,
          }
        : null;
    },

    setRuntime(id, patch) {
      writable('update lookout bookkeeping');
      db.transaction(() => {
        db.prepare(
          `INSERT OR IGNORE INTO lookout_runtime(lookout_id) VALUES(?)`,
        ).run(id);
        const cols: [keyof LookoutRuntime, string][] = [
          ['nextRunAt', 'next_run_at'],
          ['lastCheckAt', 'last_check_at'],
          ['lastResult', 'last_result'],
          ['lastOutcome', 'last_outcome'],
          ['errors', 'errors'],
        ];
        for (const [k, col] of cols) {
          if (patch[k] === undefined) continue;
          db.prepare(
            `UPDATE lookout_runtime SET ${col} = ? WHERE lookout_id = ?`,
          ).run(patch[k], id);
        }
      })();
    },

    logRun(id, line) {
      writable('log a lookout run');
      db.prepare(
        `INSERT INTO lookout_runs(lookout_id, at, line) VALUES(?, ?, ?)`,
      ).run(id, opts.now(), line);
    },

    runs(id, limit) {
      return db
        .prepare(
          `SELECT at, line FROM lookout_runs WHERE lookout_id = ?
            ORDER BY id DESC LIMIT ?`,
        )
        .all(id, limit) as { at: number; line: string }[];
    },

    markDue(ids) {
      writable('schedule lookouts');
      const at = opts.now();
      db.transaction(() => {
        const stmt = db.prepare(
          `INSERT INTO lookout_runtime(lookout_id, next_run_at) VALUES(?, ?)
           ON CONFLICT(lookout_id) DO UPDATE SET next_run_at = excluded.next_run_at`,
        );
        for (const id of ids) stmt.run(id, at);
      })();
    },

    earliestDue() {
      const r = db
        .prepare(
          `SELECT MIN(COALESCE(r.next_run_at, ?)) due
             FROM lookouts l LEFT JOIN lookout_runtime r ON r.lookout_id = l.id
            WHERE l.active_version IS NOT NULL AND l.deleted_at IS NULL
              AND l.state = 'active'`,
        )
        .get(opts.now()) as { due: number | null };
      return r.due;
    },

    prune({ firingsBefore, runsBefore, draftsBefore }) {
      writable('prune lookouts');
      db.transaction(() => {
        // A pending firing is a told-once promise `recover` still has to keep.
        db.prepare(
          `DELETE FROM lookout_firings WHERE at < ? AND status != 'pending'`,
        ).run(firingsBefore);
        db.prepare(`DELETE FROM lookout_runs WHERE at < ?`).run(runsBefore);
        const where = `active_version IS NULL AND created_at < ?`;
        db.prepare(
          `DELETE FROM lookout_versions WHERE lookout_id IN
             (SELECT id FROM lookouts WHERE ${where})`,
        ).run(draftsBefore);
        db.prepare(`DELETE FROM lookouts WHERE ${where}`).run(draftsBefore);
      })();
    },
  };
  return store;
}
