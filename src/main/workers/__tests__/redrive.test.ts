import type { Worker } from '@shared/contracts';

import { createAdmission } from '../../core/admission';
import { enrichmentInputsFor } from '../../core/boot';
import { workerConsumerName } from '../../core/engine/engine';
import { registerRedrive } from '../index';

/** Minimal CorePlatform stub: registerRedrive touches scheduler.register,
 *  store.ledgerDeferred, engine.rerunDeferred, and (via backgroundLaneOpen)
 *  prefs.get().processing + scheduler.env. */
function makePlatform(deferred: string[]) {
  const registered: Array<{ id: string; cb: () => Promise<void> }> = [];
  const ledgerQueries: string[] = [];
  const reruns: string[] = [];
  const repairs: string[] = [];
  const platform = {
    prefs: { get: () => ({ processing: { enabled: true, window: 'always' } }) },
    host: {
      platform: 'darwin',
      arch: 'arm64',
      cores: 8,
      totalMemBytes: 16 * 1024 ** 3,
    },
    llmAccel: () => null,
    scheduler: {
      env: { onBattery: false, userActive: false },
      register: (id: string, _s: unknown, cb: () => Promise<void>) => {
        registered.push({ id, cb });
      },
    },
    store: {
      // The gate must ask "is there any?", never "give me all of them".
      // Pulling the whole backlog here returned 2,136,099 rows in ONE
      // structured-clone reply and killed the DB worker thread
      // (SIGTRAP on V8Worker, 2026-08-24 11:26, ~2.5 min after the tick).
      ledgerHasDeferred: async (consumer: string) => {
        ledgerQueries.push(consumer);
        return deferred.includes(consumer);
      },
      ledgerDeferred: async () => {
        throw new Error(
          'registerRedrive must not materialize the backlog to gate on it',
        );
      },
    },
    engine: {
      syncing: () => false,
      rerunDeferred: async (w: Worker) => {
        reruns.push(w.name);
      },
      rerunMissed: async (w: Worker) => {
        repairs.push(w.name);
      },
    },
  };
  (platform as Record<string, unknown>).admission = createAdmission({
    slots: 1,
    userActive: () => false,
    enrichment: enrichmentInputsFor(() => platform as never),
  });
  return {
    platform: platform as never,
    registered,
    ledgerQueries,
    reruns,
    repairs,
  };
}

const worker = (name: string, version: number): Worker =>
  ({
    name,
    version,
    schedule: { every: '30m' },
    matches: () => false,
    work: async () => 'skip',
  }) as Worker;

describe('workerConsumerName', () => {
  it('derives worker:<name>:v<version>', () => {
    expect(workerConsumerName(worker('audio', 2))).toBe('worker:audio:v2');
  });
});

describe('registerRedrive', () => {
  it('queries the ledger under the DERIVED consumer — a version bump moves the gate (v1-constant desync regression)', async () => {
    const { platform, registered, ledgerQueries } = makePlatform([]);
    registerRedrive(platform, worker('audio', 2), []);
    await registered[0].cb();
    expect(ledgerQueries).toEqual(['worker:audio:v2']);
  });

  it('runs ONLY its own installers, and only when deferred work exists', async () => {
    const calls: string[] = [];
    const llm = { ensureInstalled: () => calls.push('llm') };
    const asr = { ensureInstalled: () => calls.push('asr') };

    // vision has deferred work → llm install requested, asr NOT (deferred
    // OCR work must never download whisper — spec §5)
    const a = makePlatform(['worker:vision:v1']);
    // vision declares the work the feed missed, as its registration does
    const vision = { ...worker('vision', 1), missed: async () => [] };
    registerRedrive(a.platform, vision, [llm]);
    await a.registered[0].cb();
    expect(calls).toEqual(['llm']);
    expect(a.reruns).toEqual(['vision']);
    expect(a.repairs).toEqual(['vision']); // a worker that declares missed work has it repaired

    // audio has deferred work → asr install requested, llm NOT (deferred
    // audio work must not keep Gemma installs warm — spec §5)
    calls.length = 0;
    const b = makePlatform(['worker:audio:v2']);
    registerRedrive(b.platform, worker('audio', 2), [asr]);
    await b.registered[0].cb();
    expect(calls).toEqual(['asr']);
    expect(b.repairs).toEqual([]); // no missed-work query declared: no repair
  });

  it('a held re-drive still asks for the install, but loads no parked work', async () => {
    const calls: string[] = [];
    const llm = { ensureInstalled: () => calls.push('llm') };
    const held = makePlatform(['worker:describe:v1']);
    registerRedrive(held.platform, worker('describe', 1), [llm], {
      skip: () => true,
    });
    await held.registered[0].cb();
    expect(calls).toEqual(['llm']);
    expect(held.reruns).toEqual([]);

    const free = makePlatform(['worker:describe:v1']);
    registerRedrive(free.platform, worker('describe', 1), [llm], {
      skip: () => false,
    });
    await free.registered[0].cb();
    expect(free.reruns).toEqual(['describe']);
    expect(free.repairs).toEqual([]); // no missed-work query declared: no repair
  });

  it('does nothing when the ledger is empty', async () => {
    const calls: string[] = [];
    const { platform, registered, reruns } = makePlatform([]);
    registerRedrive(platform, worker('audio', 2), [
      { ensureInstalled: () => calls.push('asr') },
    ]);
    await registered[0].cb();
    expect(calls).toEqual([]);
    expect(reruns).toEqual([]);
  });
});
