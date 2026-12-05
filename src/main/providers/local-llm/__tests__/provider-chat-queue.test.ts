import fs from 'fs';
import path from 'path';
import fsp, { mkdtemp } from 'fs/promises';
import { tmpdir } from 'os';
import type { Lane, Prefs } from '@shared/contracts';
import { createLocalLlmProvider } from '../provider';
import type { ServerLike } from '../provider';
import type { ModelDescriptor } from '../models';
import { CURATED_MODEL, EMBEDDING_MODEL } from '../models';

jest.mock('../api');
jest.mock('../capability');

const mockApi = jest.mocked(require('../api'), { shallow: true });
const mockCapability = jest.mocked(require('../capability'), { shallow: true });

function prefs(): Prefs {
  const current = {
    theme: 'system' as const,
    logLevel: 'info' as const,
    launchAtLogin: false,
    showInMenuBar: false,
    processing: { enabled: true, window: 'always' as const },
    models: { override: 'auto', autoInstall: true },
  } as any;
  return {
    get: () => current,
    patch: async () => {},
    onChange: () => () => {},
  };
}

/** llama-server as the provider sees it: it answers four requests at a time
 *  and fails one that arrives while four are being answered. Each request
 *  stays open until the test finishes it. */
function fakeLlama() {
  const open = new Map<string, (text: string) => void>();
  const sent: string[] = [];
  let most = 0;
  const waiters = new Set<() => void>();
  mockApi.chatText.mockImplementation((_base: string, prompt: string) => {
    if (open.size >= 4)
      return Promise.reject(
        new Error('HTTP 500: Context size has been exceeded.'),
      );
    sent.push(prompt);
    return new Promise<string>((resolve) => {
      open.set(prompt, (text) => {
        open.delete(prompt);
        resolve(text);
      });
      most = Math.max(most, open.size);
      for (const w of [...waiters]) w();
    });
  });
  return {
    sent,
    most: () => most,
    openNow: () => [...open.keys()],
    finish(prompt: string) {
      const done = open.get(prompt);
      if (!done) throw new Error(`'${prompt}' is not being answered`);
      done(`answer to ${prompt}`);
    },
    /** Resolves once the server is answering `prompt`. */
    answering(prompt: string): Promise<void> {
      return new Promise((resolve) => {
        const check = () => {
          if (!open.has(prompt)) return;
          waiters.delete(check);
          resolve();
        };
        waiters.add(check);
        check();
      });
    },
  };
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0));
};

