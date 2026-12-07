import type BetterSqlite3 from 'better-sqlite3';

import { SyncReadOnly } from '../core/sync/role';
import type {
  KeyStatus,
  Lookout,
  LookoutDefinition,
  LookoutFiring,
  LookoutItem,
  LookoutState,
  LookoutVersion,
} from './types';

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
  errors: number;
}

export interface KeyChange {
  key: string;
  status: KeyStatus;
  firstSeenAt?: number;
  waitUntil?: number | null;
  firedAt?: number | null;
}

export interface LookoutStore {
  saveDraft(input: {
    id: string;
    name: string;
    request: string;
    createdBy: { client: string | null; transport: string };
    endAt: number | null;
    version: Omit<LookoutVersion, 'lookoutId' | 'version' | 'createdAt'>;
  }): Lookout;
  activate(lookoutId: string, version: number): void;
  get(id: string): Lookout | null;
  list(): Lookout[];
  version(lookoutId: string, version: number): LookoutVersion | null;
  setState(id: string, state: LookoutState, reason?: string): void;
  softDelete(id: string): void;
  countLive(): number;
  keys(lookoutId: string): LookoutKey[];
  /** null until a pass has completed for the lookout; then the source's saved
   *  state (itself null when the source keeps none). */
  sourceState(lookoutId: string): { state: unknown } | null;
  commitPass(input: {
    lookoutId: string;
    keyChanges: KeyChange[];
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
  active_version: number | null;
  created_at: number;
  deleted_at: number | null;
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
  createdBy: { client: r.created_client, transport: r.created_transport },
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

  const store: LookoutStore = {
    saveDraft(input) {
      writable('save a lookout');
      return db.transaction((): Lookout => {
        const existing = getRow(input.id);
        if (existing) return toLookout(existing);
        const at = opts.now();
        db.prepare(
          `INSERT INTO lookouts(id, name, request, state, end_at, created_client,
             created_transport, active_version, created_at)
           VALUES(?, ?, ?, 'active', ?, ?, ?, NULL, ?)`,
        ).run(
          input.id,
          input.name,
          input.request,
          input.endAt,
          input.createdBy.client,
          input.createdBy.transport,
          at,
        );
        db.prepare(
          `INSERT INTO lookout_versions(lookout_id, version, created_at,
             definition_json, description, blocks_json, egress_json)
           VALUES(?, 1, ?, ?, ?, ?, ?)`,
        ).run(
          input.id,
          at,
          JSON.stringify(input.version.definition),
          input.version.description,
          JSON.stringify(input.version.blocks),
          JSON.stringify(input.version.egress),
        );
        return toLookout(getRow(input.id) as LookoutRow);
      })();
    },

    activate(lookoutId, version) {
      writable('activate a lookout');
      db.prepare(`UPDATE lookouts SET active_version = ? WHERE id = ?`).run(
        version,
        lookoutId,
      );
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
      };
    },

    setState(id, state, reason) {
      writable('change a lookout');
      db.prepare(
        `UPDATE lookouts SET state = ?, state_reason = ? WHERE id = ?`,
      ).run(state, reason ?? null, id);
    },

    softDelete(id) {
      writable('delete a lookout');
      db.prepare(`UPDATE lookouts SET deleted_at = ? WHERE id = ?`).run(
        opts.now(),
        id,
      );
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
          `INSERT INTO lookout_keys(lookout_id, key, status, first_seen_at, wait_until, fired_at)
           VALUES(@lookoutId, @key, @status, @firstSeenAt, @waitUntil, @firedAt)
           ON CONFLICT(lookout_id, key) DO UPDATE SET
             status = excluded.status,
             wait_until = CASE WHEN @hasWait THEN excluded.wait_until ELSE wait_until END,
             fired_at = CASE WHEN @hasFired THEN excluded.fired_at ELSE fired_at END`,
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
          });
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

    runtime(id) {
      const r = db
        .prepare(`SELECT * FROM lookout_runtime WHERE lookout_id = ?`)
        .get(id) as
        | {
            next_run_at: number | null;
            last_check_at: number | null;
            last_result: string | null;
            errors: number;
          }
        | undefined;
      return r
        ? {
            nextRunAt: r.next_run_at,
            lastCheckAt: r.last_check_at,
            lastResult: r.last_result,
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
        db.prepare(`DELETE FROM lookout_firings WHERE at < ?`).run(
          firingsBefore,
        );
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
