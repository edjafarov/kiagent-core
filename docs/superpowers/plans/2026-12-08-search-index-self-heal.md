# Search index self-heal Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A text search has a bounded wait and cannot block other reads; a read that finds the search index damaged starts the existing rebuild.

**Architecture:** The read worker handle learns to set a busy worker aside and bring up a fresh one. A single search guard per read plane queues text searches one at a time with a deadline, sets the reader aside on expiry, keeps the old worker's answer as the damage verdict, and calls the store's one repair entry point. Refusal and verdict logic also covers reads that run on the writer.

**Tech Stack:** TypeScript, Node worker threads, better-sqlite3 12 (FTS5), jest.

**Spec:** `docs/superpowers/specs/2026-12-08-search-index-self-heal-design.md` (ids R1-R2, G1-G3, S1-S4, L, M). Read it first; this plan does not repeat its reasoning.

## Global Constraints

- Worktree: `~/work/kcore-fts-heal` only. Never touch `~/work/alpha-cent` or any other checkout. `node_modules` is a symlink: never run `npm install`, `npm ci` or a build.
- No `git commit`, `git stash`, `git reset`, `git rebase`, `git checkout` of files. Leave the work uncommitted.
- `SEARCH_DEADLINE_MS = 60_000` (waiting and running), `MAX_SET_ASIDE = 2`.
- Error codes, exact: `SEARCH_TIMEOUT`, `SEARCH_UNAVAILABLE`, `search-index`. Messages exactly as written in the spec (S1, S2, S3, G1).
- Damage codes on reads: `SQLITE_CORRUPT`, `SQLITE_CORRUPT_VTAB` only.
- A timed-out or refused search is never retried on the writer. A set-aside does not count toward the crash-loop breaker.
- No query text in log lines.
- Tests: real temp databases and real worker threads through the existing helpers (`src/main/db/__tests__/worker-test-env.ts`, fixtures in `src/main/db/__tests__/fixtures/`, `src/main/core/store/__tests__/read-proxy.test.ts` for the proxy style). Deadlines and clock are injected; wait for conditions, never for fixed times. No `jest.mock` of the store or the worker client.
- Run tests one file at a time: `npx jest -c jest.config.dev.js <path>`. Never the whole suite, never two jest runs at once.
- A new test must be seen failing before the code that makes it pass; say how in the report.

## Review Focus

- A worker that is set aside and later dies must not kill the live client or trigger a respawn (R1).
- A search that arrives or expires while the reader is respawning must never be dispatched late (S1).
- Capacity is held until the set-aside worker has exited, not until its verdict (S3).
- A damage verdict from a search dispatched before a successful repair finished must not switch search off (G3).
- `close()` must return, and the jest worker must exit, with a set-aside worker still blocked (R2, S4).

Each of these has a named test in the task that owns the code.

---

### Task 1: Set a reader worker aside (R1, R2)

**Files:**
- Modify: `src/main/db/worker-client.ts`, `src/main/db/app-db.ts` (the `AppDb` type)
- Create: `src/main/db/__tests__/fixtures/blocking-worker-entry.ts`
- Test: `src/main/db/__tests__/db-worker-set-aside.test.ts`

**Interfaces:**
- Produces, on the handle returned by `openDbInWorker` (optional member on `AppDb`, as `onWorkerRespawn` is):
  `setAside(): { retire(): void; exited: Promise<void> } | null`
- Produces the fixture: a worker entry that speaks the production bridge protocol (model it on `respawn-worker-entry.ts`) and serves `proc('read', {method, args})`; a call whose `args[0]` is `{ block: <SharedArrayBuffer> }` blocks in `Atomics.wait` on it until the test stores a non-zero value and notifies, then returns or throws what the marker says (`{ block, thenThrow?: { message, code } , thenReturn?: unknown }`). Every other call answers at once with `{ value: { worker: <threadId> }, execMs: 0 }` so a test can tell workers apart.

