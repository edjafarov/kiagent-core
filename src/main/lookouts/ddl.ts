/** Tables of lookouts (v26). The first five are copied to every device and
 *  written by the leader, parents first; `lookout_runtime` and `lookout_runs`
 *  are this device's own bookkeeping and stay local. */
export const LOOKOUTS_DDL = `
  CREATE TABLE IF NOT EXISTS lookouts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    request TEXT NOT NULL,
    state TEXT NOT NULL,
    state_reason TEXT,
    end_at INTEGER,
    created_client TEXT,
    created_transport TEXT NOT NULL,
    created_ext TEXT,
    active_version INTEGER,
    created_at INTEGER NOT NULL,
    deleted_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS lookout_versions (
    lookout_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    definition_json TEXT NOT NULL,
    description TEXT NOT NULL,
    blocks_json TEXT NOT NULL,
    egress_json TEXT NOT NULL,
    PRIMARY KEY (lookout_id, version)
  );
  CREATE TABLE IF NOT EXISTS lookout_keys (
    lookout_id TEXT NOT NULL,
    key TEXT NOT NULL,
    status TEXT NOT NULL,
    first_seen_at INTEGER NOT NULL,
    wait_until INTEGER,
    fired_at INTEGER,
    PRIMARY KEY (lookout_id, key)
  );
  CREATE TABLE IF NOT EXISTS lookout_source_state (
    lookout_id TEXT PRIMARY KEY,
    state_json TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS lookout_firings (
    id TEXT PRIMARY KEY,
    lookout_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    at INTEGER NOT NULL,
    status TEXT NOT NULL,
    told TEXT NOT NULL,
    items_json TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT,
    attention_id TEXT,
    note TEXT
  );
  CREATE INDEX IF NOT EXISTS lookout_firings_at ON lookout_firings(lookout_id, at);
  CREATE TABLE IF NOT EXISTS lookout_runtime (
    lookout_id TEXT PRIMARY KEY,
    next_run_at INTEGER,
    last_check_at INTEGER,
    last_result TEXT,
    last_outcome TEXT,
    errors INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS lookout_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lookout_id TEXT NOT NULL,
    at INTEGER NOT NULL,
    line TEXT NOT NULL
  );
`;
