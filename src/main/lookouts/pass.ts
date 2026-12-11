/**
 * The three transactions of one evaluation pass, plus the read of pending
 * firings. They run where the database connection lives (the DB worker in
 * production), so each one decides and writes inside a single transaction:
 * nothing read in main can go stale between the read and the write.
 */
import type BetterSqlite3 from 'better-sqlite3';

import type { LookoutItem } from '../../shared/lookout-blocks';
import { SyncReadOnly } from '../core/sync/role';
import { decide } from './decide';
import { oneLine, TITLE_MAX } from './heads-up-text';
import {
  createLookoutStore,
  type KeyChange,
  type KeyText,
  type LookoutStore,
} from './store';
import type { Lookout, LookoutFiring, LookoutVersion } from './types';

export const STOP_REASON = 'Told you once, then stopped';
const MAX_ERRORS = 3;
const DAY = 24 * 60 * 60_000;
const MIN = 60_000;
const TITLE_CAP = 200;
const DETAIL_CAP = 400;

/** One line, cut to `max` code points; empty is no text. */
const textOf = (text: string | undefined, max: number): string | null =>
  oneLine(text ?? '', max) || null;

export type BeginResult =
  | { lookout: Lookout; version: LookoutVersion; sourceState: unknown }
  | { skip: 'not active' };

export type SettleResult =
  | { kind: 'answer'; items: LookoutItem[]; state?: unknown; asOf?: number }
  | { kind: 'unavailable'; note: string }
  | { kind: 'missing'; note: string }
  | { kind: 'error'; message: string };

export interface SettleInput {
  lookoutId: string;
  version: number;
  result: SettleResult;
  now: number;
  /** Given whenever the answer has items; used only if something fires. */
  firingId?: string;
}

export interface SettleOutput {
  outcome: 'nothing' | 'fired' | 'unavailable' | 'error';
  note?: string;
  firing?: LookoutFiring;
  broke?: { name: string };
}

export interface FinishInput {
  firingId: string;
  status: 'told' | 'skipped';
  reason?: string;
  now: number;
}

export interface PendingFiring {
  firing: LookoutFiring;
  /** null when the lookout is gone. */
  lookoutName: string | null;
}

export interface LookoutPassOps {
  begin(a: { lookoutId: string; now: number }): BeginResult;
  settle(a: SettleInput): SettleOutput;
  /** The firing as it is now, and null for the name when its lookout is gone. */
  recheck(a: { firingId: string }): PendingFiring | null;
  finish(a: FinishInput): { stopped: boolean; gone?: boolean };
  pending(): PendingFiring[];
}

const plural = (n: number): string => `${n} item${n === 1 ? '' : 's'}`;

