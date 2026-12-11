/**
 * v28 adds the lookout page and edit columns. It must open a database that
 * already ran v26/v27 with lookouts in it (a dev profile), a fresh one, and
 * harmlessly run again.
 */
import Database from 'better-sqlite3';

import { migrate } from '../schema';

const COLUMNS: Record<string, string[]> = {
  lookouts: ['edit_of', 'base_version'],
  lookout_versions: ['display_json', 'steps_json', 'request', 'recipe'],
  lookout_keys: ['title', 'detail', 'doc_id', 'gone_at', 'firing_id'],
};

const columnsOf = (db: Database.Database, table: string): string[] =>
  (
    db.prepare(`SELECT name FROM pragma_table_info(?)`).all(table) as {
      name: string;
    }[]
  ).map((r) => r.name);

const schemaVersion = (db: Database.Database): string =>
  (
    db.prepare(`SELECT value FROM meta WHERE key='schemaVersion'`).get() as {
      value: string;
    }
  ).value;

/** A database as v27 left it: the v28 columns removed, the version set back. */
function atV27(): Database.Database {
  const db = new Database(':memory:');
  migrate(db);
  for (const [table, cols] of Object.entries(COLUMNS)) {
    for (const c of cols) db.exec(`ALTER TABLE ${table} DROP COLUMN ${c}`);
  }
  db.prepare(`UPDATE meta SET value = '27' WHERE key = 'schemaVersion'`).run();
  return db;
}

describe('schema v28 (lookout pages and edits)', () => {
  const dbs: Database.Database[] = [];
  afterEach(() => {
    for (const d of dbs) if (d.open) d.close();
    dbs.length = 0;
  });

  it('a fresh database has every new column', () => {
    const db = new Database(':memory:');
    dbs.push(db);
    migrate(db);
    for (const [table, cols] of Object.entries(COLUMNS)) {
      expect(columnsOf(db, table)).toEqual(expect.arrayContaining(cols));
    }
    expect(Number(schemaVersion(db))).toBeGreaterThanOrEqual(28);
  });

  it('upgrades a v27 database with a lookout, versions, keys and a firing, keeping them readable and filling each version request from its lookout', () => {
    const db = atV27();
    dbs.push(db);
    expect(columnsOf(db, 'lookout_versions')).not.toContain('request');
    db.exec(`
      INSERT INTO lookouts(id, name, request, state, created_transport, active_version, created_at)
        VALUES('lk1', 'Watch', 'tell me if nobody replies', 'active', 'stdio', 2, 100);
      INSERT INTO lookout_versions VALUES('lk1', 1, 100, '{"a":1}', 'one', '[]', '[]');
      INSERT INTO lookout_versions VALUES('lk1', 2, 200, '{"a":2}', 'two', '[]', '[]');
      INSERT INTO lookout_keys VALUES('lk1', 'k1', 'fired', 100, NULL, 150);
      INSERT INTO lookout_firings VALUES('f1', 'lk1', 1, 150, 'told', 'push', '[]', 'T', NULL, NULL, NULL);
    `);
    migrate(db);
    expect(schemaVersion(db)).toBe('28');
    for (const [table, cols] of Object.entries(COLUMNS)) {
      expect(columnsOf(db, table)).toEqual(expect.arrayContaining(cols));
    }
    expect(
      db
        .prepare(
          `SELECT version, description, request, display_json, steps_json, recipe
             FROM lookout_versions ORDER BY version`,
        )
        .all(),
    ).toEqual([
      {
        version: 1,
        description: 'one',
        request: 'tell me if nobody replies',
        display_json: null,
        steps_json: null,
        recipe: null,
      },
      {
        version: 2,
        description: 'two',
        request: 'tell me if nobody replies',
        display_json: null,
        steps_json: null,
        recipe: null,
      },
    ]);
    expect(
      db
        .prepare(
          `SELECT key, status, fired_at, title, firing_id FROM lookout_keys`,
        )
        .get(),
    ).toEqual({
      key: 'k1',
      status: 'fired',
      fired_at: 150,
      title: null,
      firing_id: null,
    });
    expect(db.prepare(`SELECT id FROM lookout_firings`).all()).toEqual([
      { id: 'f1' },
    ]);
  });

  it('running it again changes nothing', () => {
    const db = atV27();
    dbs.push(db);
    migrate(db);
    db.prepare(
      `INSERT INTO lookouts(id, name, request, state, created_transport, created_at)
       VALUES('lk1', 'W', 'ask', 'active', 'stdio', 1)`,
    ).run();
    db.prepare(
      `INSERT INTO lookout_versions(lookout_id, version, created_at, definition_json,
         description, blocks_json, egress_json, request)
       VALUES('lk1', 1, 1, '{}', 'd', '[]', '[]', 'kept')`,
    ).run();
    // Forced back to v27 with the columns in place: the guarded step must skip them.
    db.prepare(
      `UPDATE meta SET value = '27' WHERE key = 'schemaVersion'`,
    ).run();
    migrate(db);
    expect(schemaVersion(db)).toBe('28');
    expect(db.prepare(`SELECT request FROM lookout_versions`).get()).toEqual({
      request: 'kept',
    });
  });
});
