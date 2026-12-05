// A projection: a state folded from the change feed, for the one caller that
// shows the app's live state (the runtime's app projection).

import type {
  ProjectionHandle,
  Projection,
  Seq,
  SyncStatus,
} from '@shared/contracts';

import { FEED_RETRY_MAX, abortable, retryTransient } from './shared';
import type { EngineContext } from './context';

export function createProjection(ctx: EngineContext) {
  const { store, logs } = ctx;

  return {
    project<S>(
      projection: Projection<S>,
      onDiff: (state: S, seq: Seq) => void,
    ): ProjectionHandle {
      const abort = new AbortController();
      let stopped = false;
      // reinit(): bumps the generation and ends the running attempt; the loop
      // below then reads the state again instead of returning. A bump during
      // init() ends the attempt the moment it starts, so no call is lost.
      let generation = 0;
      let attemptNow: AbortController | null = null;
      // Same retry shell as attach's feed loop: this projection is the
      // renderer's ONE live-state channel (main.ts wires push:app-state
      // through it), so a single DB-worker crash mid-read must not freeze the
      // UI until app restart. On a coded-transient store error the projection
      // re-inits from current state — init() reads CURRENT rows, so replays
      // are safe by the same argument as the mid-init note below.
      const { read } = store;
      /** The generation the running attempt started in. */
      let gen = generation;
      // The whole body (init + the first async headSeq/onDiff, now that
      // store reads are worker RPCs, and the feed loop) sits in one try, so
      // a store rejection anywhere — including a worker death during boot,
      // before the feed's first await — is logged and settles `done` rather
      // than escaping as an unhandled rejection. Matches the run/attach twins'
      // guarantee that `done` never rejects.
      const done = retryTransient({
        signal: abort.signal,
        attempt: async (progress) => {
          gen = generation;
          const leadKinds = projection.leadKinds ?? [];
          // The lead starts from BEFORE init: an account created while
          // init() runs (its reads queue behind a backfill's commits) is
          // otherwise in neither the snapshot nor the main feed. Account
          // replays are idempotent; documents are not, hence the main feed
          // keeps its after-init head.
          const leadFrom = leadKinds.length ? await store.headSeq() : 0;
          const state0 = (await projection.init(read)) as S;
          // Head captured after init: a change landing mid-init may be applied
          // twice; apply() must tolerate replays (upserts by id do).
          let seq = await store.headSeq();
          let state: S = state0;
          onDiff(state, seq);
          const noBody = projection.documentBodies === false;
          // Projection.leadKinds: a second tail applies those kinds into the
          // same state ahead of the main feed, which can sit minutes behind
          // a backfill. It lives for this attempt only; a retry re-inits
          // and starts a fresh one.
          const attempt = new AbortController();
          const endAttempt = () => attempt.abort();
          abort.signal.addEventListener('abort', endAttempt, { once: true });
          // stop() during init already fired its event.
          if (abort.signal.aborted) attempt.abort();
          attemptNow = attempt;
          if (generation !== gen) attempt.abort();
          // Last seq the lead applied. The main feed skips lead-kind
          // changes at or below it: it may have read such a row (current at
          // read time) before the lead read a newer one, and applying it
          // after would roll the state back — a removed account would come
          // back for the whole backlog.
          let leadSeq = leadFrom;
          let leadErr: unknown;
          const lead = leadKinds.length
            ? (async () => {
                try {
                  for await (const changes of abortable(
                    store.feed(leadFrom, {
                      kinds: leadKinds,
                      everySeq: true,
                      noBody,
                    }),
                    attempt.signal,
                  )) {
                    if (attempt.signal.aborted) return;
                    state = projection.apply(state, changes);
                    leadSeq = changes[changes.length - 1].seq;
                    onDiff(state, seq);
                  }
                } catch (err) {
                  // The main feed may be parked waiting for a commit and
                  // never see this failure: end the attempt so it reaches
                  // the retry below instead of leaving the lead dead.
                  leadErr = err;
                  attempt.abort();
                }
              })()
            : undefined;
          try {
            for await (const changes of abortable(
              // #59 §0: a projection writes no ledger, and app-projection
              // counts a document's insert row (seq === ingestSeq) even when
              // the reader only reaches it after a later update.
              store.feed(seq, { everySeq: true, noBody }),
              attempt.signal,
            )) {
              if (attempt.signal.aborted) break;
              state = projection.apply(
                state,
                changes.filter(
                  (c) => c.seq > leadSeq || !leadKinds.includes(c.kind),
                ),
              );
              seq = changes[changes.length - 1].seq;
              onDiff(state, seq);
              progress();
            }
          } finally {
            attempt.abort();
            abort.signal.removeEventListener('abort', endAttempt);
            await lead;
          }
          if (abort.signal.aborted) return undefined;
          if (leadErr !== undefined) throw leadErr;
          return generation !== gen ? 'again' : undefined;
        },
        // reinit() during the attempt: read the state again, uncounted.
        expected: () => (generation !== gen ? 'again' : undefined),
        gaveUp: (err) =>
          logs.log('engine', 'error', `projection stopped: ${String(err)}`),
        retrying: (err, n) =>
          logs.log(
            'engine',
            'warn',
            `projection interrupted by a DB worker crash — re-initializing (${n}/${FEED_RETRY_MAX}): ${String(err)}`,
          ),
      });

      const handle: ProjectionHandle = {
        get status() {
          return stopped ? ('paused' as SyncStatus) : ('live' as SyncStatus);
        },
        async stats() {
          return { pending: 0, done: 0, skipped: 0, failed: 0, deferred: 0 };
        },
        async stop() {
          stopped = true;
          abort.abort();
          await done.catch(() => {});
        },
        reinit() {
          if (stopped) return;
          generation += 1;
          attemptNow?.abort();
        },
      };
      return handle;
    },
  };
}
