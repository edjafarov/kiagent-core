/**
 * @jest-environment node
 *
 * pull() parses fixture messages via mailparser, which relies on Node's
 * setImmediate — not provided by the default jsdom test environment.
 */
import type {
  Account,
  AccountId,
  AuthChannel,
  Batch,
  DocumentInput,
  Session,
} from '@shared/contracts';
import { sourceErrorCode } from '@shared/source-errors';

import { createImapSource } from '../source';
import type { ConnectFn } from '../source';
import type { ImapClient, ImapCursor, ImapMessageItem } from '../types';

// ── Fixtures ────────────────────────────────────────────────────────────────

function rfc822(
  uid: number,
  subject: string,
  opts: { headers?: string[] } = {},
): string {
  const lines = [
    'From: Alice <alice@example.com>',
    'To: bob@example.com',
    `Subject: ${subject}`,
    `Message-ID: <uid-${uid}@test>`,
    'Date: Wed, 01 Jan 2025 12:00:00 +0000',
    ...(opts.headers ?? []),
    '',
    `Body of message ${uid}`,
  ];
  return lines.join('\r\n');
}

interface FakeMailbox {
  path: string;
  specialUse?: string;
  delimiter?: string;
  parentPath?: string;
  flags?: string[];
  uidValidity: number;
  messages: Map<number, string>;
}

function makeFakeClient(mailboxes: FakeMailbox[]) {
  const state = { closed: false, statusCalls: 0, listCalls: 0, fetchCalls: 0 };
  const find = (path: string): FakeMailbox => {
    const m = mailboxes.find((x) => x.path === path);
    if (!m) throw new Error(`fake client: no such mailbox ${path}`);
    return m;
  };
  const client: ImapClient = {
    async listFolders() {
      return mailboxes.map((m) => ({
        path: m.path,
        specialUse: m.specialUse,
        delimiter: m.delimiter,
        parentPath: m.parentPath,
        flags: m.flags ?? [],
      }));
    },
    async status(path: string) {
      state.statusCalls += 1;
      const m = find(path);
      return {
        uidValidity: m.uidValidity,
        uidNext: Math.max(0, ...m.messages.keys()) + 1,
        exists: m.messages.size,
      };
    },
    async listUids(path: string) {
      state.listCalls += 1;
      return [...find(path).messages.keys()].sort((a, b) => a - b);
    },
    async fetchMany(path: string, uids: number[]) {
      state.fetchCalls += 1;
      const m = find(path);
      return uids
        .filter((u) => m.messages.has(u))
        .map((u) => ({
          uid: u,
          source: Buffer.from(m.messages.get(u)!, 'utf8'),
        }));
    },
    async append() {},
    async close() {
      state.closed = true;
    },
  };
  return { client, mailboxes, state };
}

function makeSession(
  config: Record<string, unknown>,
  opts: { password?: string | null; signal?: AbortSignal } = {},
): Session {
  const account: Account = {
    id: 'acc1' as AccountId,
    source: 'imap',
    identifier: 'alice@example.com',
    config,
    status: 'connecting',
    cursor: null,
    createdAt: new Date().toISOString(),
  };
  return {
    saveCredentials: async () => {},
    account,
    signal: opts.signal ?? new AbortController().signal,
    async credentials() {
      if (opts.password === null) return null;
      return { password: opts.password ?? 'hunter2' };
    },
    log: () => {},
  };
}

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const x of iterable) out.push(x);
  return out;
}

const CONFIG = {
  host: 'imap.example.com',
  port: 993,
  secure: true,
  user: 'alice@example.com',
};

// ── descriptor ──────────────────────────────────────────────────────────────

describe('createImapSource — descriptor', () => {
  it('declares password auth, multiAccount, and a 15m cadence', () => {
    const source = createImapSource();
    expect(source.descriptor).toMatchObject({
      id: 'imap',
      name: 'Email (IMAP)',
      documentTypes: ['email.message', 'attachment'],
      auth: 'password',
      multiAccount: true,
      cadence: { every: '15m' },
    });
  });
});

// ── connect ─────────────────────────────────────────────────────────────────

