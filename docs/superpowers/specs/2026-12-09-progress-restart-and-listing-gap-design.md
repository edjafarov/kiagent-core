# A re-import counts from zero, and a live source that misses items says so

Date: 2026-12-09. Branch `fix/progress-and-listing-gap` (off dev `43db5e73`).
Asked for by the founder after a customer report; two independent parts.

## Why

A customer's Microsoft 365 account showed progress `{"done": 7455, "totalEstimate": 589}`
and status "live" while about 95% of the mailbox's older mail was not indexed.

1. **Progress.** `pull.ts` seeds `progressDone` from the stored `account.progress` whenever
   the account has a cursor. A connector that restarts its own enumeration (ms365 does on a
   generation bump) starts a new backfill with a non-null cursor, so `done` keeps growing
   across backfills while `totalEstimate` is replaced by each one.
2. **Silent gap.** Nothing compares what a source says exists with what is indexed. The
   reconcile pass already stages the source's full listing and counts documents the listing
   lacks (to archive them); it never counts listed items that have no document. And the
   Sources screen shows nothing for a `live` account even when `last_error` is set.

## Goal

- A backfill that starts after an earlier one finished counts from zero, so `done` and
  `totalEstimate` describe the same backfill. A backfill interrupted by a restart, a pause
  or an error keeps its count.
- For a source that declares its listing exact, a live account whose listing holds clearly
  more items than the index, on two passes in a row, carries a notice on the account, and
  the Sources screen shows it.

Non-goals: fetching the missing items (the connector's job; ms365 3.6.0 does it at first
read); the date range of `digital_memory_info`; showing other reconcile errors on a live
account.

Anti-goals: a false notice on a source whose listing is a superset of what it indexes
(imap lists every UID and skips automated mail); a notice while a source is legitimately
catching up; any change to what reconcile archives.

## Approaches (gap)

A. Let a connector raise a notice itself (new Session verb). Each connector would need its
   own counting; the one that has the bug is the one that would not report it.
B. **Chosen.** Core counts listed-but-missing in the reconcile diff it already runs, for
   sources that opt in with a descriptor flag. One implementation, independent of the
   connector's pull logic, and it would have caught this case on the first day.
C. Same as B for every reconciling source. Rejected: imap's listing is a superset by design.

## Design

### P. Progress

P1. `AccountProgress` gains `complete?: true`: "the backfill this counted has reached live;
    the next backfill starts over. UI ignores it."

P2. In `createPull().run`, where `progressDone`/`progressEstimate` are seeded from
    `fresh.progress`: remember `restart = fresh.progress?.complete === true ||
    fresh.status === 'live'` (the status arm covers progress written before this change).
    On the first batch of the run with `phase === 'backfill'`, if `restart`, set
    `progressDone = 0` and `progressEstimate = undefined` before computing that batch's
    progress; then `restart = false`. A fresh account (cursor null) is unchanged.

P3. Mark the end: the first commit of a run that carries status `live` while the stored
    progress is open (exists and is not `complete`, or a backfill batch was tracked in this
    run) writes `progress: { done, totalEstimate, itemBased: true, complete: true }` with
    the current counters. That is the last sub-commit of a `live`-phase batch whose
    `trackProgress` is false, or the clean-finish commit after the pull stream ends,
    whichever comes first. Written once per run.

### G. Listing gap

G1. `SourceDescriptor.listsEveryItem?: boolean` (contracts): "`reconcile()` lists exactly
    the items `pull()` indexes: every listed ref becomes a document of that external id and
    type. Lets core notice items that exist at the source and are not indexed. Leave it off
    when the listing can include items the source skips."

G2. `ReconcileCounts.missingCount`: staged refs of the account with no live document
    (`archived_at IS NULL`) of the same `(account_id, external_id, type)`. Computed in
    `reconcileDiff` with one anti-join over `reconcile_listing` (the unique index on
    documents serves it).

