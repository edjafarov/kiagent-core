import { randomUUID } from 'node:crypto';

import type { HeadsUp } from '../attention/heads-up';
import { SyncReadOnly } from '../core/sync/role';
import { brokenHeadsUp, firingHeadsUp } from './heads-up-text';
import type { SettleResult } from './pass';
import type { LookoutPassClient } from './pass-client';
import type { BlockRegistry } from './registry';
import type { LookoutFiring } from './types';

export interface PassResult {
  outcome: 'nothing' | 'fired' | 'unavailable' | 'error';
  note: string;
  firingId?: string;
}

const isReadOnly = (e: unknown): boolean =>
  e instanceof SyncReadOnly ||
  (e as { code?: unknown } | null)?.code === 'SYNC_READ_ONLY' ||
  (e as { name?: unknown } | null)?.name === 'SyncReadOnly';

const messageOf = (e: unknown): string =>
  e instanceof Error ? e.message : String(e);

const plural = (n: number): string => `${n} item${n === 1 ? '' : 's'}`;

/** Evaluates one lookout at a time. Reads and writes go through the three
 *  pass transactions (`begin`, `settle`, `finish`), each atomic where the
 *  database lives; the source is asked here, outside any transaction. It does
 *  not schedule anything: the runner does that from the `PassResult`. */
export function createEvaluator(d: {
  pass: LookoutPassClient;
  blocks: BlockRegistry;
  headsUp: HeadsUp;
  emitFired(p: {
    lookoutId: string;
    firingId: string;
    told: 'push' | 'quiet';
  }): void;
  now(): number;
  newId?: () => string;
  log?: (message: string) => void;
}): {
  pass(lookoutId: string, signal: AbortSignal): Promise<PassResult>;
  recover(signal: AbortSignal): Promise<void>;
} {
  const newId = d.newId ?? randomUUID;

  /** Adds the heads-up, then records the outcome. The firing is already
   *  committed, so a failure here leaves it pending for `recover`. */
  async function tell(
    firing: LookoutFiring,
    signal: AbortSignal,
  ): Promise<'told' | 'skipped' | 'aborted'> {
    if (signal.aborted) return 'aborted';
    // What the caller holds may be old: the lookout can have been deleted
    // since it was read, and its words wiped.
    const current = await d.pass.recheck({ firingId: firing.id });
    if (current === null) return 'skipped';
    if (current.lookoutName === null) {
      await d.pass.finish({
        firingId: firing.id,
        status: 'skipped',
        reason: 'lookout was deleted',
        now: d.now(),
      });
      return 'skipped';
    }
    const added = await d.headsUp.add(
      firingHeadsUp(current.lookoutName, current.firing, d.now()),
    );
    if (signal.aborted) return 'aborted';
    const status = added.rejected === undefined ? 'told' : 'skipped';
    const done = await d.pass.finish({
      firingId: firing.id,
      status,
      reason: added.rejected,
      now: d.now(),
    });
    if (done.gone) {
      // Deleted between the check and now: take back what was just added.
      if (added.rejected === undefined) {
        try {
          await d.headsUp.resolve?.(
            'core.lookouts',
            `core.lookouts:${firing.id}`,
          );
        } catch (e) {
          d.log?.(`lookouts: could not take back a heads-up: ${messageOf(e)}`);
        }
      }
      return 'skipped';
    }
    if (status === 'told') {
      d.emitFired({
        lookoutId: firing.lookoutId,
        firingId: firing.id,
        told: firing.told,
      });
    }
    return status;
  }

  async function run(
    lookoutId: string,
    signal: AbortSignal,
  ): Promise<PassResult> {
    const now = d.now();
    const begun = await d.pass.begin({ lookoutId, now });
    if ('skip' in begun) return { outcome: 'nothing', note: 'not active' };
    const { lookout, version } = begun;
    const def = version.definition;

    let result: SettleResult;
    try {
      const answer = await d.blocks.poll(def.source.block, {
        params: def.source.params,
        everyMin: def.when.everyMin,
        now,
        lookoutStartedAt: lookout.createdAt,
        state: begun.sourceState,
      });
      result =
        answer.status === 'ok'
          ? {
              kind: 'answer',
              items: answer.items,
              state: answer.state,
              ...(answer.asOf !== undefined ? { asOf: answer.asOf } : {}),
            }
          : { kind: 'unavailable', note: answer.reason };
    } catch (e) {
      if (isReadOnly(e)) throw e;
      if ((e as Error)?.name === 'BlockMissing') {
        const entry = version.blocks.find((b) => b.id === def.source.block);
        result = {
          kind: 'missing',
          note: `needs ${entry?.owner || def.source.block}`,
        };
      } else if ((e as Error)?.name === 'BlockBusy') {
        // Queued behind other work: not checked now, never toward broken. A
        // block that started and ran too long (BlockTimeout) is an error.
        result = { kind: 'unavailable', note: messageOf(e) };
      } else {
        result = { kind: 'error', message: messageOf(e) };
      }
    }
    // The lead was lost while the source was being asked: write nothing.
    if (signal.aborted) return { outcome: 'nothing', note: 'stopped' };

    const settled = await d.pass.settle({
      lookoutId,
      version: version.version,
      result,
      now,
      ...(result.kind === 'answer' && result.items.length > 0
        ? { firingId: newId() }
        : {}),
    });

    if (settled.broke) {
      try {
        await d.headsUp.add(
          brokenHeadsUp(
            lookoutId,
            settled.broke.name,
            messageOf(result.kind === 'error' ? result.message : ''),
            now,
          ),
        );
      } catch (e) {
        d.log?.(
          `lookout ${lookoutId}: could not say it broke: ${messageOf(e)}`,
        );
      }
    }
    if (!settled.firing) {
      return {
        outcome: settled.outcome === 'fired' ? 'nothing' : settled.outcome,
        note: settled.note ?? '',
      };
    }

    const { firing } = settled;
    let outcome;
    try {
      outcome = await tell(firing, signal);
    } catch (e) {
      if (isReadOnly(e)) throw e;
      // The firing stays pending: `recover` tells it.
      return {
        outcome: 'error',
        note: `could not tell you: ${messageOf(e)}`,
        firingId: firing.id,
      };
    }
    const count = firing.items.length;
    return {
      outcome: 'fired',
      note:
        outcome === 'skipped'
          ? 'firing skipped'
          : outcome === 'aborted'
            ? 'stopped before telling'
            : `${firing.told === 'push' ? 'told' : 'told quietly'} about ${plural(count)}`,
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
        for (const { firing, lookoutName } of await d.pass.pending()) {
          if (signal.aborted) return;
          if (lookoutName === null) {
            // eslint-disable-next-line no-await-in-loop
            await d.pass.finish({
              firingId: firing.id,
              status: 'skipped',
              reason: 'lookout was deleted',
              now: d.now(),
            });
            continue;
          }
          try {
            // eslint-disable-next-line no-await-in-loop
            await tell(firing, signal);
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