describe('createImapSource — connect', () => {
  function fakeAuth(answers: Record<string, unknown>): AuthChannel {
    return {
      oauth: async () => ({}),
      showQr: () => {},
      prompt: async (schema) => {
        // The platform's vault only captures the literal 'password' key —
        // assert the prompt schema actually asks for one.
        const props =
          (schema as { properties?: Record<string, unknown> }).properties ?? {};
        expect(props).toHaveProperty('password');
        return answers;
      },
      status: () => {},
      pickFolders: async () => [],
    };
  }

  it('verifies connectivity and returns identifier/config on success', async () => {
    const { client } = makeFakeClient([
      { path: 'INBOX', uidValidity: 1, messages: new Map() },
    ]);
    const connectFn: ConnectFn = jest.fn(async () => client);
    const source = createImapSource({ connect: connectFn });

    const result = await source.connect(
      fakeAuth({
        host: 'imap.example.com',
        port: 993,
        secure: true,
        user: 'alice@example.com',
        password: 'hunter2',
      }),
    );

    expect(result.identifier).toBe('alice@example.com@imap.example.com');
    expect(result.config).toEqual({
      ...CONFIG,
      folderRoots: [{ id: 'INBOX', name: 'INBOX' }],
    });
    expect(connectFn).toHaveBeenCalledWith(CONFIG, 'hunter2');
  });

  it('rejects when required fields are missing', async () => {
    const source = createImapSource({
      connect: jest.fn() as unknown as ConnectFn,
    });
    await expect(
      source.connect(fakeAuth({ host: '', user: 'alice', password: '' })),
    ).rejects.toThrow(/required/i);
  });

  it('surfaces an auth-failed message from the connect attempt', async () => {
    const connectFn: ConnectFn = jest.fn(async () => {
      // imapflow rejects with an Error carrying these extra fields.
      throw Object.assign(new Error('bad creds'), {
        authenticationFailed: true,
        responseText: 'bad creds',
      });
    });
    const source = createImapSource({ connect: connectFn });
    await expect(
      source.connect(fakeAuth({ host: 'h', user: 'u', password: 'p' })),
    ).rejects.toThrow(/Authentication failed/);
  });

  it('rejects when the account has no syncable mailboxes', async () => {
    const { client } = makeFakeClient([
      { path: 'Junk', uidValidity: 1, messages: new Map() },
    ]);
    const source = createImapSource({ connect: jest.fn(async () => client) });
    await expect(
      source.connect(fakeAuth({ host: 'h', user: 'u', password: 'p' })),
    ).rejects.toThrow(/no mail folders/);
  });

  it('defaults port from `secure` when omitted (993 tls / 143 starttls)', async () => {
    const { client } = makeFakeClient([
      { path: 'INBOX', uidValidity: 1, messages: new Map() },
    ]);
    const connectFn: ConnectFn = jest.fn(async () => client);
    const source = createImapSource({ connect: connectFn });
    await source.connect(
      fakeAuth({ host: 'h', user: 'u', password: 'p', secure: false }),
    );
    expect(connectFn).toHaveBeenCalledWith(
      expect.objectContaining({ port: 143, secure: false }),
      'p',
    );
  });
});

// ── toDocument ──────────────────────────────────────────────────────────────

