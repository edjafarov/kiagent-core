# A damaged search index repairs itself, and a stuck search cannot block other reads

Date: 2026-12-08. Status: approved in outline by the founder ("build the first two"); this is
the written design, revised after one Codex review round.

## Why

On 2026-12-07 and 2026-12-08 the founder's own leader (13 GB corpus) answered an MCP text
search with `fts5: corruption found reading blob … from table "documents_fts"`, each time
only after about 18 minutes inside one SQLite statement. The foreground read worker runs one
call at a time, so every other read waited behind it: a 3 KB `get` took 22 minutes and the
claude.ai connector gave up at 230 s. Nothing repaired the index; the next search that
touches the damage does the same again.

What exists today:

- `repairSearchIndex(db, now)` (`src/main/core/store/schema.ts`): FTS5 `rebuild` of
  `documents_fts` and `documents_tri`, at most once per 24 h (`meta.searchIndexRepairAt`,
  stamped before the rebuild starts), about 20 minutes on a 12 GB corpus, one writer
  transaction. Reached only through `store.repairSyncSearchIndex()` from the sync follower
  after a delta apply failed with `code === 'search-index'`.
- The foreground read plane (`src/main/core/reads.ts`, `store/read-proxy.ts`): one read-only
  DB worker thread; `withWriterFallback` retries a call on the WRITER when the reader fails
  with `DB_WORKER_CRASHED` / `DB_WORKER_DEAD`. `openDbInWorker` (`src/main/db/worker-client.ts`)
  supervises the worker and respawns it after a crash, with a crash-loop breaker.
- The worker bridge already carries an error's `code` across (`bridge.ts` serializes and
  restores it), so a SQLite code thrown inside the reader's `read` procedure reaches main.
- better-sqlite3 12 has no interrupt API. `worker.terminate()` cannot stop a thread that is
  inside a native SQLite call; the thread ends when the statement returns.

Why the index gets damaged is not known and is not part of this change.

## Goal

1. A text search costs its caller a bounded wait, and a search that does not finish does
   not delay other reads for longer than the search deadline.
2. When a read learns that the search index is damaged, the existing rebuild runs by itself,
   on a leader as well as on a copy, and callers are told what is happening.

Non-goals: finding the cause of the damage; a periodic integrity check; parallel readers;
wording in the app's own search UI; a time limit for reads other than `search`; a time
limit while reads run on the writer (reader failed to open or is dead).

Anti-goals: a timed-out or refused search ever being retried on the writer; a repair loop
(more than one rebuild per 24 h); an unbounded number of set-aside worker threads; a
verdict from before a successful repair switching search off again.

## Approaches considered

A. Run each search in a killable child process, as `query_sql` does (`core/mcp/sql-runner*`).
   A real kill, but a process start and a cold page cache per search; search is the hottest
   read. Rejected.
A2. Make the whole reader a long-lived killable child process, restarted on a timeout. A
   real kill and no set-aside threads, but it moves every foreground read (results of any
   size) from a worker thread onto process IPC and adds a second process lifecycle to boot,
   quit and the packaged apps. Too much change to the hottest path for this fix; and a
   killed search can never say whether the index was damaged. Rejected for now.
B. **Chosen.** Keep the read worker; give text search a deadline on the main side. On
   expiry the caller gets an error, the busy worker is set aside (it cannot be interrupted)
   and a fresh reader takes over. The set-aside worker's eventual answer is the proof of
   whether the index is damaged; a damaged verdict starts the existing rebuild.
   Cost, stated plainly: a set-aside statement keeps its connection, a CPU core and its WAL
   read snapshot until it returns, exactly as the same statement does today on the only
   reader. At most two exist at a time (S3).
C. On a timeout, run FTS5 `integrity-check` at once to get the verdict sooner. It is a
   write statement, scans the whole index (minutes on this corpus) and would hold the
   writer. Rejected.

## Design

### R. Reader replacement (`src/main/db/worker-client.ts`, `src/main/db/app-db.ts`)

R1. The handle returned by `openDbInWorker` gains
    `setAside(): { retire(): void; exited: Promise<void> } | null`. It detaches the current worker and its client
    from the handle and starts the normal respawn (`holdSqliteLoaded()` on that path as on
    every spawn):
    - the detached client is NOT marked dead: requests already sent to it stay pending and
      settle from the old worker whenever it answers. This is what carries the late verdict;
    - a set-aside does NOT count toward the crash-loop breaker (`restarts`);
    - calls made after `setAside()` park until the fresh worker is ready, as they do during
      a crash respawn today;
    - the detached worker is `unref()`'d. If it dies, its client is marked dead (its pending
      requests reject) but nothing is respawned and the live client is untouched;
    - `retire()` terminates the detached worker (not awaited by the caller; idempotent).
      `exited` resolves when that worker thread has really ended (its `exit` event), which
      can be later than `retire()`: another already-posted request may have started a
      statement on it.
    Returns `null`, and does nothing, while a respawn is in flight, after `close()`, or when
    permanently dead.