describe('local model: whose call is sent to llama-server', () => {
  let tmpDir: string;
  let provider: ReturnType<typeof createLocalLlmProvider>;

  const ask = (
    prompt: string,
    lane: Lane,
    task?: string,
    signal?: AbortSignal,
  ): Promise<unknown> =>
    provider.handle({
      kind: 'complete',
      payload: { prompt, task },
      lane,
      signal,
    });

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(tmpdir(), 'provider-queue-'));
    jest.clearAllMocks();
    mockCapability.checkCapability.mockReturnValue({ ok: true });
    for (const m of [CURATED_MODEL, EMBEDDING_MODEL]) {
      const dir = path.join(tmpDir, m.id);
      await fsp.mkdir(dir, { recursive: true });
      for (const f of m.files)
        await fsp.writeFile(path.join(dir, f.name), 'mock-content');
    }
    const server: ServerLike = {
      start: async () => {},
      stop: async () => {},
      baseUrl: () => 'http://x',
    };
    provider = createLocalLlmProvider({
      llamaBinaryPath: '/bin/llama-server',
      modelsDir: tmpDir,
      prefs: prefs(),
      log: jest.fn(),
      host: {
        platform: 'darwin' as NodeJS.Platform,
        arch: 'arm64',
        cores: 10,
        totalMemBytes: 64 * 1024 ** 3,
      },
      detect: async () => ({
        accel: 'metal' as const,
        capacityBytes: 64 * 1024 ** 3,
      }),
      download: jest.fn(async () => {}),
      makeServer: () => server,
      idleStopMs: 60_000,
      filesPresent: (_m: ModelDescriptor, dir: string) => fs.existsSync(dir),
    } as any);
  });

  afterEach(async () => {
    await provider.dispose();
    await fsp.rm(tmpDir, { recursive: true, force: true });
  });

  it('with four background jobs asking, a person is answered at once and the fourth job waits', async () => {
    const llama = fakeLlama();
    const jobs = ['b1', 'b2', 'b3', 'b4'].map((p) => ask(p, 'background', p));
    await llama.answering('b3');
    await settle();
    expect(llama.openNow()).toEqual(['b1', 'b2', 'b3']);

    const person = ask('hello', 'interactive');
    await llama.answering('hello');
    expect(llama.openNow()).toEqual(['b1', 'b2', 'b3', 'hello']);

    // a background answer comes back while the person still waits: the
    // fourth job does not take its place
    llama.finish('b1');
    await settle();
    expect(llama.openNow()).toEqual(['b2', 'b3', 'hello']);

    llama.finish('hello');
    await expect(person).resolves.toBe('answer to hello');
    await llama.answering('b4');
    for (const p of ['b2', 'b3', 'b4']) llama.finish(p);
    await expect(Promise.all(jobs)).resolves.toEqual([
      'answer to b1',
      'answer to b2',
      'answer to b3',
      'answer to b4',
    ]);
  });

  it('500 background calls from four features and a person now and then: none fails', async () => {
    const llama = fakeLlama();
    const features = ['classify', 'people', 'memory', 'deadlines'];
    const calls: Promise<unknown>[] = [];
    for (let i = 0; i < 500; i += 1)
      calls.push(ask(`m${i}`, 'background', features[i % 4]));
    for (let i = 0; i < 10; i += 1) calls.push(ask(`p${i}`, 'interactive'));
    let answered = 0;
    while (answered < 510) {
      await settle();
      const now = llama.openNow();
      expect(now.length).toBeGreaterThan(0);
      for (const p of now) {
        llama.finish(p);
        answered += 1;
      }
    }
    const results = await Promise.allSettled(calls);
    expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
    expect(llama.most()).toBeLessThanOrEqual(4);
    // the ten people went ahead of the 497 background calls still waiting
    expect(
      llama.sent.slice(0, 20).filter((p) => p.startsWith('p')),
    ).toHaveLength(10);
  });

  it('features take turns: one backlog does not keep another feature out', async () => {
    const llama = fakeLlama();
    const calls = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'].map((p) =>
      ask(p, 'background', 'import'),
    );
    calls.push(ask('b1', 'background', 'brief'));
    await llama.answering('a3');
    await settle();
    llama.finish('a1');
    // 'brief' never had a turn, 'import' just had three
    await llama.answering('b1');
    expect(llama.sent).toEqual(['a1', 'a2', 'a3', 'b1']);
    while (llama.openNow().length > 0) {
      for (const p of llama.openNow()) llama.finish(p);
      await settle();
    }
    await Promise.all(calls);
    expect(llama.sent).toEqual(['a1', 'a2', 'a3', 'b1', 'a4', 'a5', 'a6']);
  });

  it('a waiting call that is cancelled is never sent', async () => {
    const llama = fakeLlama();
    const jobs = ['b1', 'b2', 'b3'].map((p) => ask(p, 'background', p));
    await llama.answering('b3');
    const stop = new AbortController();
    const waiting = ask('b4', 'background', 'b4', stop.signal);
    await settle();
    stop.abort();
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    for (const p of ['b1', 'b2', 'b3']) llama.finish(p);
    await Promise.all(jobs);
    await settle();
    expect(llama.sent).toEqual(['b1', 'b2', 'b3']);
  });

  it('embeddings wait for the answers being written, not for the backlog behind them', async () => {
    const llama = fakeLlama();
    mockApi.embedTexts.mockResolvedValue([new Float32Array([1])]);
    const running = ['b1', 'b2', 'b3'].map((p) => ask(p, 'background', p));
    const backlog = ['b4', 'b5'].map((p) =>
      ask(p, 'background', p).then(
        () => 'answered',
        (e: Error) => e.name,
      ),
    );
    await llama.answering('b3');
    await settle();
    const embed = provider.embedProvider.handle({
      kind: 'embed',
      payload: { texts: ['x'] },
      lane: 'background',
    });
    for (const p of ['b1', 'b2', 'b3']) llama.finish(p);
    await Promise.all(running);
    await expect(embed).resolves.toEqual([new Float32Array([1])]);
    // the model is held for embeddings now: the backlog is told so
    await expect(Promise.all(backlog)).resolves.toEqual([
      'LaneClosedError',
      'LaneClosedError',
    ]);
    expect(llama.sent).toEqual(['b1', 'b2', 'b3']);
  });
});