describe('createImapSource — toDocument', () => {
  const source = createImapSource();

  function item(overrides: Partial<ImapMessageItem> = {}): ImapMessageItem {
    return {
      mailbox: 'INBOX',
      uid: 7,
      uidValidity: '999',
      messageId: 'abc@test',
      subject: 'Hello',
      from: 'Alice <alice@example.com>',
      to: ['bob@example.com'],
      cc: [],
      replyTo: null,
      references: [],
      date: '2025-01-01T12:00:00.000Z',
      bodyText: 'Hi there',
      headers: {},
      ...overrides,
    };
  }

  it('maps a normal message to a DocumentInput with the expected externalId/type/url', () => {
    const doc = source.toDocument(item());
    expect(doc).toEqual({
      externalId: 'INBOX:999:7',
      type: 'email.message',
      title: 'Hello',
      markdown: 'Hi there',
      metadata: {
        from: 'Alice <alice@example.com>',
        to: ['bob@example.com'],
        cc: [],
        replyTo: null,
        references: [],
        date: '2025-01-01T12:00:00.000Z',
        mailbox: 'INBOX',
        uid: 7,
        messageId: 'abc@test',
      },
      createdAt: '2025-01-01T12:00:00.000Z',
      url: undefined,
    });
  });

  it('carries cc/replyTo/references through to metadata when present', () => {
    const doc = source.toDocument(
      item({
        cc: ['Carol <carol@example.com>'],
        replyTo: 'Alice List <list@example.com>',
        references: ['root-1@mail.example.com'],
      }),
    ) as DocumentInput;
    expect(doc.metadata).toMatchObject({
      cc: ['Carol <carol@example.com>'],
      replyTo: 'Alice List <list@example.com>',
      references: ['root-1@mail.example.com'],
    });
  });

  it('adds one author evidence record without changing source identity fields', () => {
    const doc = source.toDocument(
      item({
        evidence: {
          version: 1,
          messageKey: 'abc@test',
          author: 'alice@example.com',
          at: '2025-01-01T12:00:00.000Z',
          signature: 'Alice',
          excerpt: 'Hi there',
          fingerprint: 'a'.repeat(64),
        },
      }),
    ) as DocumentInput;
    expect(doc.externalId).toBe('INBOX:999:7');
    expect(doc.metadata.contactEvidence).toMatchObject({ version: 1 });
    expect(
      (doc.metadata.contactEvidence as { messages: unknown[] }).messages,
    ).toHaveLength(1);
  });

  it('falls back to "(no subject)" for blank/missing subjects', () => {
    expect(
      (source.toDocument(item({ subject: null })) as DocumentInput | null)
        ?.title,
    ).toBe('(no subject)');
    expect(
      (source.toDocument(item({ subject: '   ' })) as DocumentInput | null)
        ?.title,
    ).toBe('(no subject)');
  });

  it('returns null (skips) an automated/bulk sender', () => {
    const doc = source.toDocument(
      item({ from: 'no-reply@example.com', headers: {} }),
    );
    expect(doc).toBeNull();
  });

  it('returns null for a message carrying List-Unsubscribe', () => {
    const doc = source.toDocument(
      item({ headers: { 'list-unsubscribe': '<mailto:x>' } }),
    );
    expect(doc).toBeNull();
  });
});

// ── pull ────────────────────────────────────────────────────────────────────