- [ ] **Step 1: Write the failing tests** in `db-worker-set-aside.test.ts`:
  - `a call made after setAside is answered by a fresh worker` (different `threadId`).
  - `a request pending on the set-aside worker settles with that worker's own answer` (release the block afterwards; the promise resolves with the old worker's value; same for a `thenThrow` with `code: 'SQLITE_CORRUPT_VTAB'`, asserting `code` on the rejection).
  - `ten set-asides in a row never make the handle DB_WORKER_DEAD`.
  - `a set-aside worker that dies rejects only its own pending request and starts no respawn` (the live worker's `threadId` is unchanged after; use the `onWorkerRespawn` listener count).
  - `setAside returns null during a respawn, after close, and when permanently dead`.
  - `exited resolves only after the worker thread has ended` (retire while blocked: `exited` still pending; release: resolves).
  - `close returns while a set-aside worker is still blocked` (and the test file finishes without `--forceExit`).
- [ ] **Step 2: Run** `npx jest -c jest.config.dev.js src/main/db/__tests__/db-worker-set-aside.test.ts`. Expected: FAIL, `setAside is not a function`.
- [ ] **Step 3: Implement `setAside`** in `openDbInWorker`: swap `worker`/`client` out, disarm the old worker's death handling so it marks only its own client dead, `unref()` it, start `respawn()` without pushing to `restarts`, keep a set of detached workers for `close()` (terminate, not awaited). Update the `close()` doc comment as R2 says.
- [ ] **Step 4: Run the same file.** Expected: PASS. Then run `src/main/db/__tests__/db-worker-respawn.test.ts` and `db-worker-read-role.test.ts`. Expected: PASS, unchanged.

### Task 2: The store knows whether a repair is running (G3)

**Files:**
- Modify: `src/main/core/store/store.ts`
- Test: `src/main/core/sync/__tests__/repair-search-index.test.ts` (add cases)

**Interfaces:**
- Produces on `CoreStore`: `searchIndexRepairState(): { running: boolean; lastRepairedAt: number | null }` (synchronous, in memory, per process). `repairSyncSearchIndex()` sets `running` for its whole duration and sets `lastRepairedAt = Date.now()` only when it resolves `'repaired'`. Concurrent callers of `repairSyncSearchIndex()` share one in-flight promise.

- [ ] **Step 1: Write the failing tests**: `running is true while the rebuild is in flight and false after`, `lastRepairedAt is set by 'repaired' and left alone by 'skipped' and by a throw`, `two concurrent calls run one rebuild`.
- [ ] **Step 2: Run** the test file. Expected: FAIL, `searchIndexRepairState is not a function`.
- [ ] **Step 3: Implement** in `store.ts` around the existing `repairSyncSearchIndex`. If `CoreStore` is mirrored in a contract or proxy list (grep `repairSyncSearchIndex` across `src`), add the new method everywhere that list requires.
- [ ] **Step 4: Run** the test file and `npx tsc -p tsconfig.typecheck.json --noEmit`. Expected: PASS, no type errors.

### Task 3: The search guard (G1-G3, S1-S4, L)

**Files:**
- Create: `src/main/core/store/search-guard.ts`
- Test: `src/main/core/store/__tests__/search-guard.test.ts`

**Interfaces:**
- Consumes: Task 1 `setAside`, Task 2 `searchIndexRepairState`.
- Produces:

```ts
export const SEARCH_DEADLINE_MS = 60_000;
export const MAX_SET_ASIDE = 2;
export interface SearchGuardDeps {
  /** The reader handle's slice the guard needs; null when no reader opened. */
  reader: {
    isOpen(): boolean;
    onWorkerRespawn(listener: () => void): () => void;
    setAside(): { retire(): void; exited: Promise<void> } | null;
  } | null;
  repair(): Promise<'repaired' | 'skipped'>;
  repairState(): { running: boolean; lastRepairedAt: number | null };
  log(level: 'info' | 'warn' | 'error', msg: string): void;
  now(): number;
  setTimer(fn: () => void, ms: number): () => void; // returns cancel
  deadlineMs?: number;
}
export interface SearchGuard {
  /** Inner layer: wraps the reader proxy factory's output (inside the writer fallback). */
  guardReader(proxy: Query): Query;
  /** Outer layer: wraps the router's output (reader and writer routes). */
  guardRoute(route: Query): Query;
  close(): void;
}
export function createSearchGuard(deps: SearchGuardDeps): SearchGuard;
```

  Both wrappers are built with `queryFromInvoker` from `read-proxy.ts`. A "text search" is `method === 'search'` with `args[0].text` non-blank after trim. State (queue, set-aside count, damaged flag) lives in the guard, shared by every wrapper it hands out.

- [ ] **Step 1: Write the failing tests** against a real blocking reader (the Task 1 fixture behind `openDbInWorker` + `createReadProxy`) and a recording writer `Query` built with `queryFromInvoker`; `repair`, `repairState`, `now`, `setTimer` are test doubles the test drives by hand. One test per bullet of the spec's Tests section for S1, S2, S3, G2 late path, G3, writer mode and S4, named after the behaviour, plus:
  - `a search that arrives while the reader is respawning is sent only when it is ready`,
  - `a search whose waiting limit passes during a respawn is never sent`,
  - `a search queued before a repair starts is refused at its turn`,
  - `a set-aside worker whose search answered but whose next read still blocks keeps counting`,
  - `an ordinary read in flight when the limit hits is answered by the fresh reader and the writer is never called`,
  - `log lines carry no query text` (search for the query string in every logged line).
- [ ] **Step 2: Run** `npx jest -c jest.config.dev.js src/main/core/store/__tests__/search-guard.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement `createSearchGuard`.** The order inside "a dispatched search settled" is fixed: classify (G2) → decide repair (G3) → then pump the queue. The repair call is fire-and-forget from the search's point of view (the caller is rejected at once); its completion updates the damaged flag and pumps the queue.
- [ ] **Step 4: Run the test file.** Expected: PASS.

### Task 4: Wire it in, and prove it on a really damaged index (G2 fast path, M)

**Files:**
- Modify: `src/main/core/reads.ts`, `src/main/core/boot.ts` (pass `repair`, `repairState` and an `'info'`-capable log to `openReads`), `src/main/core/store/read-proxy.ts` only if a hook is needed to place `guardReader` between the fallback and `createReadProxy`
- Test: `src/main/core/__tests__/reads-search-guard.test.ts` (new), existing `src/main/db/__tests__/db-worker-read-role.test.ts` and `src/main/core/store/__tests__/read-proxy.test.ts` must stay green

**Interfaces:**
- Consumes: Task 3 `createSearchGuard`.
- `openReads` deps gain `repair`, `repairState`, and `log(level: 'info' | 'warn' | 'error', msg)`. One guard per `openReads`; `reads` and every `readsFor(caller)` go through `guardRoute(router.for(caller))`, and the proxy factory given to `withWriterFallback` returns `guardReader(createReadProxy(...))`. `close()` closes the guard first, then the reader.

- [ ] **Step 1: Build the read-corruption fixture** as a helper in the test file: a temp corpus with a few hundred documents written through the real store, then damage `documents_fts` so that a `MATCH` read through the production read worker rejects with `SQLITE_CORRUPT` or `SQLITE_CORRUPT_VTAB` (for example overwrite leaf blobs in `documents_fts_data` with `zeroblob`; find what the production SQLite build actually fails on and assert the code). The same for `documents_tri` reached through the fuzzy pass (a query whose exact pass is short). If one of the two tables cannot be made to fail on read after a real attempt, say so in the report with what was tried; do not fake it.
- [ ] **Step 2: Write the failing tests** through `openReads` with the real store's `repairSyncSearchIndex` / `searchIndexRepairState`:
  - `a text search on a damaged index rejects search-index, the index is rebuilt once, and the same search then returns hits`,
  - `a text search during the rebuild is refused SEARCH_UNAVAILABLE and a listing without text answers`,
  - `a damaged trigram index reached through the fuzzy pass is repaired the same way`,
  - `a non-corrupt SQLite error starts no repair`,
  - `with no reader (writer mode) a corrupt text search starts the repair`.
- [ ] **Step 3: Run** the new file. Expected: FAIL (the search rejects with the raw SQLite error and nothing repairs).
- [ ] **Step 4: Wire the guard** in `reads.ts` and `boot.ts`.
- [ ] **Step 5: Run** the new file, then `read-proxy.test.ts`, `db-worker-read-role.test.ts`, `src/main/core/mcp/__tests__` files that mention `search` (one at a time), then `npx tsc -p tsconfig.typecheck.json --noEmit` and `npx eslint` on the changed files. Expected: all PASS, no type or lint errors.

## After the tasks

Full `npm test`, `npm run typecheck`, `npm run lint` in this worktree (one at a time), then a Codex review of the whole diff against the spec.
