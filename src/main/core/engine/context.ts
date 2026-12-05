// The state the parts of one engine share: what runs, what is in a
// transition, and the session every flow is handed.

import type {
  Account,
  AccountId,
  AuthChannel,
  Credentials,
  Handle,
  Session,
  Source,
  Connected,
} from '@shared/contracts';

import { NOOP_ADMISSION } from '../admission';
import { freshCredentials } from './fresh-credentials';
import { isResting } from './resting';
import { type EngineDeps, type AllowanceKind } from './shared';

/** The verbs the parts call on the engine itself. They go through the
 *  composed object, so a wrapper installed on it (the sync role's gate on
 *  `run`) also holds for a restart the engine makes on its own. */
export interface EngineSelf {
  run(account: Account): Handle;
  connectAuth(source: Source, auth: AuthChannel): Promise<Connected>;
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
}

export function createContext(deps: EngineDeps) {
  const { store, logs } = deps;
  const admission = deps.admission ?? NOOP_ADMISSION;
  const running = new Map<
    string,
    { stop(): Promise<void>; active(): boolean; syncing?(): boolean }
  >();
  /** Re-drives in flight: `stopAll` aborts and drains them (#147 §4). */
  const activeRedrives = new Set<{
    abort: AbortController;
    done: Promise<void>;
  }>();
  /** Set by `stopAll` before anything else: a scheduler callback that
   *  finished its deferred-work probe after shutdown began must not launch
   *  an untracked re-drive. Never cleared — `stopAll` is shutdown. */
  // (`stopping` is a field of the context: see below)
  /** Consumer names of attached workers (a subset of `running`'s keys, which
   *  also hold account loops). */
  const attachedWorkers = new Set<string>();
  /** Accounts with a pause in flight: set BEFORE pause() aborts the loop,
   *  cleared only after the 'paused' status commit lands. run() consults it
   *  so the cadence-tick supervisor (or sync-now) can't resurrect the loop
   *  inside the stop-to-commit window — the tick reads isRunning=false and a
   *  still-stale 'backfilling' there and would otherwise restart the loop,
   *  whose batch commits then overwrite 'paused' (the v0.45.0 bug through a
   *  different door). */
  const pauseIntents = new Set<AccountId>();
  /** Accounts whose config just changed (updateConfig, re-connect): the NEXT
   *  reconcile pass may exceed the mass-archive breaker — removing a
   *  local-folder root or re-scoping an account legitimately archives big
   *  fractions of the corpus. Consumed (deleted) when the pass starts. */
  const reconcileAllowances = new Map<AccountId, AllowanceKind>();
  // A merge never downgrades: a pending `full` outlives a later `ratio`.
  const grantAllowance = (id: AccountId, kind: AllowanceKind): void => {
    if (reconcileAllowances.get(id) !== 'full')
      reconcileAllowances.set(id, kind);
  };
  const takeAllowance = (id: AccountId): AllowanceKind | undefined => {
    const kind = reconcileAllowances.get(id);
    reconcileAllowances.delete(id);
    return kind;
  };

  /** The ONE account-scoped flow allowed at a time: reconnect and
   *  manage-folders cannot overlap on one account (spec invariant 13). Keyed
   *  by account, valued by the flowId that holds it — process-local, like
   *  `running` and `pauseIntents`, and released in the flow's own finally.
   *
   *  `connect-broker.start()` deliberately does NOT claim this: `start` is
   *  handed a sourceId and has no account id until `connect()` has already
   *  returned and `createAccount` has upserted, so a lock taken there would
   *  be taken after the write it was supposed to order. See the ruling in the
   *  task notes — the residual connect-vs-manage race is DETECTED by
   *  applyScope's `expectedConfigJson` guard, not silently lost, and A-4
   *  removes the only two-click UI path (local-folder "add another folder")
   *  that reached it. */
  const activeByAccount = new Map<AccountId, string>();

  /** **C-28.1 — the account TRANSITION intent, and it is NOT `activeByAccount`.**
   *  `activeByAccount` above is the UI-level lock: one flow per account, held
   *  by the broker for as long as a picker modal is open — minutes. This one
   *  is the engine-level mutex: held only across the few hundred milliseconds
   *  in which an account is torn down, rewritten and restarted, and it is the
   *  ONLY one `run()` consults.
   *
   *  Why `run()` must consult THIS and never `activeByAccount`: `applyScope`
   *  restarts the account from inside the flow, while the broker still holds
   *  `activeByAccount[accountId] = flowId`. A `run()` that refused on the flow
   *  lock would refuse the restart the flow itself is making, and the account
   *  would sit at its new scope with no loop and no scheduled wakeup.
   *
   *  Why it exists at all: without it ANY restart path — `updateConfig`, a
   *  cadence tick's start-if-idle supervisor (`boot.ts:180-205`), sync-now —
   *  can install a REPLACEMENT loop in the window between `applyScope`'s
   *  `stop()` and its store transaction. `running.has(key)` is still true for
   *  most of that window (a handle deletes its own map entry only at the END
   *  of `stop()`), so `updateConfig`'s `if (!running.has(...)) return;` gate
   *  waves it straight through. The replacement loop's first batch commit then
   *  writes `cursor` — over the cursor `applyFolderScope` just transformed —
   *  so the newly added roots never backfill and the removed roots' pages are
   *  re-pulled. The config CAS cannot see any of it: an ordinary pull commit
   *  does not touch `config`. Same shape as `pauseIntents` above, same reason:
   *  a durable-state read is stale for exactly as long as a transition lasts. */
  const transitionIntents = new Set<AccountId>();
  const evidenceReads = new Map<AccountId, Set<AbortController>>();
  const abortEvidenceReads = (accountId?: AccountId): void => {
    const sets = accountId
      ? [evidenceReads.get(accountId)]
      : [...evidenceReads.values()];
    for (const set of sets)
      for (const controller of set ?? []) controller.abort();
  };

  /** Stop an account's loop for a transition, reporting whether there WAS one.
   *  `restoreLoopAfterFailure` needs that answer — restarting an account that
   *  had no loop would silently start syncing something the user had stopped. */
  const stopForTransition = async (accountId: AccountId): Promise<boolean> => {
    const handle = running.get(`account:${accountId}`);
    const wasRunning = handle?.active() ?? false;
    await handle?.stop();
    return wasRunning;
  };

  /** **C-28.4, and the engine half of C-29.** Put back a loop this flow
   *  stopped, after a failure that happened AFTER the stop. Without it a stale
   *  CAS result, a `FolderScopeStaleError`, or a DB worker that commits and
   *  then dies before its reply (`bridge.ts` commits, `worker-client.ts`
   *  rejects the in-flight call) leaves the account quiesced with nothing
   *  scheduled to wake it. For an account whose source declares no
   *  `descriptor.cadence`, `runAccount` registers no scheduler job at all
   *  (`boot.ts:180-183`), so "quiesced" means "until the app restarts".
   *
   *  Re-reads DURABLE state first, deliberately: after a partial failure the
   *  in-memory picture is precisely what cannot be trusted, and the COMMITTED
   *  status is what decides whether a restart is even legal (paused and
   *  needsReauth stay parked, exactly as `updateConfig` and the cadence tick
   *  do). Never lets its own failure mask the original error — the caller's
   *  rejection is the one the user has to see. */
  const restoreLoopAfterFailure = async (
    accountId: AccountId,
    wasRunning: boolean,
  ): Promise<void> => {
    if (!wasRunning) return;
    try {
      const now = await store.account(accountId);
      if (now && !isResting(now.status)) ctx.engine.run(now);
    } catch {
      // Swallowed on purpose — see above.
    }
  };

  const makeSession = (
    account: Account,
    signal: AbortSignal,
    scope: string,
    viaLeader?: () => Promise<Credentials | null> | undefined,
  ): Session => ({
    account,
    signal,
    async credentials(): Promise<Credentials | null> {
      // The mirrored login may be one another device already replaced, so
      // a copy's flow always asks the leader.
      // `undefined` means this device may write now: it does it itself.
      const asked = viaLeader?.();
      if (asked !== undefined) return asked;
      return freshCredentials({
        vault: store.vault,
        account: account.id,
        refresh: deps.refreshers?.get(account.source),
        warn: (msg) => logs.log(scope, 'warn', msg),
      });
    },
    async saveCredentials(c) {
      if (signal.aborted) throw new Error('the pull has ended');
      await store.vault.save(account.id, c);
    },
    log(level, msg) {
      logs.log(scope, level, msg);
    },
  });

  const ctx = {
    deps,
    store,
    logs,
    admission,
    running,
    activeRedrives,
    attachedWorkers,
    pauseIntents,
    reconcileAllowances,
    grantAllowance,
    takeAllowance,
    activeByAccount,
    transitionIntents,
    evidenceReads,
    abortEvidenceReads,
    stopForTransition,
    restoreLoopAfterFailure,
    makeSession,
    /** Set by `stopAll` before anything else: a scheduler callback that
     *  finished its deferred-work probe after shutdown began must not launch
     *  an untracked re-drive. Never cleared — `stopAll` is shutdown. */
    stopping: false,
    /** The composed engine; set once `createEngine` has built it. */
    engine: null as unknown as EngineSelf,
  };
  return ctx;
}
export type EngineContext = ReturnType<typeof createContext>;