describe('createImapSource — pull', () => {
  it("classifies a genuine LOGIN rejection as 'auth' (→ needsReauth)", async () => {
    const source = createImapSource({
      connect: async () => {
        throw Object.assign(new Error('bad creds'), {
          authenticationFailed: true,
          responseText: 'NO [AUTHENTICATIONFAILED] Invalid credentials',
          serverResponseCode: 'AUTHENTICATIONFAILED',
        });
      },
    });
    const session = makeSession(CONFIG);
    const err = await collect(source.pull(session, null)).then(
      () => {
        throw new Error('expected pull to reject');
      },
      (e) => e,
    );
    expect(sourceErrorCode(err)).toBe('auth');
  });

  it('keeps a temporary [UNAVAILABLE]/[INUSE]/[LIMIT] LOGIN rejection on the transient path (self-heals, NOT needsReauth)', async () => {
    // imapflow tags EVERY rejected LOGIN authenticationFailed=true; a
    // temporary server condition must not park the account in needsReauth,
    // where nothing auto-retries — it stays uncoded so the retry+supervisor
    // machinery restarts it once the throttle lifts.
    for (const code of ['UNAVAILABLE', 'INUSE', 'LIMIT']) {
      const source = createImapSource({
        connect: async () => {
          throw Object.assign(new Error('Temporary authentication failure'), {
            authenticationFailed: true,
            responseText: `NO [${code}] Temporary authentication failure`,
            serverResponseCode: code,
          });
        },
      });
      const session = makeSession(CONFIG);
      // eslint-disable-next-line no-await-in-loop
      const err = await collect(source.pull(session, null)).then(
        () => {
          throw new Error('expected pull to reject');
        },
        (e) => e,
      );
      expect(sourceErrorCode(err)).toBeUndefined();
    }
  });

  it('backfills a fresh account in batches of 50, oldest UID first, advancing the cursor each chunk', async () => {
    const messages = new Map<number, string>();
    for (let uid = 1; uid <= 120; uid += 1)
      messages.set(uid, rfc822(uid, `Subject ${uid}`));
    const { client, state } = makeFakeClient([
      { path: 'INBOX', uidValidity: 555, messages },
    ]);
    const source = createImapSource({
      connect: async () => client,
      sleep: async () => {},
    });
    const controller = new AbortController();
    const session = makeSession(CONFIG, { signal: controller.signal });

    const batches: Batch<ImapCursor, ImapMessageItem>[] = [];
    for await (const batch of source.pull(session, null)) {
      batches.push(batch);
      if (batch.phase === 'backfill' && batches.length === 3) {
        // Stop right after backfill completes, before entering the live loop.
        controller.abort();
      }
    }

    expect(batches).toHaveLength(3);
    expect(batches.map((b) => b.items.length)).toEqual([50, 50, 20]);
    expect(batches.every((b) => b.phase === 'backfill')).toBe(true);
    expect(batches.every((b) => b.estimateTotal === 120)).toBe(true);
    expect(batches[0].items[0].uid).toBe(1); // oldest first
    expect(batches[0].cursor.mailboxes.INBOX).not.toHaveProperty('uidNext');
    expect(batches[1].cursor.mailboxes.INBOX).not.toHaveProperty('exists');
    expect(batches[2].cursor.mailboxes.INBOX).toEqual({
      uidValidity: '555',
      lastUid: 120,
      attachments: 1,
      uidNext: 121,
      exists: 120,
    });
    expect(state.closed).toBe(true);
  });

  it('upgrades a caught-up legacy cursor with one UID search', async () => {
    const messages = new Map<number, string>([
      [1, rfc822(1, 'one')],
      [2, rfc822(2, 'two')],
    ]);
    const { client, state } = makeFakeClient([
      { path: 'INBOX', uidValidity: 1, messages },
    ]);
    let pollCount = 0;
    const controller = new AbortController();
    const source = createImapSource({
      connect: async () => client,
      sleep: async () => {
        pollCount += 1;
        controller.abort(); // stop after exactly one live-loop iteration
      },
    });
    const cursor: ImapCursor = {
      mailboxes: { INBOX: { uidValidity: '1', lastUid: 2, attachments: 1 } },
    };
    const session = makeSession(CONFIG, { signal: controller.signal });

    const batches = await collect(source.pull(session, cursor));
    expect(batches).toHaveLength(1);
    expect(batches[0].items).toEqual([]);
    expect(batches[0].cursor.mailboxes.INBOX).toMatchObject({
      lastUid: 2,
      uidNext: 3,
      exists: 2,
    });
    expect(state.listCalls).toBe(1);
    expect(state.fetchCalls).toBe(0);
    expect(pollCount).toBe(1);
  });

  it('yields exactly one empty heartbeat batch once the catch-up pass is done', async () => {
    // A quiet account yields nothing else — no new mail means no batch, and
    // the live loop never returns — so this heartbeat is the ONLY thing that
    // lets the engine commit for a healthy connection. Without it a stale
    // `error` survives every reconnect and every manual Retry (the Sources
    // error card is keyed on the committed status), and the engine's retry
    // counter never resets, so socket deaths hours apart still accumulate to
    // SOURCE_MAX_RETRIES and park the account.
    const messages = new Map<number, string>([[1, rfc822(1, 'one')]]);
    const { client, state } = makeFakeClient([
      { path: 'INBOX', uidValidity: 1, messages },
    ]);
    const controller = new AbortController();
    const source = createImapSource({
      connect: async () => client,
      sleep: async () => controller.abort(),
    });
    const cursor = {
      mailboxes: {
        INBOX: {
          uidValidity: '1',
          lastUid: 1,
          attachments: 1,
          uidNext: 2,
          exists: 1,
        },
      },
    };
    const session = makeSession(CONFIG, { signal: controller.signal });

    const batches = await collect(source.pull(session, cursor));

    expect(batches).toHaveLength(1);
    expect(batches[0].phase).toBe('live');
    expect(batches[0].items).toEqual([]);
    expect(batches[0].deletions ?? []).toEqual([]);
    // Carries the cursor forward untouched — a heartbeat must never look like
    // sync progress, and estimateTotal stays absent so the progress bar (and
    // the engine's progressDone accumulator) is left alone.
    expect(batches[0].cursor).toEqual(cursor);
    expect(batches[0].estimateTotal).toBeUndefined();
    expect(state.statusCalls).toBe(2);
    expect(state.listCalls).toBe(0);
  });

  it('picks up new mail even when an expunge keeps the message count unchanged', async () => {
    const messages = new Map<number, string>([
      [1, rfc822(1, 'one')],
      [2, rfc822(2, 'two')],
    ]);
    const { client } = makeFakeClient([
      { path: 'INBOX', uidValidity: 1, messages },
    ]);
    const controller = new AbortController();
    let sleepCalls = 0;
    const source = createImapSource({
      connect: async () => client,
      sleep: async () => {
        sleepCalls += 1;
        if (sleepCalls === 1) {
          messages.delete(1);
          messages.set(3, rfc822(3, 'three'));
        } else {
          controller.abort();
        }
      },
    });
    const cursor: ImapCursor = {
      mailboxes: { INBOX: { uidValidity: '1', lastUid: 2, attachments: 1 } },
    };
    const session = makeSession(CONFIG, { signal: controller.signal });

    const batches = await collect(source.pull(session, cursor));
    // [0] is the post-catch-up heartbeat; the new mail follows it.
    expect(batches).toHaveLength(2);
    expect(batches[0].items).toEqual([]);
    expect(batches[1].phase).toBe('live');
    expect(batches[1].items.map((i) => i.uid)).toEqual([3]);
    expect(batches[1].cursor.mailboxes.INBOX).toEqual({
      uidValidity: '1',
      lastUid: 3,
      attachments: 1,
      uidNext: 4,
      exists: 2,
    });
    expect(sleepCalls).toBe(2);
  });

  it('lists UIDs when only EXISTS drops and still permits independent deletion reconciliation', async () => {
    const messages = new Map<number, string>([
      [1, ''],
      [2, ''],
    ]);
    const { client, state } = makeFakeClient([
      { path: 'INBOX', uidValidity: 1, messages },
    ]);
    const controller = new AbortController();
    let sleeps = 0;
    const source = createImapSource({
      connect: async () => client,
      sleep: async () => {
        sleeps += 1;
        if (sleeps === 1) messages.delete(1);
        if (sleeps === 3) controller.abort();
      },
    });
    const cursor = {
      mailboxes: {
        INBOX: {
          uidValidity: '1',
          lastUid: 2,
          attachments: 1,
          uidNext: 3,
          exists: 2,
        },
      },
    };
    const batches = await collect(
      source.pull(makeSession(CONFIG, { signal: controller.signal }), cursor),
    );

    expect(state.listCalls).toBe(1);
    expect(batches).toHaveLength(2);
    expect(batches[1]).toMatchObject({
      items: [],
      cursor: { mailboxes: { INBOX: { lastUid: 2, uidNext: 3, exists: 1 } } },
    });
    expect(batches.flatMap((b) => b.deletions ?? [])).toEqual([]);

    const session = makeSession(CONFIG);
    session.account.cursor = batches[1].cursor;
    expect((await collect(source.reconcile!(session))).flat()).toEqual([
      { externalId: 'INBOX:1:2', type: 'email.message' },
    ]);
    expect(state.listCalls).toBe(2);
  });

  it('resumes an interrupted backfill from the last committed chunk', async () => {
    const messages = new Map<number, string>();
    for (let uid = 1; uid <= 51; uid += 1)
      messages.set(uid, rfc822(uid, `Subject ${uid}`));
    const { client, state } = makeFakeClient([
      { path: 'INBOX', uidValidity: 1, messages },
    ]);
    const firstController = new AbortController();
    const firstSource = createImapSource({ connect: async () => client });
    const firstSession = makeSession(CONFIG, {
      signal: firstController.signal,
    });
    let checkpoint: ImapCursor | null = null;
    for await (const batch of firstSource.pull(firstSession, null)) {
      checkpoint = batch.cursor;
      firstController.abort();
    }
    expect(checkpoint?.mailboxes.INBOX).toEqual({
      uidValidity: '1',
      lastUid: 50,
      attachments: 1,
    });

    const resumedController = new AbortController();
    const resumedSource = createImapSource({
      connect: async () => client,
      sleep: async () => resumedController.abort(),
    });
    const resumedSession = makeSession(CONFIG, {
      signal: resumedController.signal,
    });
    const batches = await collect(
      resumedSource.pull(resumedSession, checkpoint),
    );
    expect(batches.flatMap((b) => b.items.map((item) => item.uid))).toEqual([
      51,
    ]);
    expect(batches[0].cursor.mailboxes.INBOX).toMatchObject({
      lastUid: 51,
      uidNext: 52,
      exists: 51,
    });
    expect(state.listCalls).toBe(2);
  });

  it.each([
    { scenario: 'short response', expected: [51, 52] },
    { scenario: 'duplicate response', replay: true, expected: [51, 52] },
    { scenario: 'expunge during fetch', expunge: true, expected: [52] },
  ])(
    'retries missing FETCH UIDs from the last committed chunk after $scenario',
    async ({ replay, expunge, expected }) => {
      const messages = new Map<number, string>();
      for (let uid = 1; uid <= 52; uid += 1)
        messages.set(uid, rfc822(uid, `Subject ${uid}`));
      const { client, state } = makeFakeClient([
        { path: 'INBOX', uidValidity: 1, messages },
      ]);
      const fetch = client.fetchMany.bind(client);
      const requests = jest
        .spyOn(client, 'fetchMany')
        .mockImplementationOnce(fetch)
        .mockImplementationOnce(async (path, uids) => {
          const [, last] = await fetch(path, uids);
          if (expunge) messages.delete(51);
          return replay ? [last, last] : [last];
        });
      const controller = new AbortController();
      const source = createImapSource({
        connect: async () => client,
        sleep: async () => controller.abort(),
      });
      let checkpoint: ImapCursor | null = null;
      await expect(async () => {
        const session = makeSession(CONFIG, { signal: controller.signal });
        for await (const batch of source.pull(session, null)) {
          checkpoint = batch.cursor;
        }
      }).rejects.toThrow('incomplete FETCH');
      expect(checkpoint).toEqual({
        mailboxes: { INBOX: { uidValidity: '1', lastUid: 50, attachments: 1 } },
      });

      const retryController = new AbortController();
      const retry = makeSession(CONFIG, { signal: retryController.signal });
      const retried: number[] = [];
      for await (const batch of source.pull(retry, checkpoint)) {
        retried.push(...batch.items.map((item) => item.uid));
        expect(batch.cursor.mailboxes.INBOX).toMatchObject({
          lastUid: 52,
          uidNext: 53,
          exists: expunge ? 51 : 52,
        });
        retryController.abort();
      }
      expect(retried).toEqual(expected);
      expect(requests).toHaveBeenLastCalledWith('INBOX', expected);
      expect(state.listCalls).toBe(2);
    },
  );

  it.each([
    ['stale scope', { stale: true as const, attachments: 1 }],
    ['old attachment version', { attachments: 0 }],
  ])(
    'refetches for %s even with matching status values',
    async (_label, recovery) => {
      const { client, state } = makeFakeClient([
        {
          path: 'INBOX',
          uidValidity: 1,
          messages: new Map([[1, rfc822(1, 'one')]]),
        },
      ]);
      const controller = new AbortController();
      const source = createImapSource({
        connect: async () => client,
        sleep: async () => controller.abort(),
      });
      const cursor = {
        mailboxes: {
          INBOX: {
            uidValidity: '1',
            lastUid: 1,
            uidNext: 2,
            exists: 1,
            ...recovery,
          },
        },
      };
      const batches = await collect(
        source.pull(makeSession(CONFIG, { signal: controller.signal }), cursor),
      );

      expect(batches.flatMap((b) => b.items.map((item) => item.uid))).toEqual([
        1,
      ]);
      expect(batches[batches.length - 1].cursor.mailboxes.INBOX).toEqual({
        uidValidity: '1',
        lastUid: 1,
        attachments: 1,
        uidNext: 2,
        exists: 1,
      });
      expect(state.listCalls).toBe(1);
    },
  );

  it('keeps listing UIDs when the status response lacks a usable UIDNEXT', async () => {
    const { client, state } = makeFakeClient([
      {
        path: 'INBOX',
        uidValidity: 1,
        messages: new Map([[1, rfc822(1, 'one')]]),
      },
    ]);
    const status = client.status.bind(client);
    jest.spyOn(client, 'status').mockImplementation(async (path) => ({
      ...(await status(path)),
      uidNext: Number.NaN,
    }));
    const controller = new AbortController();
    const source = createImapSource({
      connect: async () => client,
      sleep: async () => controller.abort(),
    });
    const batches = await collect(
      source.pull(makeSession(CONFIG, { signal: controller.signal }), null),
    );

    expect(batches.flatMap((b) => b.items.map((item) => item.uid))).toEqual([
      1,
    ]);
    expect(batches[0].cursor.mailboxes.INBOX).not.toHaveProperty('uidNext');
    expect(state.listCalls).toBe(2);
  });

  it('only caches status after the UID search agrees with it', async () => {
    const { client } = makeFakeClient([
      { path: 'INBOX', uidValidity: 1, messages: new Map([[1, '']]) },
    ]);
    const search = jest.spyOn(client, 'listUids').mockResolvedValueOnce([]);
    const controller = new AbortController();
    let sleeps = 0;
    const source = createImapSource({
      connect: async () => client,
      sleep: async () => {
        sleeps += 1;
        if (sleeps === 2) controller.abort();
      },
    });
    const cursor: ImapCursor = {
      mailboxes: { INBOX: { uidValidity: '1', lastUid: 1, attachments: 1 } },
    };
    const batches = await collect(
      source.pull(makeSession(CONFIG, { signal: controller.signal }), cursor),
    );

    expect(batches).toHaveLength(2);
    expect(batches[0].cursor.mailboxes.INBOX).not.toHaveProperty('uidNext');
    expect(batches[1].cursor.mailboxes.INBOX).toMatchObject({
      uidNext: 2,
      exists: 1,
    });
    expect(search).toHaveBeenCalledTimes(2);
  });

  it('treats a UIDVALIDITY change as a from-scratch resync, forcing phase=backfill', async () => {
    const messages = new Map<number, string>([
      [1, rfc822(1, 'one')],
      [2, rfc822(2, 'two')],
    ]);
    const { client } = makeFakeClient([
      { path: 'INBOX', uidValidity: 999, messages },
    ]); // server-side UIDVALIDITY rolled over
    const controller = new AbortController();
    const source = createImapSource({
      connect: async () => client,
      sleep: async () => controller.abort(),
    });
    // Stale cursor from before the rollover.
    const cursor = {
      mailboxes: {
        INBOX: {
          uidValidity: '1',
          lastUid: 50,
          attachments: 1,
          uidNext: 3,
          exists: 2,
        },
      },
    };
    const session = makeSession(CONFIG, { signal: controller.signal });

    const batches = await collect(source.pull(session, cursor));
    expect(batches).toHaveLength(3); // archive, resync, then the heartbeat

    // First: the old-UIDVALIDITY generation is archived by the pull itself
    // (issue #26: reconcile must keep no legitimate mass-archive case) —
    // deletion refs for every old key, cursor deliberately NOT advanced so a
    // crash here re-triggers the reset on the next pass.
    expect(batches[0].items).toEqual([]);
    expect(batches[0].deletions).toHaveLength(50); // 1..prev.lastUid
    expect(batches[0].deletions?.[0]).toEqual({
      externalId: 'INBOX:1:1',
      type: 'email.message',
    });
    expect(batches[0].deletions?.[49]).toEqual({
      externalId: 'INBOX:1:50',
      type: 'email.message',
    });
    expect(batches[0].cursor.mailboxes.INBOX).toEqual({
      uidValidity: '1',
      lastUid: 50, // stale entry preserved until the resync lands
      attachments: 1,
      uidNext: 3,
      exists: 2,
    });

    // Then: the from-scratch resync under the new UIDVALIDITY.
    expect(batches[1].phase).toBe('backfill');
    expect(batches[1].items.map((i) => i.uid)).toEqual([1, 2]); // refetched from 0, not from stale lastUid=50
    expect(batches[1].cursor.mailboxes.INBOX).toEqual({
      uidValidity: '999',
      lastUid: 2,
      attachments: 1,
      uidNext: 3,
      exists: 2,
    });

    // Finally the heartbeat, on the post-rollover cursor — the resync it
    // follows is a completed catch-up like any other.
    expect(batches[2].phase).toBe('live');
    expect(batches[2].items).toEqual([]);
    expect(batches[2].cursor.mailboxes.INBOX).toEqual({
      uidValidity: '999',
      lastUid: 2,
      attachments: 1,
      uidNext: 3,
      exists: 2,
    });
  });

  it('throws when the account has no stored password credential', async () => {
    const { client } = makeFakeClient([
      { path: 'INBOX', uidValidity: 1, messages: new Map() },
    ]);
    const source = createImapSource({ connect: async () => client });
    const session = makeSession(CONFIG, { password: null });
    await expect(collect(source.pull(session, null))).rejects.toThrow(
      /password/i,
    );
  });

  it('closes the client and yields nothing when the signal is already aborted', async () => {
    const { client, state } = makeFakeClient([
      {
        path: 'INBOX',
        uidValidity: 1,
        messages: new Map([[1, rfc822(1, 'x')]]),
      },
    ]);
    const controller = new AbortController();
    controller.abort();
    const source = createImapSource({ connect: async () => client });
    const cursor: ImapCursor = {
      mailboxes: { INBOX: { uidValidity: '1', lastUid: 1, attachments: 1 } },
    };
    const session = makeSession(CONFIG, { signal: controller.signal });

    const batches = await collect(source.pull(session, cursor));
    expect(batches).toEqual([]);
    expect(state.closed).toBe(true);
  });
});

