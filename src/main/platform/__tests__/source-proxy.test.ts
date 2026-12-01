/** @jest-environment node */
import type {
  AuthChannel,
  Batch,
  Cap,
  DocumentInput,
  Session,
} from '@shared/contracts';
import type { Contributions } from '@shared/extension-rpc';
import { SourceAuthError } from '@shared/source-errors';

import { abortError } from '@main/core/abort';

import { runExtensionHost } from '../extension-host-entry';
import { createSourceProxySet } from '../source-proxy';
import { createInMemoryHostPair, createRpcEndpoint } from '../transport';

const BOOT = {
  kind: 'bootstrap' as const,
  v: 1 as const,
  extensionId: 'test.basic',
  entryAbsPath: '/virtual/e.js',
  dataDir: '/virtual/d',
  caps: [] as Cap[],
};
const account = {
  id: 'acc1',
  source: 'basicsrc',
  identifier: 'x',
  config: {},
  status: 'connecting',
  cursor: null,
  createdAt: 'now',
} as never;

const fixtureModule = {
  async activate() {
    return {
      sources: [
        {
          descriptor: {
            id: 'basicsrc',
            name: 'Basic',
            documentTypes: ['t'],
            auth: 'password' as const,
          },
          async connect(auth: AuthChannel) {
            const a = await auth.prompt({});
            auth.status('connected');
            return { identifier: String(a.user) };
          },
          async *pull(session: Session, cursor: { n: number } | null) {
            let n = cursor?.n ?? 0;
            while (n < 3) {
              if (session.signal.aborted) return;
              yield {
                phase: 'backfill',
                items: [{ n }],
                cursor: { n: n + 1 },
                estimateTotal: 3,
              };
              n += 1;
            }
          },
          toDocument(item: { n: number }) {
            return {
              externalId: `e${item.n}`,
              type: 't',
              title: `t${item.n}`,
              markdown: 'm',
              metadata: {},
              createdAt: null,
            };
          },
        },
      ],
    };
  },
};

async function setup(mod: unknown = fixtureModule) {
  const { main, child } = createInMemoryHostPair();
  const mainEp = createRpcEndpoint(main);
  const proxySet = createSourceProxySet(mainEp);
  mainEp.onCall((ns, m, a) => proxySet.handleCall(ns, m, a));
  const activated = new Promise<Contributions>((resolve) => {
    const off = mainEp.onNotify((msg) => {
      if (msg.kind === 'activated') {
        off();
        resolve(msg.contributions as Contributions);
      }
    });
  });
  runExtensionHost(child, {
    requireModule: () => mod,
    exit: jest.fn(),
  });
  mainEp.post(BOOT);
  const contributions = await activated;
  const source = proxySet.makeSource(contributions.sources[0]);
  return { source, proxySet, mainEp };
}

function makeSession(signal?: AbortSignal, saved?: unknown[]): Session {
  return {
    account,
    signal: signal ?? new AbortController().signal,
    credentials: async () => ({ password: 'pw' }),
    saveCredentials: async (c: unknown) => {
      saved?.push(c);
    },
    log: jest.fn(),
  } as never;
}

