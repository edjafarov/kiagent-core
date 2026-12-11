/**
 * The async face of the pass operations. In production the connection lives in
 * the DB worker, so each call is a `db.proc` (`lookouts.*`); where the
 * connection is in this process (tests, the stdio server) the same functions run
 * directly. Same shape as the attention service. Errors cross the worker
 * boundary as `{ ok: false, error: { name, message } }`, and a `SyncReadOnly`
 * is rebuilt on this side so callers can recognise it.
 */
import type { AppDb } from '../db/app-db';
import { SyncReadOnly } from '../core/sync/role';
import { createLookoutPass, type LookoutPassOps } from './pass';

export type LookoutPassClient = {
  [K in keyof LookoutPassOps]: (
    ...args: Parameters<LookoutPassOps[K]>
  ) => Promise<ReturnType<LookoutPassOps[K]>>;
};

export type PassEnvelope =
  | { ok: true; value: unknown }
  | { ok: false; error: { name: string; message: string } };

const NAMES = ['begin', 'settle', 'recheck', 'finish', 'pending'] as const;

/** The procedures the DB worker registers, wrapping each operation so that a
 *  failure travels as data. */
export function lookoutPassProcs(
  ops: LookoutPassOps,
): Record<string, (args: unknown) => PassEnvelope> {
  const out: Record<string, (args: unknown) => PassEnvelope> = {};
  for (const name of NAMES) {
    out[`lookouts.${name}`] = (args) => {
      try {
        const run = ops[name] as (a: unknown) => unknown;
        return { ok: true, value: run(args) };
      } catch (e) {
        return {
          ok: false,
          error: {
            name: e instanceof Error ? e.name : 'Error',
            message: e instanceof Error ? e.message : String(e),
          },
        };
      }
    };
  }
  return out;
}

function rebuild(error: { name: string; message: string }): Error {
  if (error.name === 'SyncReadOnly') {
    const e = new SyncReadOnly('lookouts');
    e.message = error.message;
    return e;
  }
  const e = new Error(error.message);
  e.name = error.name;
  return e;
}

export function createLookoutPassClient(
  db: Pick<AppDb, '_conn' | 'proc'>,
  opts: { readOnly?(): boolean; now?(): number } = {},
): LookoutPassClient {
  const local = db._conn
    ? createLookoutPass(db._conn, {
        readOnly: opts.readOnly ?? (() => false),
        now: opts.now,
      })
    : null;
  const call = async (name: (typeof NAMES)[number], args: unknown) => {
    if (local) {
      return (local[name] as (a: unknown) => unknown)(args);
    }
    const reply = (await db.proc!(`lookouts.${name}`, args)) as PassEnvelope;
    if (!reply.ok) throw rebuild(reply.error);
    return reply.value;
  };
  return {
    begin: (a) => call('begin', a) as ReturnType<LookoutPassClient['begin']>,
    settle: (a) => call('settle', a) as ReturnType<LookoutPassClient['settle']>,
    recheck: (a) =>
      call('recheck', a) as ReturnType<LookoutPassClient['recheck']>,
    finish: (a) => call('finish', a) as ReturnType<LookoutPassClient['finish']>,
    pending: () =>
      call('pending', undefined) as ReturnType<LookoutPassClient['pending']>,
  };
}