// ── reconcile ───────────────────────────────────────────────────────────────

describe('createImapSource — reconcile', () => {
  it('yields ExternalRefs for every UID currently present in each synced mailbox', async () => {
    const { client } = makeFakeClient([
      {
        path: 'INBOX',
        uidValidity: 10,
        messages: new Map([
          [1, ''],
          [2, ''],
        ]),
      },
      {
        path: 'Sent',
        uidValidity: 20,
        specialUse: '\\Sent',
        messages: new Map([[5, '']]),
      },
    ]);
    const source = createImapSource({ connect: async () => client });
    const session = makeSession(CONFIG);

    const pages = await collect(source.reconcile!(session));
    const refs = pages.flat();
    expect(refs).toEqual(
      expect.arrayContaining([
        { externalId: 'INBOX:10:1', type: 'email.message' },
        { externalId: 'INBOX:10:2', type: 'email.message' },
        { externalId: 'Sent:20:5', type: 'email.message' },
      ]),
    );
    expect(refs).toHaveLength(3);
  });

  it('pages large mailboxes into chunks of 500', async () => {
    const messages = new Map<number, string>();
    for (let uid = 1; uid <= 501; uid += 1) messages.set(uid, '');
    const { client } = makeFakeClient([
      { path: 'INBOX', uidValidity: 1, messages },
    ]);
    const source = createImapSource({ connect: async () => client });
    const session = makeSession(CONFIG);

    const pages = await collect(source.reconcile!(session));
    expect(pages).toHaveLength(2);
    expect(pages[0]).toHaveLength(500);
    expect(pages[1]).toHaveLength(1);
  });

  it('stops without yielding once the signal is aborted', async () => {
    const { client } = makeFakeClient([
      { path: 'INBOX', uidValidity: 1, messages: new Map([[1, '']]) },
    ]);
    const controller = new AbortController();
    controller.abort();
    const source = createImapSource({ connect: async () => client });
    const session = makeSession(CONFIG, { signal: controller.signal });

    const pages = await collect(source.reconcile!(session));
    expect(pages).toEqual([]);
  });
});