R2. `close()` on the handle keeps today's guarantee for the LIVE worker (terminated and
    awaited). Detached workers are terminated without awaiting: one that is inside a native
    statement releases its query-only connection when that statement returns. A detached
    worker is `unref()`'d (after `terminate()`, which re-refs it), so it does not keep the
    event loop alive. It does NOT let the process exit early: at process exit Node still
    joins a thread that is inside a native statement, so exit waits for that statement
    unless the host force-exits. That limitation is unchanged by this design (the single
    reader stuck in the same statement behaves the same today). This is the one place where
    "closed" no longer means "every handle released"; it is written into the `close()` doc
    comment.

### G. Search guard (new `src/main/core/store/search-guard.ts`, wired in `src/main/core/reads.ts`)

ONE guard instance per `openReads`, shared by every `readsFor(caller)` result. It has two
layers. Only `search` calls with non-blank `text` ("text searches") are treated specially;
a `search` without text never uses the index and passes through like any other method.

**Outer layer: admission and verdict** (wraps the output of `withWriterFallback`, so it
covers the reader route and the writer route alike).

G1. A text search is refused at once, before any database work, with
    `code: 'SEARCH_UNAVAILABLE'`, while:
    - a search-index repair is running, whoever started it (message: `the search index is
      being repaired; text search will work again when it finishes (about 20 minutes on a
      large library). Listing without search words still works`);
    - the last repair attempt the guard asked for was skipped or failed (message: `the
      search index is damaged and could not be repaired yet; listing without search words
      still works`). In memory only; a restart asks again.

G2. **Damage verdict.** An error from a text search counts as index damage when its `code`
    is `SQLITE_CORRUPT` or `SQLITE_CORRUPT_VTAB` (not the apply-only
    `SQLITE_CONSTRAINT_PRIMARYKEY`). The caller gets `code: 'search-index'` with the "being
    repaired" message of G1, and G3 runs. Any other error passes through unchanged.

G3. **Repair.** The store keeps an in-memory record around its one repair entry point
    (`repairSyncSearchIndex`, used by sync and by the guard):
    `searchIndexRepairState(): { running: boolean; lastRepairedAt: number | null }`
    (`lastRepairedAt` = when a rebuild last finished with `'repaired'` in this process).
    On a damage verdict for a search that was DISPATCHED at time `t`:
    - if `lastRepairedAt !== null && t <= lastRepairedAt`, or a repair is running: the
      verdict is stale or already being handled; nothing more is done;
    - otherwise the guard calls the repair once. `'repaired'` clears the damaged state;
      `'skipped'` or a throw sets the "could not be repaired yet" state of G1.
    The rebuild holds the writer for its whole duration, as it already does on a copy;
    reads keep working from the reader.

**Inner layer: deadline and set-aside** (wraps the reader proxy, INSIDE
`withWriterFallback`; its errors carry codes the fallback does not retry). Not in the path
when the fallback is sticky on the writer.

S1. **One text search at a time.** The guard keeps its own FIFO of text searches and
    dispatches one to the reader at a time, and only while the reader handle is open (not
    respawning: `isOpen()`, re-checked on `onWorkerRespawn`). A search is therefore never
    parked inside the worker client, where it could not be cancelled. Immediately before
    each dispatch the guard re-checks G1 (repair running / damaged), S3 (capacity) and S4
    (closed) and rejects the queued search instead of dispatching when one holds. When a
    dispatched search settles, its verdict (G2/G3) is processed BEFORE the next one is
    taken from the queue. Each search has two limits, both `SEARCH_DEADLINE_MS = 60_000`:
    - waiting: a search still in the guard's queue 60 s after it arrived rejects
      `code: 'SEARCH_UNAVAILABLE'`, message `search is busy; try again in a minute`, and is
      never dispatched;
    - running: counted from dispatch (it includes time behind ordinary reads inside the
      worker).
    So a text search answers or fails within 120 s of arriving.

