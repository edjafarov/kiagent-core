/**
 * `host.jobs` (platform 2.23.0): the jobs an extension declares, with what
 * core knows wired in. It runs where the extension runs: a job's `run` is a
 * function, so nothing here crosses the RPC boundary except the events it
 * listens to.
 *
 * Core supplies: who leads (unless the extension passes its own gate), the
 * corpus event, the power rule (the scheduler's: on battery and warm), the
 * computer waking from sleep, and the stop when the extension is
 * deactivated.
 */
import type { SyncRoleWire } from '@shared/contracts';
import {
  createJobs,
  POWER_PARKED,
  POWER_RESUMED,
  type Jobs,
  type JobsDeps,
  type JobsRole,
} from '@shared/extension-jobs';

export interface HostJobsOptions {
  /** The extension's own leader gate. Left out, core's answer is used:
   *  `host.role.get()` and the `sync.role` event. Until the first answer the
   *  device counts as not leading. */
  role?: JobsRole;
  /** Where "job x failed" goes. Default: the extension's log. */
  log?: (level: 'warn', message: string) => void;
}

export interface HostJobs {
  /** A set of jobs: `add` them, then `start()`. Core stops them when the
   *  extension is deactivated; an extension that needs an order between its
   *  own teardown steps calls `stop()` itself first. */
  create(opts?: HostJobsOptions): Jobs;
}

type Events = NonNullable<JobsDeps['events']>;

const ROLE_ATTEMPTS = 4;
const ROLE_BACKOFF_MS = 500;

export function createHostJobs(d: {
  events: Events;
  role: { get(): Promise<SyncRoleWire> };
  /** The power rule as the host started. */
  parked: boolean;
  log(level: 'warn', message: string): void;
  /** Test seam for the role retry. */
  sleep?: (ms: number) => Promise<void>;
}): { jobs: HostJobs; stopAll(): Promise<void> } {
  const sleep =
    d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const created: Jobs[] = [];
  const offs: Array<() => void> = [];
  let stopped = false;

  // -- the power rule and the wake from sleep: listened to once, for every set
  let { parked } = d;
  const powerListeners = new Set<() => void>();
  const resumeListeners = new Set<() => void>();
  let listening = false;
  const listen = (): void => {
    if (listening) return;
    listening = true;
    offs.push(
      d.events.on(POWER_PARKED, (payload, meta) => {
        // only core's own event: any extension can emit the name
        if (meta?.from !== 'platform') return;
        const next = (payload as { parked?: unknown } | null)?.parked === true;
        if (next === parked) return;
        parked = next;
        for (const fn of [...powerListeners]) fn();
      }),
      d.events.on(POWER_RESUMED, (_payload, meta) => {
        if (meta?.from !== 'platform') return;
        for (const fn of [...resumeListeners]) fn();
      }),
    );
  };

  // -- who leads, when the extension brings no gate of its own
  let ownRole: JobsRole | null = null;
  const coreRole = (): JobsRole => {
    if (ownRole) return ownRole;
    let leader = false;
    let heard = false;
    const openers: Array<() => void> = [];
    const closers: Array<() => void> = [];
    const take = (next: boolean): void => {
      if (next === leader) return;
      leader = next;
      for (const fn of next ? openers : closers) fn();
    };
    offs.push(
      d.events.on('sync.role', (payload, meta) => {
        if (meta?.from !== 'platform') return;
        const p = payload as SyncRoleWire | null;
        if (typeof p?.leader !== 'boolean') return;
        heard = true;
        take(p.leader);
      }),
    );
    // `sync.role` fires only on a change and a device on its own never gets
    // one, so the first answer is asked for, a few times if need be.
    void (async () => {
      for (let i = 1; !stopped; i += 1) {
        try {
          const got = await d.role.get();
          // an event that landed meanwhile is newer than this answer
          if (!heard && !stopped) take(got.leader === true);
          return;
        } catch (e) {
          if (i >= ROLE_ATTEMPTS) {
            d.log(
              'warn',
              `jobs: could not ask who leads, leader-only jobs wait for the next change: ${e instanceof Error ? e.message : String(e)}`,
            );
            return;
          }
          await sleep(ROLE_BACKOFF_MS * i);
        }
      }
    })();
    ownRole = {
      isLeader: () => leader,
      onOpen: (fn) => void openers.push(fn),
      onClose: (fn) => void closers.push(fn),
    };
    return ownRole;
  };

  return {
    jobs: {
      create(opts = {}) {
        if (stopped) throw new Error('host.jobs: the extension is stopping');
        listen();
        const jobs = createJobs({
          role: opts.role ?? coreRole(),
          events: d.events,
          power: {
            parked: () => parked,
            onChange: (fn) => {
              powerListeners.add(fn);
              return () => void powerListeners.delete(fn);
            },
          },
          onResume: (fn) => {
            resumeListeners.add(fn);
            return () => void resumeListeners.delete(fn);
          },
          log: opts.log ?? d.log,
        });
        created.push(jobs);
        return jobs;
      },
    },
    /** The extension was deactivated: abort every run and wait for them. */
    async stopAll() {
      stopped = true;
      offs.splice(0).forEach((off) => off());
      await Promise.allSettled(created.splice(0).map((j) => j.stop()));
    },
  };
}
