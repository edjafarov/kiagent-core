import type {
  Account,
  AccountId,
  AuthChannel,
  Credentials,
  Engine,
  FolderScopeUpdate,
  Session,
  Source,
  Worker,
  WorkLender,
  Connected,
} from '@shared/contracts';

import { createAccounts } from './accounts';
import { createConsumers } from './consumers';
import { createContext } from './context';
import { createProjection } from './projection';
import { createPull } from './pull';
import { type EngineDeps, type RedriveResult } from './shared';

export {
  abortable,
  declaredScopeIds,
  RECONCILE_STAGE_BATCH,
  REDRIVE_PAGE,
  REDRIVE_SAVE_EVERY_MS,
  SEED_PAGE,
  SUB_COMMIT_BYTES,
  SUB_COMMIT_DOCS,
  workerConsumerName,
} from './shared';
export type {
  AllowanceKind,
  EngineDeps,
  LogSink,
  RedriveResult,
  WorkerWithMissed,
} from './shared';

/** The engine, composed from its parts: account lifecycle (`accounts.ts`),
 *  the pull loop (`pull.ts`), the feed's consumers (`consumers.ts`) and the
 *  projection (`projection.ts`), over one shared state (`context.ts`). What
 *  is left here is what spans them: what is running, and shutdown. */