export function createLookoutPass(
  db: BetterSqlite3.Database,
  opts: { readOnly(): boolean; now?(): number },
): LookoutPassOps {
  const store: LookoutStore = createLookoutStore(db, {
    readOnly: opts.readOnly,
    now: opts.now ?? Date.now,
  });
  const leading = (what: string): void => {
    if (opts.readOnly()) throw new SyncReadOnly(what);
  };

  /** The lookout and its version when it can be evaluated now. */
  const active = (
    lookoutId: string,
    version?: number,
  ): { lookout: Lookout; version: LookoutVersion } | null => {
    const lookout = store.get(lookoutId);
    if (
      !lookout ||
      lookout.deletedAt !== null ||
      lookout.state !== 'active' ||
      lookout.activeVersion === null ||
      (version !== undefined && lookout.activeVersion !== version)
    ) {
      return null;
    }
    const v = store.version(lookoutId, lookout.activeVersion);
    return v ? { lookout, version: v } : null;
  };

  const resetErrors = (id: string): void => {
    if ((store.runtime(id)?.errors ?? 0) > 0)
      store.setRuntime(id, { errors: 0 });
  };

  const pushed = db.prepare(
    `SELECT COALESCE(SUM(at >= ?), 0) AS recent, MAX(at) AS last
       FROM lookout_firings
      WHERE lookout_id = ? AND status = 'told' AND told = 'push'`,
  );

  /** Only firings that notified count: a quiet one neither uses the cap nor
   *  restarts the cooldown. */
  const decideTold = (
    lookoutId: string,
    rule: LookoutVersion['definition']['tell'],
    now: number,
  ): 'push' | 'quiet' => {
    if (rule.notify === 'quiet') return 'quiet';
    const r = pushed.get(now - DAY, lookoutId) as {
      recent: number;
      last: number | null;
    };
    if (r.recent >= rule.capPerDay) return 'quiet';
    if (
      rule.cooldownMin !== undefined &&
      r.last !== null &&
      now - r.last < rule.cooldownMin * MIN
    ) {
      return 'quiet';
    }
    return 'push';
  };

  const waitingLeft = db.prepare(
    `SELECT count(*) AS n FROM lookout_keys WHERE lookout_id = ? AND status = 'waiting'`,
  );

  return {
    begin({ lookoutId }) {
      leading('evaluate a lookout');
      const a = active(lookoutId);
      if (!a) return { skip: 'not active' };
      return {
        lookout: a.lookout,
        version: a.version,
        sourceState: store.sourceState(lookoutId)?.state ?? null,
      };
    },

    settle(input) {
      leading('record a lookout pass');
      return db.transaction((): SettleOutput => {
        const { lookoutId, result, now } = input;
        const a = active(lookoutId, input.version);
        if (!a) return { outcome: 'nothing', note: 'not active' };

        if (result.kind === 'unavailable' || result.kind === 'missing') {
          resetErrors(lookoutId);
          return { outcome: 'unavailable', note: result.note };
        }
        if (result.kind === 'error') {
          const errors = (store.runtime(lookoutId)?.errors ?? 0) + 1;
          store.setRuntime(lookoutId, { errors });
          if (errors >= MAX_ERRORS) {
            store.setState(lookoutId, 'broken', result.message);
            return {
              outcome: 'error',
              note: result.message,
              broke: { name: a.lookout.name },
            };
          }
          return { outcome: 'error', note: result.message };
        }

        resetErrors(lookoutId);
        const def = a.version.definition;
        const ledger = store.keys(lookoutId);
        // A completed answer pass always leaves a source-state row, so no row
        // means no pass has finished (or a change reset it): unknown keys
        // follow `baseline`, known keys keep their status.
        const firstPass = store.sourceState(lookoutId) === null;
        const d = decide(
          ledger,
          result.items,
          def.when,
          now,
          firstPass,
          result.asOf,
        );
        const keyChanges = d.changes.map(
          (c): KeyChange => (c.status === 'gone' ? { ...c, goneAt: now } : c),
        );
        // The first item per key, as decide reads it: two items sharing a key
        // must not rewrite the key with each other's text on every pass.
        const firstOf = new Map<string, LookoutItem>();
        for (const it of result.items) {
          if (!firstOf.has(it.key)) firstOf.set(it.key, it);
        }
        const keyText = [...firstOf.values()].map(
          (it): KeyText => ({
            key: it.key,
            title: textOf(it.title, TITLE_CAP),
            detail: textOf(it.detail, DETAIL_CAP),
            docId: it.docIds?.[0] || null,
          }),
        );
        if (d.fire.length === 0) {
          store.commitPass({
            lookoutId,
            keyChanges,
            keyText,
            sourceState: result.state,
          });
          if (
            def.when.stopWhenGone === true &&
            d.waiting === 0 &&
            d.changes.some((c) => c.status === 'gone')
          ) {
            store.setState(lookoutId, 'stopped', 'Nothing left to wait for');
            return { outcome: 'nothing', note: 'nothing left to wait for' };
          }
          return {
            outcome: 'nothing',
            note:
              (d.held ?? 0) > 0
                ? 'waiting for mail to be checked once more'
                : d.waiting > 0
                  ? `waiting on ${plural(d.waiting)}`
                  : 'nothing new',
          };
        }

        if (input.firingId === undefined) {
          throw new Error('settle: something fires but no firingId was given');
        }
        const told = decideTold(lookoutId, def.tell, now);
        const title =
          d.fire.length === 1
            ? oneLine(d.fire[0].title ?? '', TITLE_MAX) ||
              oneLine(a.lookout.name, TITLE_MAX)
            : oneLine(`${d.fire.length} things: ${a.lookout.name}`, TITLE_MAX);
        const firing: Omit<LookoutFiring, 'attentionId' | 'note'> = {
          id: input.firingId,
          lookoutId,
          version: a.version.version,
          at: now,
          status: 'pending',
          told,
          items: d.fire,
          title,
          body: null,
        };
        store.commitPass({
          lookoutId,
          keyChanges: [
            ...keyChanges,
            ...d.fire.map(
              (it): KeyChange => ({
                key: it.key,
                status: 'fired',
                firedAt: now,
                firingId: input.firingId,
              }),
            ),
          ],
          keyText,
          sourceState: result.state,
          firing,
        });
        return {
          outcome: 'fired',
          firing: { ...firing, attentionId: null, note: null },
        };
      })();
    },

    finish(input) {
      leading('finish a lookout firing');
      return db.transaction((): { stopped: boolean; gone?: boolean } => {
        const firing = store.firing(input.firingId);
        // Finishing twice is harmless: the second call changes nothing.
        if (!firing || firing.status !== 'pending') return { stopped: false };
        const owner = store.get(firing.lookoutId);
        if (!owner || owner.deletedAt !== null) {
          // Deleted while it was being told: it was never told, and whatever
          // was added for it must be taken back (`gone`).
          store.finishFiring(firing.id, {
            status: 'skipped',
            attentionId: null,
            note: 'lookout was deleted',
          });
          return { stopped: false, gone: true };
        }
        store.finishFiring(firing.id, {
          status: input.status,
          attentionId:
            input.status === 'told' ? `core.lookouts:${firing.id}` : null,
          note: input.reason ?? null,
        });
        const lookout = store.get(firing.lookoutId);
        if (
          !lookout ||
          lookout.deletedAt !== null ||
          lookout.state !== 'active'
        ) {
          return { stopped: false };
        }
        // The rules now in force, not those the firing was made under: a
        // change made while it was being told applies to it.
        const stop =
          lookout.activeVersion === null
            ? undefined
            : store.version(firing.lookoutId, lookout.activeVersion)?.definition
                .when.stopAfterFirstFiring;
        const waiting = (waitingLeft.get(firing.lookoutId) as { n: number }).n;
        if (stop === true || (stop !== false && waiting === 0)) {
          store.setState(
            firing.lookoutId,
            'stopped',
            input.status === 'told'
              ? STOP_REASON
              : oneLine(
                  `Could not tell you: ${input.reason ?? 'unknown reason'}`,
                  200,
                ),
          );
          return { stopped: true };
        }
        return { stopped: false };
      })();
    },

    recheck({ firingId }) {
      const firing = store.firing(firingId);
      if (!firing || firing.status !== 'pending') return null;
      const l = store.get(firing.lookoutId);
      return { firing, lookoutName: l && l.deletedAt === null ? l.name : null };
    },

    pending() {
      return store.pendingFirings().map((firing) => {
        const l = store.get(firing.lookoutId);
        return {
          firing,
          lookoutName: l && l.deletedAt === null ? l.name : null,
        };
      });
    },
  };
}
