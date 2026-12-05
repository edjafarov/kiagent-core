import type { Handle, Worker } from '@shared/contracts';

import {
  attachWorker,
  backgroundAdmits,
  backgroundLaneOpen,
} from '../core/boot';
import type { CorePlatform } from '../core/boot';
import {
  workerConsumerName,
  type WorkerWithMissed,
} from '../core/engine/engine';
import type { VisionHelper } from '../providers/apple-vision/vision-helper';
import type { LocalAsrProvider } from '../providers/local-asr';
import type { LocalLlmProvider } from '../providers/local-llm/provider';
import { createAudioWorker } from './audio/audio-worker';
import { createConvertWorker } from './convert/convert-worker';
import { createDescribeWorker } from './describe/describe-worker';
import { sipsConverter } from './describe/sips';
import type { ImageDownscaler } from './vision/downscale';
import { VISION_WORKER } from './vision/identity';
import { pickRasterizer } from './vision/rasterize';
import { createVisionWorker } from './vision/vision-worker';

/** The vision worker's ledger consumer ("worker:vision:v2"). */
export const VISION_CONSUMER = workerConsumerName(VISION_WORKER);

/** A vision model can describe a picture now: one ready here, lent by a
 *  helper, or the describe task routed to a provider. */
const seeModelReady = (platform: CorePlatform): boolean =>
  platform.inference.hasProvider('see') ||
  platform.inference.routes().some((r) => r.task === 'vision.describe');

/** A vision model is on, or can come on without the user (a download). While
 *  this is false pending descriptions wait for the user to turn one on. */
export const seeModelOn = (platform: CorePlatform): boolean =>
  seeModelReady(platform) || platform.inference.mayBecomeReady('see');

export function attachBundledWorkers(
  platform: CorePlatform,
  deps: {
    visionHelper: VisionHelper | null;
    localLlm: LocalLlmProvider;
    localAsr: LocalAsrProvider;
    /** Clamps an image for the vision model. Absent in tests / non-Electron
     *  hosts — the describe worker falls back to a pass-through. */
    downscale?: ImageDownscaler;
  },
): Handle {
  // The parse stage: bytes-less attachments (Gmail) get the same converter
  // local files get at commit time. Plain attachWorker — its re-drive only
  // retries docs whose source was still registering, and parsing needs no
  // inference, so it is not held to the processing window.
  const convertWorker = createConvertWorker({ converter: platform.converter });
  attachWorker(platform, convertWorker);
  // The parser is the same on every device.
  platform.lentWork.register(convertWorker, () => ({
    ready: true,
    can: [],
    now: [],
  }));

  const rasterizer = pickRasterizer(
    deps.visionHelper,
    process.platform,
    platform.converter,
  );
  /** What a device offers for one kind of model work, for lent jobs. */
  const fitness = (kind: 'read' | 'see') => () => {
    const f = platform.inference.fitness().find((x) => x.kind === kind);
    const now = f?.local === 'ready' ? [kind] : [];
    const can = f && f.local !== 'none' ? [kind] : [];
    return { ready: now.length > 0, can, now };
  };
  // Text recognition. No model: its backlog never asks for a download.
  const worker: WorkerWithMissed = Object.assign(
    createVisionWorker({
      rasterizer,
      // A busy device still starts work a helper will answer.
      laneOpen: () => backgroundAdmits(platform, READ_KINDS),
      parsePdfPages: (bytes, signal) =>
        platform.converter.parsePdfPages(bytes, signal),
      foregroundIdle: (signal) => platform.admission.foregroundIdle(signal),
    }),
    {
      // The visual documents the feed passed without an outcome: the
      // re-drive job repairs them.
      missed: (q: { consumer: string; after: number; limit: number }) =>
        platform.store.ledgerMissingVision(q.consumer, q.after, q.limit),
    },
  );
  const handle = platform.engine.attach(worker);
  platform.lentWork.register(worker, fitness('read'));
  // NOT boot.attachWorker: the re-drive job additionally skips outside the
  // processing window and repairs recognition work the feed missed.
  registerRedrive(platform, worker, [], { kinds: READ_KINDS });

  // Descriptions by the vision model, for what recognition left in
  // `metadata.describe`.
  const seeReady = () => seeModelReady(platform);
  const describeWorker = createDescribeWorker({
    rasterizer,
    laneOpen: () => backgroundAdmits(platform, SEE_KINDS),
    foregroundIdle: (signal) => platform.admission.foregroundIdle(signal),
    seeReady,
    downscale: deps.downscale,
    convertImage: sipsConverter(),
  });
  platform.engine.attach(describeWorker);
  platform.lentWork.register(describeWorker, fitness('see'));
  // Deferred descriptions are what asks for the model: the user-approved
  // auto-download path. With no model ready, coming or lent, every image
  // stays parked, and loading them each tick would be for nothing.
  registerRedrive(platform, describeWorker, [deps.localLlm], {
    kinds: SEE_KINDS,
    skip: () =>
      !seeModelOn(platform) && !platform.engine.lendsWork(describeWorker),
  });

  // The audio transcription worker runs the SAME lifecycle over its own
  // consumer/cursor. Its handle is discarded like vision's — shutdown stops
  // every attached worker via engine.stopAll().
  const audioWorker = createAudioWorker({
    totalMemBytes: platform.host.totalMemBytes,
    laneOpen: () => backgroundLaneOpen(platform),
    foregroundIdle: (signal) => platform.admission.foregroundIdle(signal),
    // Demand-driven: every audio candidate asks for the install, so the
    // download runs during the closed processing window (spec §5).
    requestAsr: () => deps.localAsr.ensureInstalled(),
    // Read the INFERENCE PLANE, not the ASR provider: any ready `hear`
    // provider counts, so the worker stays provider-agnostic. Plus the Silero
    // asset: the file route refuses to run without VAD (spec 2026-10-14), so
    // a broken install parks candidates here — before the fetch.
    hearReady: () =>
      deps.localAsr.vadAvailable() &&
      platform.inference
        .providers()
        .some((p) => p.supports.includes('hear') && p.status() === 'ready'),
    // The bundled file-path route — deliberately NOT on WorkerSession (spec §3).
    transcribeFile: (p, o) => deps.localAsr.transcribeFile(p, o),
  });
  platform.engine.attach(audioWorker);
  platform.lentWork.register(audioWorker, () => {
    const hear = platform.inference.fitness().find((f) => f.kind === 'hear');
    const ready =
      deps.localAsr.vadAvailable() &&
      hear !== undefined &&
      hear.local === 'ready';
    const now = ready ? ['hear'] : [];
    const can = hear && hear.local !== 'none' ? ['hear'] : [];
    // Only macOS decodes every format (transcode.ts); elsewhere wav and mp3,
    // and a file in any other format is skipped for good. Every device lists
    // `decode` as part of the work, so one that lacks it hands audio to a
    // device that has it, and never to another that lacks it.
    can.push('decode');
    if (process.platform === 'darwin') now.push('decode');
    return { ready, can, now };
  });
  registerRedrive(platform, audioWorker, [deps.localAsr]);

  return handle;
}