G3. `reconcilePass` gets the account's status at the start of the cycle and the source
    descriptor. A pass is **short** when all hold: the descriptor has `listsEveryItem`, the
    status at cycle start was `live`, the pass completed without a refusal or error, and
    `missingCount > max(LISTING_GAP_MIN = 50, listedCount * LISTING_GAP_RATIO = 0.02)`.
    The engine keeps, in memory per account, whether the previous completed pass was short.
    - short, previous not short: log `warn` "<missing> of <listed> items listed by the
      source are not indexed (first sighting)"; end the pass as healthy (clears a reconcile
      error as today).
    - short, previous short: log `warn` and record on the account
      `LISTING_GAP_PREFIX + "<missing> of <listed> items at the source are not in the index. Sync is not picking them up."`
      through the pass's existing `finish()` channel.
    - not short: healthy as today (clears the notice); forget the streak.
    A pass that is refused, fails or is aborted leaves the streak as it was.
    Two passes because a pass runs at the start of a cycle, concurrently with the pull that
    may be catching up (a folder just added); by the next cycle that pull has finished.

G4. `LISTING_GAP_PREFIX = 'reconcile: incomplete: '` lives beside `RECONCILE_ERROR_PREFIX`
    (it starts with it, so the existing scoped clearing applies) and is exported where the
    renderer can import it (shared).

G5. Sources screen (`src/renderer/screens/Sources/source-status.ts`): a `live` account
    whose `lastError` starts with `LISTING_GAP_PREFIX` returns `label: 'Incomplete'`, a
    warning tone (the existing non-error attention tone of `StatusTone`; if there is none,
    `'err'`), `fixes: []`, and `problem: { kind: 'Warning', title: 'Some items are not
    indexed', sub: <the text after the prefix> }`. Every other live account is unchanged.
    The list row and the source page then show it through their existing use of
    `sourceStatus` (verify where `label`/`problem` are rendered; `SourceProblem` returns
    null for empty `fixes`, so the page's problem line must not depend on it).

## Tests (each fails without its change)

- P2: an account that finished a backfill (stored `progress {done: 40, totalEstimate: 40,
  complete: true}`, status live, cursor set) whose source starts a new backfill of 3 items
  with `estimateTotal: 3` ends with `done: 3, totalEstimate: 3`. Same with the legacy shape
  (no `complete`, status live).
- P2: a backfill resumed mid-way (status `backfilling`, progress `{done: 10,
  totalEstimate: 40, itemBased: true}`) continues from 10.
- P3: after a backfill reaches live, stored progress has `complete: true`; a paused-then-
  resumed account that then restarts a backfill still counts from zero.
- G2: `reconcileDiff` reports `missingCount` for listed refs with no document, and does not
  count a ref whose only document is archived as present.
- G3: opt-in source, live, 100 listed / 0 indexed: first pass no account error, second pass
  sets the notice text exactly; a third pass with everything indexed clears it.
- G3: without `listsEveryItem` nothing is ever recorded; with status `backfilling` at cycle
  start nothing is recorded; below the threshold (100 listed, 50 missing is not above 50;
  10,000 listed, 200 missing is not above 2%) nothing is recorded.
- G5: `sourceStatus` for a live account with the notice returns the label and the problem
  text; a live account with another `lastError` returns `label: null`.

## Changed in review (2026-12-09)

- **P2 is gated by the source.** Resetting on every new backfill broke sources that import
  only what is new against a whole-account estimate (local-folder, imap: a root just added
  read "100 / 1100"). `Batch.recount?: true` (contracts, wire batch, extension host) says a
  backfill emits the account again; only then, and only when the backfill starts after a
  finished one, does the count restart. Decided by the backfill's first batch. Without the
  flag a later backfill adds to the stored count, as before. ms365 has to set it.
- **P3 also marks a tracked live batch.** A watcher that ends its enumeration with a `live`
  batch carrying an estimate and never ends its stream gets the `complete` mark on that
  batch, counting its items.
- **G2 is asked for.** `reconcileDiff(accountId, startSeq, countMissing)` counts missing
  refs only when the engine will use the number (opted-in source, live account): it is one
  index probe per listed ref, and a listing can hold millions.