export function createEngine(deps: EngineDeps): Engine & {
  /** Feed-consumer names of the currently attached workers. The consumers
   *  table also keeps rows of retired workers (e.g. an old version), whose
   *  frozen cursors must not count as pending work. */
  activeConsumers(): string[];
  /** Another device runs whole jobs of the lendable workers it takes. */
  setWorkLender(l: WorkLender | null): void;
  /** A helper runs this worker's jobs right now. */
  lendsWork(worker: Worker): boolean;
  /** Re-drive a worker's deferred changes (scheduler calls this on cadence). */
  rerunDeferred(worker: Worker): Promise<RedriveResult>;
  /** Re-drive the changes the worker's `missed` query names: ones the feed
   *  passed without leaving an outcome. Nothing for a worker without one. */
  rerunMissed(worker: Worker): Promise<RedriveResult>;
  /** Stop every running handle (app shutdown). */
  stopAll(): Promise<void>;
  /** Persist an account's config; restarts its sync loop if one is running
   *  so the new config takes effect immediately. */
  updateConfig(
    accountId: AccountId,
    config: Record<string, unknown>,
  ): Promise<void>;
  /** Set one declared boolean option (`config.options.<key>`); restarts a
   *  running loop like updateConfig, but grants no reconcile allowance. */
  setOption(accountId: AccountId, key: string, value: boolean): Promise<void>;
  /** True while the account's pull loop is still executing; false once it
   *  settled (finished, gave up after retries, or was stopped). Cadence
   *  ticks consult this so they only START a pull, never replace one that
   *  is still going — for a socket-holding live source (WhatsApp) a
   *  replacement means a full re-login and a fresh history re-send. */
  isRunning(accountId: AccountId): boolean;
  /** Pause an account: abort any in-flight sync loop, THEN persist
   *  `status: 'paused'`. A status-only commit alone is not enough — a loop
   *  still pulling flips the status back on its next batch commit (the
   *  "backfill resumes itself after pause" bug), so the loop must be stopped
   *  first. A no-op teardown for an already-idle account. */
  pause(accountId: AccountId): Promise<void>;
  /** Explicitly resume a paused account: clear any pending pause intent and
   *  persist `status: 'connecting'` BEFORE the caller starts the loop —
   *  run() refuses paused/pausing accounts, so this is the one door back in.
   *  Returns the account carrying the new status (feed it to run()), or null
   *  if the account is gone. */
  resume(accountId: AccountId): Promise<Account | null>;
  /** Build a Session for a flow that is NOT the pull loop — today only
   *  `manageFolders`. `makeSession` is a closure inside createEngine, so
   *  without this verb the broker would have to re-implement the vault load
   *  and the expiring-token refresh, which is the one place a stale token
   *  must PROPAGATE rather than be swallowed (engine.ts:406-414). */
  session(
    account: Account,
    signal: AbortSignal,
    scope: string,
    /** Asked on every call for a login. On a read-only copy it answers with
     *  the leader's login, and nothing is refreshed or saved here; it answers
     *  `undefined` on a device that may write. */
    viaLeader?: () => Promise<Credentials | null> | undefined,
  ): Session;
  /** A usable login for an account, refreshed and saved here if it was due.
   *  For a copy that asked the leader: the warning it logs names the error's
   *  class and never its text, which may carry the login. */
  freshCredentialsQuiet(accountId: AccountId): Promise<Credentials | null>;
  /** Re-authenticate ONE existing account in place. Invariant 2: it may
   *  replace credentials and status, and must preserve config, cursor,
   *  folder roots and documents byte-for-byte — so it calls neither
   *  `connect()` (which upserts config through createAccount) nor
   *  `setAccountConfig`, and never grants a reconcile allowance.
   *
   *  `auth` is the caller's channel, not an `oauthClient` bag: the broker's
   *  channel already bakes the BYO client into `authUrl` (connect-broker.ts
   *  :109), exactly as `connect(source, auth)` relies on, and the engine has
   *  no OAuth profile registry to bake it with (EngineDeps, :41-52). See this
   *  task's contractConcerns — DECISIONS' frozen `reconnect(accountId,
   *  opts?)` lives on `broker.startReconnect`, which can honour it.
   *
   *  `signal` is the flow's abort signal — a cancel that lands after
   *  `reauthenticate()` resolves aborts BEFORE the first durable write, so
   *  cancel has nothing to compensate.
   *
   *  Restarting is the CALLER's move, mirroring `accounts:resume`
   *  (main.ts:457-464): a needsReauth account was skipped by boot's
   *  resumeAccounts, so it has no cadence job and needs `runAccount`, which
   *  lives in boot and would be a cycle from here. */
  reconnect(
    accountId: AccountId,
    auth: AuthChannel,
    signal?: AbortSignal,
  ): Promise<void>;
  /** The two halves of `connect` and of `reconnect`. The sign-in halves write
   *  nothing, so a read-only copy runs them; the commit halves run on the
   *  device that writes (a copy sends them to the leader). */
  connectAuth(source: Source, auth: AuthChannel): Promise<Connected>;
  /** `started` runs last, inside the same step as the commit: a caller that
   *  restarts the account passes it, so nothing queued behind the commit (a
   *  Remove) can run between the commit and the restart. */
  adopt(c: Connected, started?: (account: Account) => void): Promise<Account>;
  reauth(
    accountId: AccountId,
    auth: AuthChannel,
    signal?: AbortSignal,
  ): Promise<{ accountId: AccountId; credentials: Credentials | null }>;
  commitReauth(
    r: { accountId: AccountId; credentials: Credentials | null },
    started?: (account: Account) => void,
  ): Promise<void>;
  /** Apply a folder-scope edit the source computed: stop the loop, then ONE
   *  store transaction (config + cursor + archival of the roots the SOURCE
   *  named + a `changes` row per archived document) and a restart.
   *
   *  This is the ONLY door folder scope goes through. `updateConfig` refuses
   *  it (below): that path persists config BEFORE stopping anything, so the
   *  old loop keeps pulling under the new config and its next commit
   *  overwrites the transformed cursor.
   *
   *  R8/A-1: `update.archiveScopeRootIds` is FORWARDED VERBATIM. Core must
   *  never derive it — only the source knows whether a removed root's
   *  documents are still covered by a retained one, and a set-difference over
   *  `folderRoots` archives every row whose `scope_root_id` was frozen by
   *  `hashSkip` at some historical folder (314 of 316 on the real production
   *  account). An empty array is legal.
   *
   *  C-46/D5: `update.reattributeScopeRoots` is forwarded on exactly the same
   *  terms, and is where a removed-but-still-covered root belongs. An empty
   *  archive set is NOT the right way to say that — silence freezes a stale
   *  stamp no later save can match (C-46/D2, C-46/D3). Absent means none, and
   *  the coercion to `[]` for the store's required input happens at the call
   *  site below and nowhere else.
   *
   *  **C-28.2 — `expectedConfigJson` is a REQUIRED parameter, not something
   *  this function may fetch for itself.** It is the caller's snapshot of the
   *  account config taken when the picker OPENED, and it is the whole value of
   *  the store's compare-and-swap. Read here instead, it would be a baseline
   *  fetched after the caller's own staleness check, so a config write landing
   *  in between would be adopted as "expected" and then overwritten by
   *  `applyFolderScope`'s `UPDATE accounts SET config = ?`, with nobody told.
   *  Required rather than optional on purpose: an optional parameter with a
   *  re-read fallback re-introduces the bug the first time a caller forgets. */
  applyScope(
    accountId: AccountId,
    update: FolderScopeUpdate,
    expectedConfigJson: string,
  ): Promise<{ archived: number }>;
  /** Claim the account's single flow slot. Idempotent for the holder; throws
   *  AccountFlowBusyError for anyone else. Callers release in a `finally`. */
  claimAccountFlow(accountId: AccountId, flowId: string): void;
  /** Release the slot IF `flowId` still holds it — a late release from a
   *  settled flow must never free a slot its successor already took. */
  releaseAccountFlow(accountId: AccountId, flowId: string): void;
  /** True while any ACCOUNT loop is in its initial (or re-)backfill —
   *  synchronous, no DB read. Worker handles share `running` and are
   *  excluded by key. */
  syncing(): boolean;
} {
  const ctx = createContext(deps);
  const { running, activeRedrives, abortEvidenceReads } = ctx;

  const engine = {
    ...createAccounts(ctx),
    ...createPull(ctx),
    ...createConsumers(ctx),
    ...createProjection(ctx),

    syncing(): boolean {
      for (const [key, h] of running) {
        if (key.startsWith('account:') && h.syncing?.() === true) return true;
      }
      return false;
    },

    isRunning(accountId: AccountId): boolean {
      return running.get(`account:${accountId}`)?.active() ?? false;
    },

    async stopAll(): Promise<void> {
      ctx.stopping = true; // first: no re-drive may register from here on
      abortEvidenceReads();
      const redrives = [...activeRedrives];
      for (const r of redrives) r.abort.abort();
      await Promise.all([
        ...[...running.values()].map((h) => h.stop().catch(() => {})),
        ...redrives.map((r) => r.done),
      ]);
    },
  };
  ctx.engine = engine;

  return engine;
}