S2. **On the running limit**: the caller rejects with `code: 'SEARCH_TIMEOUT'`, message
    `search exceeded its time limit (60 s); other reads continue`. The guard then calls
    `setAside()`. The original reader promise of that search is kept as the set-aside
    worker's verdict: when it settles, the guard logs the outcome, applies G2/G3 to it
    (with the search's dispatch time), and calls `retire()`. The worker counts as set aside
    (S3) until its `exited` resolves, not merely until the verdict.
    Ordinary reads that were in flight on the reader at that moment (the guard tracks every
    reader call it forwards, with method and arguments) are re-sent to the fresh reader and
    answered from there; their old promises are ignored. They are NOT pushed to the writer.

S3. **Capacity.** `MAX_SET_ASIDE = 2`. A text search is dispatched only while fewer than two
    workers are set aside; otherwise it is refused at once with `SEARCH_UNAVAILABLE`,
    message `search is busy: earlier searches did not finish; try again in a few minutes`.
    Because only one text search runs at a time and capacity is checked at dispatch, an
    admitted search can always be set aside. `setAside()` can then return `null` only when
    the reader died or was closed in the meantime; the timed-out caller is still rejected
    and nothing else is done.

S4. **Shutdown.** `close()` of the read plane marks the guard closed first: queued searches
    reject, late verdicts are ignored (no repair is started during or after shutdown), then
    the reader handle is closed (R2).

### L. Logging

Through the core logger passed to `openReads` (its `log` gains `'info'`), one line per
event: running limit hit (with the set-aside count), a refusal reason beginning and ending
(not every refused call), verdict of a set-aside worker (`finished after N s: ok | damaged
| error <code>`), repair start, repair result with its duration, stale verdict dropped. No
query text in any line.

### M. What MCP callers see

No change in `mcp/tools/search.ts`: `registry.ts` already returns a thrown tool error as
`isError` text, so the messages above reach the calling model as written. A batch `search`
starts its queries together (`Promise.all`); under the guard they run one at a time, and
the first one to reject fails the tool call while its siblings finish or are refused on
their own.

## Tests (each fails without its change)

Real collaborators: temp databases through the existing store and worker test helpers, a
real worker thread, the production read proxy. A statement that does not return is produced
by a test worker fixture that blocks one marked call (as the existing crash fixtures do);
the deadlines and the clock are injected.

- R1: after `setAside()` a new call is answered by a fresh worker; a request that was
  pending on the detached worker still settles with that worker's real answer; N set-asides
  in a row never produce `DB_WORKER_DEAD`; the detached worker dying rejects only its own
  pending requests and starts no respawn; `setAside()` during a respawn returns `null`.
- R2: `close()` returns while a detached worker is still blocked, and a subprocess that sets
  a blocked worker aside and closes the handle reaches `beforeExit` (its event loop is empty;
  the detached worker does not keep it alive). The test does not claim the process exits:
  Node's final teardown still waits for the blocked statement.
- S1: a second text search queued behind a slow one rejects `SEARCH_UNAVAILABLE` at the
  waiting limit and never reaches the reader; a search that arrives while the reader is
  respawning is not sent until the reader is ready, and one whose waiting limit passes
  during the respawn is never sent; a search queued before a repair starts (by sync, or by
  the running search's damage verdict) is refused at its turn, not dispatched; two callers obtained from `readsFor('mcp')`
  and `readsFor('renderer')` share one queue.
- S2: a search blocked past the running limit rejects `SEARCH_TIMEOUT`; a `document` read
  issued BEFORE the limit (queued behind the blocked search) and one issued after are both
  answered by the fresh reader, and the writer's methods are never called.
- S3: with two workers set aside a text search is refused without reaching the reader, an
  operators-only search answers, and after one set-aside worker has EXITED a text search
  is dispatched again; a set-aside worker whose search has answered but whose next
  already-posted read is still blocked keeps counting.
- G2 fast path: on a database whose `documents_fts` is damaged so that a MATCH read really
  throws a corrupt code (a fixture built for this; the orphan-segment fixture of
  `repair-search-index.test.ts` only breaks writes), through the production read worker and
  proxy: the search rejects `search-index`, the repair runs once, a search during it is
  refused, and after `'repaired'` the same search returns hits. The same for a damaged
  `documents_tri` reached through the fuzzy pass. A non-corrupt SQLite error does not
  start a repair.
- G2 late path: a set-aside worker whose blocked call finally fails with a corrupt code
  starts the repair; one that finally succeeds does not; either way the worker is retired.
- G3: `'skipped'` or a throw leaves text search refused with the "could not be repaired
  yet" message and later searches do not call the repair again. Two set-aside workers
  report damage, the first before and the second after a successful repair finished, the
  second having been dispatched before it finished: one repair call, search stays on.
  A repair started by sync refuses text searches while it runs.
- Writer mode (no reader): a corrupt text search starts the repair, and text searches are
  refused while it runs.
- S4: after `close()`, a late damaged verdict starts no repair.

## Left to the builder

Names; where the in-flight tracking of ordinary reads lives (guard or proxy); how the read
corruption fixture damages the index (it must fail on read with the production SQLite
build); exact log wording.