describe('source proxy ↔ real child runtime', () => {
  it('connect routes AuthChannel verbs back to the caller', async () => {
    const { source } = await setup();
    const prompt = jest.fn(async () => ({ user: 'eve' }));
    const status = jest.fn();
    const auth = {
      prompt,
      status,
      oauth: jest.fn(),
      showQr: jest.fn(),
    } as never as AuthChannel;
    await expect(source.connect(auth)).resolves.toEqual({ identifier: 'eve' });
    expect(prompt).toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith('connected');
  });

  it('pull yields identity-mapped DocumentInput batches in demand order and resumes from a cursor', async () => {
    const { source } = await setup();
    const got: Array<Batch<unknown, DocumentInput>> = [];
    for await (const b of source.pull(makeSession(), { n: 1 }))
      got.push(b as never);
    expect(got).toHaveLength(2);
    expect((got[0].items[0] as DocumentInput).externalId).toBe('e1');
    expect(source.toDocument(got[0].items[0] as never)).toBe(got[0].items[0]); // identity
  });

  it('proxied saveCredentials reaches the vault', async () => {
    const saving = {
      async activate() {
        return {
          sources: [
            {
              descriptor: {
                id: 'savesrc',
                name: 'Save',
                documentTypes: ['t'],
                auth: 'none' as const,
              },
              async connect() {
                return { identifier: 'x', credentials: { secret: 'S1' } };
              },
              async *pull(session: Session) {
                await session.saveCredentials({ secret: 'MOVED' });
                yield { phase: 'live', items: [{ n: 0 }], cursor: { n: 1 } };
              },
              toDocument: (i: unknown) => i,
            },
          ],
        };
      },
    };
    const { main, child } = createInMemoryHostPair();
    const mainEp = createRpcEndpoint(main);
    const proxySet = createSourceProxySet(mainEp);
    mainEp.onCall((ns, m, a) => proxySet.handleCall(ns, m, a));
    const activated = new Promise<Contributions>((resolve) => {
      const off = mainEp.onNotify((msg) => {
        if (msg.kind === 'activated') {
          off();
          resolve(msg.contributions as Contributions);
        }
      });
    });
    runExtensionHost(child, {
      requireModule: () => saving,
      exit: jest.fn(),
    });
    mainEp.post(BOOT);
    const source = proxySet.makeSource((await activated).sources[0]);
    // the connect result's credentials cross the wire
    await expect(source.connect({} as never)).resolves.toEqual({
      identifier: 'x',
      credentials: { secret: 'S1' },
    });
    const saved: unknown[] = [];
    for await (const b of source.pull(makeSession(undefined, saved), null)) {
      void b;
    }
    expect(saved).toEqual([{ secret: 'MOVED' }]);
  });

  it('saveCredentials after the pull ended throws, saving nothing', async () => {
    const { proxySet, source } = await setup();
    const saved: unknown[] = [];
    for await (const b of source.pull(makeSession(undefined, saved), null)) {
      void b;
    }
    // the pull is over, so its session id is gone
    await expect(
      proxySet.handleCall('session', 'save', [1, { secret: 'LATE' }]),
    ).rejects.toThrow('no active session');
    expect(saved).toEqual([]);
  });

  it('aborting the session signal ends the pull promptly', async () => {
    const { source } = await setup();
    const ac = new AbortController();
    const got: unknown[] = [];
    for await (const b of source.pull(makeSession(ac.signal), null)) {
      got.push(b);
      ac.abort();
    }
    expect(got.length).toBeLessThanOrEqual(2);
  });

  it('abortAll fails an in-flight pull with the given reason', async () => {
    const { source, proxySet } = await setup();
    const it = source.pull(makeSession(), null)[Symbol.asyncIterator]();
    await it.next(); // one batch through
    const second = it.next();
    proxySet.abortAll('extension process exited');
    await expect(second).rejects.toThrow('extension process exited');
  });

  it('auth verb "valueOf" is rejected cleanly instead of returning the channel unserializably (F5)', async () => {
    const { source, proxySet } = await setup();
    const auth = {
      prompt: jest.fn(),
      status: jest.fn(),
      oauth: jest.fn(),
      showQr: jest.fn(),
    } as never as AuthChannel;
    // source.connect(auth) runs synchronously up to auths.set(id, auth) before
    // its first await — no need to await/resolve the connect roundtrip itself
    // to exercise handleCall's auth dispatch for that id.
    void source.connect(auth).catch(() => {});
    await expect(proxySet.handleCall('auth', 'valueOf', [1])).rejects.toThrow(
      'unknown auth verb valueOf',
    );
  });

  it.each([
    [
      'pull auth failure',
      'pull',
      new SourceAuthError('401 token revoked'),
      { code: 'auth' },
    ],
    [
      'mapping auth failure',
      'mapping',
      new SourceAuthError('401 token revoked'),
      { code: 'auth' },
    ],
    [
      'mapping infrastructure failure',
      'mapping',
      Object.assign(new Error('DB worker crashed'), {
        code: 'DB_WORKER_CRASHED',
      }),
      { code: 'DB_WORKER_CRASHED' },
    ],
    ['mapping abort', 'mapping', abortError(), { name: 'AbortError' }],
  ])(
    'preserves a child %s across the wire',
    async (_label, stage, failure, expected) => {
      const { source } = await setup({
        async activate() {
          const { sources } = await fixtureModule.activate();
          return {
            sources: [
              {
                ...sources[0],
                async *pull() {
                  if (stage === 'pull') throw failure;
                  yield { phase: 'live', items: [{ n: 0 }], cursor: { n: 1 } };
                },
                toDocument() {
                  throw failure;
                },
              },
            ],
          };
        },
      });
      const iterator = source.pull(makeSession(), null)[Symbol.asyncIterator]();
      await expect(iterator.next()).rejects.toMatchObject({
        message: failure.message,
        ...expected,
      });
    },
  );

  it('reports the mapping error when the child iterator throws during cleanup', async () => {
    const cleanup = jest.fn(() => {
      throw new Error('iterator cleanup failed');
    });
    const { source } = await setup({
      async activate() {
        const { sources } = await fixtureModule.activate();
        return {
          sources: [
            {
              ...sources[0],
              pull() {
                return {
                  [Symbol.asyncIterator]() {
                    return {
                      next: async () => ({
                        done: false,
                        value: {
                          phase: 'live',
                          items: [{ n: 0 }],
                          cursor: { n: 1 },
                        },
                      }),
                      return: cleanup,
                    };
                  },
                };
              },
              toDocument() {
                throw new SourceAuthError('expired while mapping');
              },
            },
          ],
        };
      },
    });
    const iterator = source.pull(makeSession(), null)[Symbol.asyncIterator]();
    await expect(iterator.next()).rejects.toMatchObject({
      message: 'expired while mapping',
      code: 'auth',
    });
    expect(cleanup).toHaveBeenCalledTimes(1);
  });
});
