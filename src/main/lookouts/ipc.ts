/**
 * The app's own screens reach lookouts and the heads-up mute list here. Every
 * lookout channel calls `coreOps.run` with the lookouts operations, the one
 * path the AI tools take too, so each works the same on a follower. The
 * service checks the payloads; this file checks the outer shape of what the
 * renderer sends. Sender validation is in ipc-sender.ts.
 */
import type { InvokeHandlers } from '@shared/ipc';
import {
  MAX_MUTED_CLIENTS,
  clientKey,
  mutedClientNames,
} from '@shared/user-pref-keys';

import type { CoreOps } from '../core/ops';
import type { CorePrefs } from '../core/prefs';

export const LOOKOUT_CHANNELS = [
  'lookouts:catalog',
  'lookouts:list',
  'lookouts:get',
  'lookouts:preview',
  'lookouts:create',
  'lookouts:manage',
  'headsup:clients',
  'headsup:mute',
] as const;

const ID_MAX = 100;
const ACTIONS = ['pause', 'resume', 'stop', 'delete'] as const;
type Action = (typeof ACTIONS)[number];

interface LookoutsRequestError extends Error {
  code: 'LOOKOUTS_INVALID_REQUEST';
}

function requestError(what: string): LookoutsRequestError {
  return Object.assign(new Error(`invalid lookouts request: ${what}`), {
    code: 'LOOKOUTS_INVALID_REQUEST' as const,
  });
}

function record(
  value: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  if (
    typeof value !== 'object' ||
    value === null ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    throw requestError('not an object');
  for (const key of Reflect.ownKeys(value)) {
    const d =
      typeof key === 'string'
        ? Object.getOwnPropertyDescriptor(value, key)
        : null;
    if (!d || !keys.includes(key as string) || !('value' in d))
      throw requestError('unexpected field');
  }
  return value as Record<string, unknown>;
}

function idOf(value: unknown, what: string): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > ID_MAX)
    throw requestError(`${what} must be a short id`);
  return value;
}

export function validateLookoutIdRequest(request: unknown): { id: string } {
  return { id: idOf(record(request, ['id']).id, 'id') };
}

export function validateLookoutCreateRequest(request: unknown): {
  draftId: string;
} {
  return { draftId: idOf(record(request, ['draftId']).draftId, 'draftId') };
}

export function validateLookoutManageRequest(request: unknown): {
  id: string;
  action: Action;
} {
  const r = record(request, ['id', 'action']);
  if (
    typeof r.action !== 'string' ||
    !(ACTIONS as readonly string[]).includes(r.action)
  )
    throw requestError('unknown action');
  return { id: idOf(r.id, 'id'), action: r.action as Action };
}

/** Only the outer shape: the service checks the rest, in sentences. */
export function validateLookoutPreviewRequest(
  request: unknown,
): Record<string, unknown> {
  const r = record(request, [
    'request',
    'name',
    'recipe',
    'params',
    'definition',
  ]);
  if (typeof r.request !== 'string') throw requestError('request must be text');
  return r;
}

export function validateHeadsUpMuteRequest(request: unknown): {
  client: string;
  muted: boolean;
} {
  const r = record(request, ['client', 'muted']);
  const { client, muted } = r;
  if (typeof client !== 'string' || typeof muted !== 'boolean')
    throw requestError('client must be text');
  const key = clientKey(client);
  if (key === '') throw requestError('client must not be blank');
  return { client: key, muted };
}

const APP = { client: null, transport: 'app' } as const;

export function lookoutsInvokeHandlers(d: {
  coreOps: Pick<CoreOps, 'run'>;
  prefs: Pick<CorePrefs, 'getCore' | 'patch'>;
}): Pick<InvokeHandlers, (typeof LOOKOUT_CHANNELS)[number]> {
  const run = (op: Parameters<CoreOps['run']>[0], args: unknown) =>
    d.coreOps.run(op, args, APP);
  const muted = (): string[] =>
    mutedClientNames(d.prefs.getCore('core.headsup'));
  return {
    'lookouts:catalog': () => run('lookouts.catalog', {}) as never,
    'lookouts:list': () => run('lookouts.list', {}) as never,
    'lookouts:get': async (req) =>
      run('lookouts.get', validateLookoutIdRequest(req)) as never,
    'lookouts:preview': async (req) =>
      run('lookouts.preview', validateLookoutPreviewRequest(req)) as never,
    'lookouts:create': async (req) =>
      run('lookouts.create', validateLookoutCreateRequest(req)) as never,
    'lookouts:manage': async (req) =>
      run('lookouts.manage', validateLookoutManageRequest(req)) as never,
    'headsup:clients': async () => {
      const mutedNow = new Set(muted());
      const byName = new Map<string, number>();
      // The apps that asked are known to the leading device only.
      let partial = false;
      try {
        const answer = (await run('headsup.clients', {})) as {
          seen?: { name: string; lastAt: number }[];
        };
        for (const s of answer?.seen ?? []) byName.set(s.name, s.lastAt);
      } catch {
        partial = true;
      }
      for (const name of mutedNow) if (!byName.has(name)) byName.set(name, 0);
      return {
        ...(partial ? { partial: true } : {}),
        clients: [...byName]
          .map(([name, lastAt]) => ({
            name,
            lastAt,
            muted: mutedNow.has(name),
          }))
          .sort((a, b) => b.lastAt - a.lastAt || a.name.localeCompare(b.name)),
      };
    },
    'headsup:mute': async (req) => {
      const { client, muted: wanted } = validateHeadsUpMuteRequest(req);
      const current = muted();
      const next = wanted
        ? [...new Set([...current, client])]
        : current.filter((n) => n !== client);
      if (next.length > MAX_MUTED_CLIENTS)
        throw new Error(`You can mute up to ${MAX_MUTED_CLIENTS} apps.`);
      if (next.length === current.length && wanted === current.includes(client))
        return;
      // The same path as `prefs:patch`: a follower forwards it to the leader.
      await d.prefs.patch({ headsup: { muted: next } });
    },
  };
}
