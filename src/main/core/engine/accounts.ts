// Account lifecycle: connect, sign in again, change the scope, pause,
// resume, remove, and the options of an account.

import type {
  Account,
  AccountId,
  AuthChannel,
  Credentials,
  FolderScopeUpdate,
  Session,
  Source,
  MessageEvidenceReadInput,
  Connected,
} from '@shared/contracts';

import { optionValue } from '@shared/source-options';

import {
  AccountFlowBusyError,
  FolderScopeConfigError,
  FolderScopeStaleError,
  OptionConfigError,
} from './flow-errors';

import { readMessageEvidence as readMessageEvidenceOperation } from './message-evidence';
import { freshCredentials } from './fresh-credentials';
import { isResting } from './resting';
import { declaredScopeIds, pickScopeKeys, SCOPE_KEYS } from './shared';
import type { EngineContext } from './context';

export function createAccounts(ctx: EngineContext) {
  const {
    deps,
    store,
    logs,
    running,
    pauseIntents,
    reconcileAllowances,
    grantAllowance,
    activeByAccount,
    transitionIntents,
    evidenceReads,
    abortEvidenceReads,
    stopForTransition,
    restoreLoopAfterFailure,
    makeSession,
  } = ctx;

  return {
    readMessageEvidence: async (input: MessageEvidenceReadInput) => {
      const doc =
        typeof input?.documentId === 'string'
          ? await store.read.document(input.documentId)
          : null;
      const accountId = doc?.accountId;
      const controller = new AbortController();
      if (accountId) {
        let set = evidenceReads.get(accountId);
        if (!set) {
          set = new Set();
          evidenceReads.set(accountId, set);
        }
        set.add(controller);
      }
      try {
        return await readMessageEvidenceOperation(
          {
            store,
            sources: deps.sources,
            session: makeSession,
            paused: (id) => pauseIntents.has(id),
            transitioning: (id) => transitionIntents.has(id),
            signal: controller.signal,
          },
          input,
        );
      } finally {
        if (accountId) {
          const set = evidenceReads.get(accountId);
          set?.delete(controller);
          if (set?.size === 0) evidenceReads.delete(accountId);
        }
      }
    },
    async connect(source: Source, auth: AuthChannel): Promise<Account> {
      return ctx.engine.adopt(await ctx.engine.connectAuth(source, auth));
    },

    /** The sign-in half of connect: everything the person does. It writes
     *  nothing, so a read-only copy runs it and hands the result to the
     *  leader's `adopt`. */
    async connectAuth(source: Source, auth: AuthChannel): Promise<Connected> {
      // Capture credentials the flow produces so the PLATFORM persists them —
      // the source never stores a blob.
      let captured: Credentials | null = null;
      let usedPicker = false;
      const wrapped: AuthChannel = {
        async oauth(scopes) {
          captured = await auth.oauth(scopes);
          return captured;
        },
        showQr: (qr) => auth.showQr(qr),
        async prompt(schema) {
          const answers = await auth.prompt(schema);
          if (typeof answers.password === 'string') {
            captured = { ...(captured ?? {}), password: answers.password };
          }
          return answers;
        },
        status: (msg) => auth.status(msg),
        // No credentials ride pickFolders — forward verbatim.
        pickFolders: (spec) => {
          usedPicker = true;
          return auth.pickFolders(spec);
        },
      };
      const connected = await source.connect(wrapped);
      if (connected.credentials) {
        captured = { ...(captured ?? {}), ...connected.credentials };
      }
      return {
        sourceId: source.descriptor.id,
        identifier: connected.identifier,
        config: connected.config,
        credentials: captured,
        usedPicker,
      };
    },

    /** The commit half of connect: the account row, its login, and the old
     *  loop stopped. Only a device that may write runs it. */
    async adopt(
      c: Connected,
      started?: (account: Account) => void,
    ): Promise<Account> {
      const source = deps.sources.get(c.sourceId);
      if (!source) throw new Error(`unknown source: ${c.sourceId}`);
      const { identifier, usedPicker } = c;
      let { config } = c;
      const captured = c.credentials;
      // Re-Adding a known folder-scoped account through a connect that shows
      // NO picker (Gmail, MS365 write fixed defaults) must not reset the
      // user's folder selection: the upsert below replaces config wholesale,
      // and nothing would archive what the lost selection had covered. That
      // includes its ABSENCE: a legacy (undeclared) account must stay
      // undeclared, or connect's defaults become a declared scope whose first
      // reconcile archives everything outside them. A connect that DID show
      // the picker is the user choosing afresh.
      if (source.descriptor.folderScope && !usedPicker) {
        const prior = (await store.read.accounts()).find(
          (a) =>
            a.source === source.descriptor.id && a.identifier === identifier,
        );
        if (prior) {
          const fresh = { ...(config ?? {}) };
          for (const key of SCOPE_KEYS) delete fresh[key];
          config = { ...fresh, ...pickScopeKeys(prior.config ?? {}) };
        }
      }
      // createAccount upserts on (source, identifier): re-authenticating an
      // already-known account returns its EXISTING id (documents keep their
      // account) with the latest config/status. If that account still has a
      // sync loop running, stop it now — otherwise the caller's next run()
      // would layer a second loop on top of one still tearing down.
      const account = await store.createAccount({
        source: source.descriptor.id,
        identifier,
        config,
        status: 'connecting',
        cadence: source.descriptor.cadence,
      });
      // A (re-)connect rewrites the account's config/scope: the next
      // reconcile pass may legitimately exceed the mass-archive breaker.
      grantAllowance(account.id, 'full');
      await running.get(`account:${account.id}`)?.stop();
      if (captured) await store.vault.save(account.id, captured);
      logs.log(
        `source:${source.descriptor.id}`,
        'info',
        `connected ${identifier}`,
      );
      started?.(account);
      return account;
    },

    async reconnect(
      accountId: AccountId,
      auth: AuthChannel,
      signal?: AbortSignal,
    ): Promise<void> {
      await ctx.engine.commitReauth(
        await ctx.engine.reauth(accountId, auth, signal),
      );
    },

    /** The sign-in half of reconnect: fully cancellable, writes nothing. A
     *  read-only copy runs it and hands the login to the leader's
     *  `commitReauth`. */
    async reauth(
      accountId: AccountId,
      auth: AuthChannel,
      signal?: AbortSignal,
    ): Promise<{ accountId: AccountId; credentials: Credentials | null }> {
      const account = await store.account(accountId);
      if (!account) throw new Error(`unknown account: ${accountId}`);
      const source = deps.sources.get(account.source);
      if (!source) throw new Error(`unknown source: ${account.source}`);
      if (!source.reauthenticate)
        throw new Error(
          `${account.source} cannot be reconnected — remove this source and add it again`,
        );
      // Same capture wrapper as connect(): the source never stores a blob.
      // The ordering is the whole guarantee — a reauthenticate() that throws
      // (identity mismatch, abandoned browser) leaves `captured` unused, so
      // NOTHING below runs and the account keeps its old credentials, its
      // status and its lastError.
      let captured: Credentials | null = null;
      const wrapped: AuthChannel = {
        async oauth(scopes) {
          captured = await auth.oauth(scopes);
          return captured;
        },
        showQr: (qr) => auth.showQr(qr),
        async prompt(schema) {
          const answers = await auth.prompt(schema);
          if (typeof answers.password === 'string')
            captured = { ...(captured ?? {}), password: answers.password };
          return answers;
        },
        status: (msg) => auth.status(msg),
        pickFolders: () => {
          throw new Error('reconnect must not change folder scope');
        },
      };

      // ── PRE-COMMIT PHASE (C-28.3). Fully cancellable; writes nothing. ──
      // Everything up to and including the check below can be abandoned for
      // free: no vault write, no status write, no stopped loop. A cancel here
      // throws and the account is exactly as it was.
      await source.reauthenticate(account, wrapped);
      if (signal?.aborted) throw new Error('reconnect cancelled');
      return { accountId, credentials: captured };
    },

    /** The commit half of reconnect: from the point of no return on. */
    async commitReauth(
      r: { accountId: AccountId; credentials: Credentials | null },
      started?: (account: Account) => void,
    ): Promise<void> {
      const { accountId } = r;
      const captured = r.credentials;
      const account = await store.account(accountId);
      if (!account) throw new Error(`unknown account: ${accountId}`);

      // ── POINT OF NO RETURN (C-28.3) ──
      // From the line below, `signal` is deliberately NOT consulted again, and
      // that is the fix, not an oversight. The old code checked it exactly
      // once, here, and then did three more awaited things — stop(),
      // vault.save(), the status write. A cancel landing inside those left an
      // account that was stopped, re-credentialled and half-committed while
      // the UI said "cancelled", with nobody scheduled to restart it. There
      // are only two coherent answers to a cancel in that window: undo
      // everything (impossible — the sign-in cannot be un-signed and the old
      // token may already be revoked at the provider), or finish. So this
      // finishes, and the broker's rule is the mirror image: **if
      // engine.reconnect RESOLVES, it committed, and the caller restarts the
      // account regardless of `flow.cancelled`.** The worst case is a UI that
      // says "cancelled" over an account that is healthy and syncing.
      transitionIntents.add(accountId);
      abortEvidenceReads(accountId);
      let wasRunning = false;
      try {
        // Quiesce only NOW. Stopping before the (minutes-long) sign-in would
        // leave a healthy account with no loop for the whole window. abort
        // alone is cooperative (one more batch commit can still land), so this
        // awaits stop(), which awaits the loop AND its reconcile pass. Keyed
        // by ACCOUNT, so a sibling account of the same provider keeps running.
        // The transition intent above is what stops a cadence tick or a
        // sync-now from installing a replacement loop in this window (C-28.1).
        wasRunning = await stopForTransition(accountId);
        // ORDER IS LOAD-BEARING (C-28.3). Credentials first: these two are
        // separate durable writes with no transaction spanning them, so one of
        // the two partial states is going to be reachable, and this picks the
        // harmless one. Credentials-written-but-status-not leaves an account
        // that still reads `needsReauth`/`error`, still offers Reconnect, and
        // whose stored token is strictly newer than the one it replaced —
        // pressing Reconnect again fixes it, and nothing was lost. The reverse
        // order leaves an account that reads healthy while holding a revoked
        // token, so it starts pulling and 401s its way back to needsReauth,
        // having hammered the provider first.
        if (captured) await store.vault.save(accountId, captured);
        // C-28.6: setAccountStatus, NOT store.commit. Every commit stamps
        // `last_sync_at = ?` unconditionally (write-tx.ts:423-431), so the
        // empty status-only commit this used to be made a reconnect render in
        // the UI as a completed sync that never fetched a page. This verb
        // writes `status` + `last_error` and nothing else — and note there is
        // no cursor write at all now: reconnect's invariant 2 is that the
        // cursor does not change, and the safest way to not change a value is
        // to not write it.
        await store.setAccountStatus(accountId, {
          status: 'connecting',
          error: null,
        });
      } catch (err) {
        // C-28.4. The account was quiesced by THIS flow and the caller only
        // restarts on success, so without this it stays stopped — for a
        // source with no `descriptor.cadence`, until the app restarts.
        transitionIntents.delete(accountId);
        await restoreLoopAfterFailure(accountId, wasRunning);
        throw err;
      } finally {
        transitionIntents.delete(accountId);
      }
      logs.log(
        `source:${account.source}`,
        'info',
        `reconnected ${account.identifier}`,
      );
      if (started) {
        const fresh = await store.account(accountId);
        if (fresh) started(fresh);
      }
    },

    async applyScope(
      accountId: AccountId,
      update: FolderScopeUpdate,
      expectedConfigJson: string,
    ): Promise<{ archived: number }> {
      const roots = update.config.folderRoots;
      if (!Array.isArray(roots) || roots.length === 0)
        throw new FolderScopeConfigError(
          'a folder-scoped account must keep at least one root — remove the source to stop tracking it entirely',
        );
      // **C-27 / C-34 — archiveNullScoped is refused, always, in this train,
      // and the refusal is STRUCTURAL. READ THIS BEFORE EDITING THE
      // `store.applyFolderScope({…})` CALL BELOW.**
      //
      // C-27 made the v3 migration attribution-only: a cloud row it could not
      // attribute stays LIVE with `scope_root_id` NULL rather than being
      // archived, because a frozen `metadata.root_folder_id` is stale data,
      // not evidence of being out of scope. That ruling only holds if nothing
      // downstream archives those same rows — and this flag does exactly that.
      // C-27 made it conditional on proving that a completed re-walk
      // re-stamps in-scope rows. It does not: both cloud connectors'
      // `hashSkip` is QUERY-first, not cursor-driven, and returns true (emit
      // nothing) for any existing, non-archived, `extraction_status:'ok'` row
      // whose hash is unchanged — google-docs `src/source.ts:463-488`,
      // onedrive `src/source.ts:293-300` — so resetting the cursor to force a
      // full re-walk does not defeat it and the row is never re-stamped.
      // Honouring the flag would therefore archive precisely the documents
      // the migration was forbidden to touch, with no in-app recovery, on
      // BOTH cloud sources at once. For OneDrive it is permanent: it has no
      // reconcile() at all (`source.ts:62`).
      //
      // So the call below does not pass the field — not even as `false`.
      // C-34 removed `archiveNullScoped` from CoreStore.applyFolderScope's
      // INPUT TYPE, which is what turns this from a convention into a
      // guarantee: re-adding `archiveNullScoped: update.archiveNullScoped ===
      // true` to that object literal does not compile. TS 5.8.2 reports
      //   error TS2353: Object literal may only specify known properties, and
      //   'archiveNullScoped' does not exist in type '…'
      // so `npm run typecheck` and every ts-jest suite importing the engine
      // refuse it. Do not "simplify" it back; if you believe the flag should
      // be honoured, the change starts in the STORE (Task 3) with an
      // archive-AFTER-proof predicate shaped like reconcile's (`seq <= ?` AND
      // `NOT EXISTS (… reconcile_listing …)`, write-tx.ts:512-538) plus a
      // listing pass for OneDrive, which has none — and it must be gated on
      // evidence from a connector, not on the flag's existence.
      //
      // A source may still ASK (A-3 gives it the field, and both connectors
      // set it). That is worth recording, so the ask is logged once per Save.
      // Logged, not thrown: the rest of the update — the roots the source
      // named in `archiveScopeRootIds` — is safe and is what the user actually
      // clicked Save for. Throwing would cost them the folder edit as well.
      if (update.archiveNullScoped === true)
        logs.log('folder-scope', 'warn', 'archiveNullScoped refused (C-27)', {
          accountId,
        });
      // From here to the `finally`, this account is IN TRANSITION: run() will
      // refuse to start a loop for it and updateConfig will refuse to write
      // its config (C-28.1). Declared BEFORE the stop, like pause()'s intent,
      // because the window that needs covering opens the moment the loop goes
      // away — `running.has(key)` stays true for most of stop(), so every
      // stale-read supervisor in the app would happily start a replacement.
      transitionIntents.add(accountId);
      abortEvidenceReads(accountId);
      let wasRunning = false;
      try {
        // Quiesce. abort() alone is cooperative — store.commit is a DB-worker
        // RPC that completes — so only awaiting stop() (which awaits the pull
        // loop AND its concurrent reconcile pass) gives a point where nothing
        // else can write this account. Refusing an empty scope ABOVE the
        // intent keeps a rejected update from costing the account its loop.
        wasRunning = await stopForTransition(accountId);
        const res = await store.applyFolderScope({
          accountId,
          config: update.config,
          cursor: update.cursor,
          // Forwarded, never derived (R8/A-1).
          archiveScopeRootIds: update.archiveScopeRootIds,
          // C-46/D5, forwarded the same way. Optional on the wire (a
          // pre-1.2.0 connector simply has none), required in the store's
          // input, so the coercion happens exactly here — the store never
          // guesses, and the engine never derives containment.
          reattributeScopeRoots: update.reattributeScopeRoots ?? [],
          // §5.1, coerced the same way.
          archiveRefs: update.archiveRefs ?? [],
          // NOTE the absence of `archiveNullScoped` — C-34, see the block
          // above. The store's input type has no such property in this train,
          // so adding it back here is a compile error, by design.
          //
          // C-28.2: the CALLER's picker-open snapshot, straight through. No
          // re-read here, ever. There is deliberately no `store.account()`
          // call before the transaction at all — an unknown account is
          // reported by `applyFolderScope` itself
          // (`applyFolderScope: unknown account <id>`), and removing the read
          // removes the temptation to feed it back in as the baseline.
          expectedConfigJson,
        });
        if (res.stale) throw new FolderScopeStaleError();
        // The scope just NARROWED: the next reconcile pass may legitimately
        // exceed the mass-archive breaker (a removed root is exactly the case
        // the allowance exists for).
        //
        // **C-35 — but ONLY if this Save actually archived something.** The
        // allowance is not a relaxation of the ≥100/≥50% ratio; ONE
        // `if (allowance !== 'full')` wraps BOTH refusals in `reconcilePass`
        // (engine.ts:284-313), the zero-false-positive "the listing came back
        // empty" arm included — the arm whose own comment says an empty
        // listing over a non-empty corpus is "always a broken listing … never
        // normal churn". A pure WIDENING Save (the user added a folder and
        // removed none) archives nothing, so it has no mass-archive to
        // authorise; granting one anyway would disarm the empty-listing guard
        // for one pass, and the next reconcile could archive an entire corpus
        // off a listing that failed. `res.archived` is the store's own count
        // from the transaction that just committed, so this reads the outcome
        // rather than guessing at it from `archiveScopeRootIds` (which is an
        // intent, and is legitimately non-empty with nothing matching it).
        //
        // §5.6: a Save that archived nothing may still earn a `ratio`
        // allowance — a FIRST declaration (a legacy account's prior
        // enumeration was wider than any declared set) or an UNCHANGED
        // re-save (the user's escape hatch from a ratio refusal). A changed
        // set that archived nothing earns none, as above.
        const priorIds = declaredScopeIds(
          JSON.parse(expectedConfigJson) as Record<string, unknown>,
        );
        const nextIds = update.config.folderRoots.map((r) => r.id);
        const sameSet =
          priorIds !== null &&
          priorIds.length === nextIds.length &&
          priorIds.every((id) => nextIds.includes(id));
        if (res.archived > 0) grantAllowance(accountId, 'full');
        else if (priorIds === null || sameSet)
          grantAllowance(accountId, 'ratio');
        const after = await store.account(accountId);
        // Restart unconditionally EXCEPT the two resting states. Deliberately
        // NOT gated on `running.has` the way updateConfig is: stop() above
        // deleted this account's map entry, so that read is always false here
        // — and a scope change is an explicit user action whose added roots
        // must backfill now, not at the next cadence tick. run() re-checks
        // pauseIntents itself, so a pause landing in this window still wins.
        //
        // The intent is released on the line BEFORE the restart and there is
        // no `await` between them: run() consults `transitionIntents`, so
        // holding it here would refuse our own restart, and releasing it an
        // await earlier would reopen the window for somebody else's.
        // JavaScript is single-threaded — two adjacent synchronous statements
        // cannot be interleaved.
        transitionIntents.delete(accountId);
        if (after && !isResting(after.status)) ctx.engine.run(after);
        return { archived: res.archived };
      } catch (err) {
        // C-28.4 / C-29. The account was quiesced by THIS call; if the write
        // failed — stale CAS, or a DB worker that committed and then died
        // before its reply — nobody else is going to start it again. Re-reads
        // durable state, so a partially-applied transition restarts against
        // what actually landed.
        transitionIntents.delete(accountId);
        await restoreLoopAfterFailure(accountId, wasRunning);
        throw err;
      } finally {
        transitionIntents.delete(accountId);
      }
    },

    session(
      account: Account,
      signal: AbortSignal,
      scope: string,
      viaLeader?: () => Promise<Credentials | null> | undefined,
    ): Session {
      return makeSession(account, signal, scope, viaLeader);
    },

    async freshCredentialsQuiet(
      accountId: AccountId,
    ): Promise<Credentials | null> {
      const account = await store.account(accountId);
      if (!account) throw new Error(`unknown account: ${accountId}`);
      return freshCredentials({
        vault: store.vault,
        account: accountId,
        refresh: deps.refreshers?.get(account.source),
        warn: () =>
          logs.log(
            `source:${account.source}`,
            'warn',
            'token refresh failed for a copy that asked',
          ),
      });
    },

    claimAccountFlow(accountId: AccountId, flowId: string): void {
      const held = activeByAccount.get(accountId);
      if (held !== undefined && held !== flowId)
        throw new AccountFlowBusyError(held);
      activeByAccount.set(accountId, flowId);
    },

    releaseAccountFlow(accountId: AccountId, flowId: string): void {
      if (activeByAccount.get(accountId) === flowId)
        activeByAccount.delete(accountId);
    },

    async remove(accountId: AccountId): Promise<void> {
      abortEvidenceReads(accountId);
      await running.get(`account:${accountId}`)?.stop();
      reconcileAllowances.delete(accountId);
      await store.commit({ removeAccount: accountId });
      logs.log('engine', 'info', `account ${accountId} removed`);
    },

    async pause(accountId: AccountId): Promise<void> {
      // Declare the intent BEFORE stopping: from here until the 'paused'
      // commit lands, run() refuses to start this account, so the cadence
      // tick's supervisor (isRunning=false + still-stale status) and
      // sync-now can't resurrect the loop inside that window.
      pauseIntents.add(accountId);
      abortEvidenceReads(accountId);
      try {
        // Stop the in-flight loop FIRST. A status-only 'paused' commit while
        // the pull loop is still producing batches gets steamrolled: the
        // loop's next commit flips status back to 'backfilling' (and, once
        // the stream ends, 'live'), so the account silently resumes. stop()
        // aborts the loop and awaits its teardown; optional chaining makes
        // it a no-op for an idle account, preserving the plain status-only
        // pause in that case.
        await running.get(`account:${accountId}`)?.stop();
        // Read the cursor AFTER stop(): the abort window can let one final
        // batch land and advance the cursor, so a value read before stop()
        // would be stale — persisting it would re-pull that range on resume.
        const account = await store.account(accountId);
        if (!account) return;
        await store.commit({
          account: accountId,
          documents: [],
          cursor: account.cursor,
          status: 'paused',
        });
      } finally {
        // Clear even when the commit throws: a stuck intent would silently
        // brick the account (nothing could ever start it) with no committed
        // state explaining why. Failing open matches the committed status —
        // if 'paused' never landed, the supervisor restarting the loop is
        // consistent with what the store says.
        pauseIntents.delete(accountId);
      }
    },

    async resume(accountId: AccountId): Promise<Account | null> {
      // The mirror of pause(): drop any in-flight pause intent FIRST so
      // run() stops refusing this account, then commit 'connecting' so the
      // loop-entry status recheck passes. Only an explicit user resume walks
      // this path — the cadence tick and sync-now never flip a 'paused'
      // status.
      pauseIntents.delete(accountId);
      const account = await store.account(accountId);
      if (!account) return null;
      await store.commit({
        account: accountId,
        documents: [],
        cursor: account.cursor,
        status: 'connecting',
      });
      return { ...account, status: 'connecting' };
    },

    async updateConfig(
      accountId: AccountId,
      config: Record<string, unknown>,
    ): Promise<void> {
      // Folder scope NEVER moves through this door. applyScope is the only
      // path that stops the loop, transforms the cursor and archives the
      // source-named roots in one transaction; this one persists config
      // BEFORE the restart's prev.stop(), so the old loop keeps pulling under
      // the new config and its next commit rewrites the cursor.
      //
      // Two ways this channel could corrupt scope, and each gets its own
      // answer: a payload that CARRIES folderRoots is refused loudly; a
      // payload that OMITS it on a scoped account is silently completed,
      // because setAccountConfig overwrites the whole column and the
      // omission would otherwise delete the account's roots — while
      // accounts:update-config stays a legitimate escape hatch for
      // non-folder keys (cadence overrides, outbound settings).
      //
      // **C-28.1 — and this account must not be in the middle of a transition
      // either.** Checked FIRST, before the payload is even looked at: the two
      // sets below are the only places in the engine that know an account is
      // contended, and neither is visible to the config CAS (an ordinary pull
      // commit does not touch config, so nothing downstream expects config to
      // be contended). `activeByAccount` covers a broker flow that owns the
      // account — including the minutes a picker modal is open —
      // `transitionIntents` the sub-second stop→write→restart window inside
      // applyScope/reconnect. Refusing costs the user a retry; not refusing
      // costs them either a bogus "this account changed while the folder
      // picker was open" on a Save they did make, or (before C-28.2 threaded
      // the snapshot) the silent loss of the config write itself.
      const heldBy = activeByAccount.get(accountId);
      if (heldBy !== undefined) throw new AccountFlowBusyError(heldBy);
      if (transitionIntents.has(accountId))
        throw new AccountFlowBusyError('account-transition');
      if (Object.prototype.hasOwnProperty.call(config, 'folderRoots'))
        throw new FolderScopeConfigError(
          'folderRoots cannot be written through accounts:update-config — use accounts:start-manage-folders',
        );
      if (Object.prototype.hasOwnProperty.call(config, 'options'))
        throw new OptionConfigError(
          'options cannot be written through accounts:update-config — use accounts:set-option',
        );
      const existing = await store.account(accountId);
      const next =
        existing &&
        Object.prototype.hasOwnProperty.call(existing.config, 'folderRoots')
          ? { ...config, ...pickScopeKeys(existing.config) }
          : config;
      await store.setAccountConfig(accountId, next);
      // The config just changed — the next reconcile pass may legitimately
      // mass-archive (e.g. a root removed from a local-folder account), so
      // grant it a one-shot pass through the breaker. Also the user's
      // documented escape hatch: re-saving settings applies a refused
      // cleanup.
      //
      // PRE-EXISTING LINE, deliberately left unconditional — do not "fix" it
      // to match applyScope's C-35 guard above. `updateConfig` never archives
      // anything itself, so an `archived > 0` condition here would be
      // permanently false and would delete the escape hatch that
      // reconcilePass's own refusal message advertises ("If this shrinkage is
      // real, re-save the account's settings to apply the cleanup",
      // engine.ts:287-290). C-35 is about applyScope, where the outcome IS
      // knowable: an explicit Save that archived nothing has no mass-archive
      // to authorise.
      grantAllowance(accountId, 'full');
      // Only restart a loop that's actually running — a never-started account
      // just gets its config persisted for the next run(). And a running-map
      // entry alone isn't enough: pause and needsReauth are status-only resting
      // states that leave a finished handle in the map, so restarting on them
      // would silently resume an explicitly paused account or re-hammer a
      // revoked credential (mirror the status gates in boot's cadence job and
      // resumeAccounts).
      if (!running.has(`account:${accountId}`)) return;
      const fresh = await store.account(accountId);
      if (fresh && !isResting(fresh.status)) ctx.engine.run(fresh);
    },

    async setOption(
      accountId: AccountId,
      key: string,
      value: boolean,
    ): Promise<void> {
      // Same contention guards as updateConfig (C-28.1).
      const heldBy = activeByAccount.get(accountId);
      if (heldBy !== undefined) throw new AccountFlowBusyError(heldBy);
      if (transitionIntents.has(accountId))
        throw new AccountFlowBusyError('account-transition');
      const existing = await store.account(accountId);
      if (!existing)
        throw new OptionConfigError(`unknown account ${accountId}`);
      const descriptor = deps.sources.get(existing.source)?.descriptor;
      const current = optionValue(descriptor, existing.config, key);
      if (current === undefined)
        throw new OptionConfigError(
          `'${key}' is not an option of ${existing.source}`,
        );
      if (typeof value !== 'boolean')
        throw new OptionConfigError(`option '${key}' takes true or false`);
      if (current === value) return;
      await store.setAccountOption(accountId, key, value);
      // No grantAllowance: an option is not a scope change (spec §3.4).
      // Restart gate mirrors updateConfig's.
      if (!running.has(`account:${accountId}`)) return;
      const fresh = await store.account(accountId);
      if (fresh && !isResting(fresh.status)) ctx.engine.run(fresh);
    },
  };
}