const READ_KINDS = ['read'] as const;
const SEE_KINDS = ['see'] as const;

/** The deferred-work re-drive job shared by the bundled workers: gated on the
 *  processing window, also repairs missed vision work after the feed cursor,
 *  and triggers ONLY the installers passed for this worker — deferred
 *  recognition must never download a model, and deferred audio work must not
 *  keep Gemma installs warm (demand-only downloading, spec §5). The consumer
 *  is DERIVED from the worker (worker:<name>:v<version>) so a version bump can
 *  never desynchronise the gate from the engine's ledger. Exported for tests.
 *  `kinds`: the model work a helper may answer while this device is busy
 *  (absent = the worker runs its model here: the plain lane). `skip`: hold
 *  the re-run of parked work (the installers are still asked). */
export function registerRedrive(
  platform: CorePlatform,
  worker: Worker,
  installers: Array<{ ensureInstalled(): void }>,
  opts: { kinds?: readonly ('see' | 'read')[]; skip?: () => boolean } = {},
): void {
  platform.scheduler.register(
    `worker:${worker.name}`,
    worker.schedule as { every: string },
    async () => {
      const admitted = opts.kinds
        ? backgroundAdmits(platform, opts.kinds)
        : backgroundLaneOpen(platform);
      // Or a helper runs this worker's whole jobs while this device may not.
      if (!admitted && !platform.engine.lendsWork(worker)) return;
      const consumer = workerConsumerName(worker);
      // Existence probe, NOT a fetch: this gate used to pull every deferred
      // seq across the DB worker boundary — 2.1M rows in one structured-clone
      // reply — merely to ask whether the backlog was empty.
      const hasDeferred = await platform.store.ledgerHasDeferred(consumer);
      if (hasDeferred) {
        for (const i of installers) i.ensureInstalled(); // no-op if installed/downloading/opted-out
        if (!opts.skip?.()) await platform.engine.rerunDeferred(worker);
      }
      // A worker that names work the feed missed has it repaired here too.
      if ('missed' in worker) await platform.engine.rerunMissed(worker);
    },
  );
}
