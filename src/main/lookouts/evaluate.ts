import { randomUUID } from 'node:crypto';

import type { LookoutItem } from '../../shared/lookout-blocks';
import type { HeadsUp } from '../attention/heads-up';
import { SyncReadOnly } from '../core/sync/role';
import {
  brokenHeadsUp,
  firingHeadsUp,
  oneLine,
  TITLE_MAX,
} from './heads-up-text';
import type { BlockRegistry } from './registry';
import type { KeyChange, LookoutStore } from './store';
import type { Lookout, LookoutFiring, LookoutVersion } from './types';

export interface PassResult {
  outcome: 'nothing' | 'fired' | 'unavailable' | 'error';
  note: string;
  firingId?: string;
}

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const MAX_ERRORS = 3;
const STOP_REASON = 'Told you once, then stopped';

const isReadOnly = (e: unknown): boolean =>
  e instanceof SyncReadOnly ||
  (e as { code?: unknown } | null)?.code === 'SYNC_READ_ONLY';

const messageOf = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

const plural = (n: number): string => `${n} item${n === 1 ? '' : 's'}`;

/** Evaluates one lookout at a time. It writes the ledger, the firings and the
 *  `errors` counter, and nothing about when to run next: the runner does that
 *  from the `PassResult`. */
export function createEvaluator(d: {
  store: LookoutStore;
  blocks: BlockRegistry;
  headsUp: HeadsUp;
  emitFired(p: {
    lookoutId: string;
    firingId: string;
    told: 'push' | 'quiet';
  }): void;
  now(): number;
  newId?: () => string;
}): {
  pass(lookoutId: string, signal: AbortSignal): Promise<PassResult>;
  recover(signal: AbortSignal): Promise<void>;
} {
  const { store } = d;
  const newId = d.newId ?? randomUUID;

  /** Adds the heads-up of a pending firing, records the outcome, and applies
   *  the stopping rule. Returns what happened. */
  async function tell(
    lookout: Lookout,
    version: LookoutVersion | null,
    firing: LookoutFiring,
    signal: AbortSignal,
  ): Promise<'told' | 'skipped' | 'aborted'> {
    if (signal.aborted) return 'aborted';
    const result = await d.headsUp.add(
      firingHeadsUp(lookout.name, firing, d.now()),
    );
    if (signal.aborted) return 'aborted';
    if (result.rejected !== undefined) {
      store.finishFiring(firing.id, {
        status: 'skipped',
        note: result.rejected,
      });
    } else {
      store.finishFiring(firing.id, {
        status: 'told',
        attentionId: `core.lookouts:${firing.id}`,
      });
      d.emitFired({
        lookoutId: lookout.id,
        firingId: firing.id,
        told: firing.told,
      });
    }
    if (version?.definition.when.stopAfterFirstFiring !== false) {
      store.setState(lookout.id, 'stopped', STOP_REASON);
    }
    return result.rejected !== undefined ? 'skipped' : 'told';
  }

  function decideTold(
    lookoutId: string,
    tellRule: LookoutVersion['definition']['tell'],
    now: number,
  ): 'push' | 'quiet' {
    if (tellRule.notify === 'quiet') return 'quiet';
    const told = store
      .firings(lookoutId, 1000)
      .filter((f) => f.status === 'told');
    if (told.filter((f) => f.at >= now - DAY).length >= tellRule.capPerDay) {
      return 'quiet';
    }
    const last = told[0];
    if (
      tellRule.cooldownMin !== undefined &&
      last &&
      now - last.at < tellRule.cooldownMin * MIN
    ) {
      return 'quiet';
    }
    return 'push';
  }

  async function failed(
    lookout: Lookout,
    message: string,
  ): Promise<PassResult> {
    const errors = (store.runtime(lookout.id)?.errors ?? 0) + 1;
    store.setRuntime(lookout.id, { errors });
    if (errors >= MAX_ERRORS) {
      store.setState(lookout.id, 'broken', message);
      await d.headsUp.add(
        brokenHeadsUp(lookout.id, lookout.name, message, d.now()),
      );
    }
    return { outcome: 'error', note: message };
  }

  const resetErrors = (id: string): void => {
    if ((store.runtime(id)?.errors ?? 0) > 0)
      store.setRuntime(id, { errors: 0 });
  };

  async function run(
    lookoutId: string,
    signal: AbortSignal,
  ): Promise<PassResult> {
    const lookout = store.get(lookoutId);
    const version =
      lookout && lookout.activeVersion !== null
        ? store.version(lookoutId, lookout.activeVersion)
        : null;
    if (
      !lookout ||
      !version ||
      lookout.deletedAt !== null ||
      lookout.state !== 'active'
    ) {
      return { outcome: 'nothing', note: 'not active' };
    }
    const def = version.definition;
    const now = d.now();

    // 1. Ask the source.
    let answer;
    try {
      answer = await d.blocks.poll(def.source.block, {
        params: { ...def.source.params, everyMin: def.when.everyMin },
        now,
        lookoutStartedAt: lookout.createdAt,
        state: store.sourceState(lookoutId)?.state ?? null,
      });
    } catch (e) {
      if (isReadOnly(e)) throw e;
      if ((e as Error)?.name === 'BlockMissing') {
        const entry = version.blocks.find((b) => b.id === def.source.block);
        resetErrors(lookoutId);
        return {
          outcome: 'unavailable',
          note: `needs ${entry?.owner || def.source.block}`,
        };
      }
      return failed(lookout, messageOf(e));
    }
    if (answer.status === 'unavailable') {
      resetErrors(lookoutId);
      return { outcome: 'unavailable', note: answer.reason };
    }
    resetErrors(lookoutId);

    // 2. Compare with the ledger.
    const ledger = new Map(store.keys(lookoutId).map((k) => [k.key, k]));
    const firstPass =
      store.sourceState(lookoutId) === null && ledger.size === 0;
    const returned = new Map<string, LookoutItem>();
    for (const it of answer.items) {
      if (!returned.has(it.key)) returned.set(it.key, it);
    }
    const waitMs =
      def.when.waitMin !== undefined ? def.when.waitMin * MIN : null;
    const changes: KeyChange[] = [];
    const toFire: LookoutItem[] = [];
    let waiting = 0;
    for (const it of returned.values()) {
      const known = ledger.get(it.key);
      if (!known) {
        if (firstPass && def.when.baseline === 'ignore_existing') {
          changes.push({ key: it.key, status: 'baseline', firstSeenAt: now });
        } else if (waitMs !== null) {
          changes.push({
            key: it.key,
            status: 'waiting',
            firstSeenAt: now,
            waitUntil: now + waitMs,
          });
          waiting += 1;
        } else {
          toFire.push(it);
        }
      } else if (known.status === 'waiting') {
        if ((known.waitUntil ?? 0) <= now) toFire.push(it);
        else waiting += 1;
      }
    }
    for (const known of ledger.values()) {
      if (known.status === 'waiting' && !returned.has(known.key)) {
        changes.push({ key: known.key, status: 'gone' });
      }
    }

    if (signal.aborted) return { outcome: 'nothing', note: 'stopped' };

    if (toFire.length === 0) {
      store.commitPass({
        lookoutId,
        keyChanges: changes,
        sourceState: answer.state,
      });
      return {
        outcome: 'nothing',
        note: waiting > 0 ? `waiting on ${plural(waiting)}` : 'nothing new',
      };
    }

    // 3. Fire: the keys are consumed in the same transaction as the firing.
    const told = decideTold(lookoutId, def.tell, now);
    const title =
      toFire.length === 1
        ? oneLine(toFire[0].value ?? '', TITLE_MAX) ||
          oneLine(lookout.name, TITLE_MAX)
        : oneLine(`${toFire.length} things: ${lookout.name}`, TITLE_MAX);
    const firing: Omit<LookoutFiring, 'attentionId' | 'note'> = {
      id: newId(),
      lookoutId,
      version: version.version,
      at: now,
      status: 'pending',
      told,
      items: toFire,
      title,
      body: null,
    };
    store.commitPass({
      lookoutId,
      keyChanges: [
        ...changes,
        ...toFire.map(
          (it): KeyChange => ({
            key: it.key,
            status: 'fired',
            firedAt: now,
          }),
        ),
      ],
      sourceState: answer.state,
      firing,
    });

    const stored: LookoutFiring = { ...firing, attentionId: null, note: null };
    let outcome;
    try {
      outcome = await tell(lookout, version, stored, signal);
    } catch (e) {
      if (isReadOnly(e)) throw e;
      // The firing stays pending: `recover` tells it.
      return {
        outcome: 'error',
        note: `could not tell you: ${messageOf(e)}`,
        firingId: firing.id,
      };
    }
    return {
      outcome: 'fired',
      note:
        outcome === 'skipped'
          ? 'firing skipped'
          : outcome === 'aborted'
            ? 'stopped before telling'
            : `${told === 'push' ? 'told' : 'told quietly'} about ${plural(toFire.length)}`,
      firingId: firing.id,
    };
  }

  return {
    async pass(lookoutId, signal) {
      try {
        return await run(lookoutId, signal);
      } catch (e) {
        if (isReadOnly(e)) {
          return { outcome: 'nothing', note: 'not the leading device' };
        }
        return { outcome: 'error', note: messageOf(e) };
      }
    },

    async recover(signal) {
      try {
        for (const firing of store.pendingFirings()) {
          if (signal.aborted) return;
          const lookout = store.get(firing.lookoutId);
          if (!lookout || lookout.deletedAt !== null) {
            store.finishFiring(firing.id, {
              status: 'skipped',
              note: 'lookout was deleted',
            });
            continue;
          }
          const version = store.version(firing.lookoutId, firing.version);
          try {
            // eslint-disable-next-line no-await-in-loop
            await tell(lookout, version, firing, signal);
          } catch (e) {
            if (isReadOnly(e)) throw e;
            // Left pending; the next recover tries again.
          }
        }
      } catch (e) {
        if (!isReadOnly(e)) throw e;
      }
    },
  };
}
