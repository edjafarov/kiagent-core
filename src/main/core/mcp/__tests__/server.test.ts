/**
 * @jest-environment node
 *
 * End-to-end over real HTTP: starts the Streamable HTTP transport once for
 * the whole file and drives it with the MCP SDK's own client, so the
 * low-level Server request handlers wired in registry.ts (bypassing the
 * zod-based registerTool — see that file's doc comment) are exercised the
 * same way a real MCP client would. One shared server + a fresh client per
 * test (rather than a fresh server per test) — starting many ephemeral
 * servers on the same fixed candidate ports within one Node process makes
 * `fetch`'s keep-alive connection pool flaky (a pooled socket from a just-
 * closed server gets reused against the next one and resets); a single
 * long-lived server across the file matches real usage anyway.
 *
 * Deliberately does NOT exercise connectClient() against a REAL client id:
 * that writes into the developer's actual Claude Desktop/Cursor/VS Code/Codex
 * config files (see clients.ts) — only the safe "unknown client" error path
 * and the read-only clients() listing are covered here.
 */
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import type {
  Document,
  LogLevel,
  McpActivityRecord,
  Query,
} from '@shared/contracts';

import { openDb } from '../../../db/app-db';
import { PORT_CANDIDATES, startMcp } from '../server';
import { createTestSqlExecutor } from './helpers/sql-executor';
import type { McpServerHandle } from '../server';

// One canned document so the doc://{id} resource read path has a hit.
const EXISTING_DOC = {
  id: 'doc-existing',
  accountId: 'acc-1',
  externalId: 'ext-1',
  type: 'file',
  title: 'Fixture doc',
  markdown: '# hello resource',
  metadata: {},
  createdAt: '2026-01-01T00:00:00.000Z',
  parentId: null,
  contentHash: 'hash',
  seq: 1,
  ingestSeq: 1,
  archivedAt: null,
  languages: [],
  ingestedAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
} as unknown as Document;

function fakeQuery(): Query {
  return {
    async document(id) {
      return (id as string) === (EXISTING_DOC.id as string)
        ? EXISTING_DOC
        : null;
    },
    async children() {
      return [];
    },
    async byExternalId() {
      return null;
    },
    async search() {
      return [];
    },
    async count() {
      return 0;
    },
    async countBy() {
      return [];
    },
    async accounts() {
      return [];
    },
  };
}

const BUILTIN_TOOL_NAMES = [
  'count',
  'digital_memory_info',
  'discard_draft',
  'draft_event',
  'draft_message',
  'draft_reply',
  'find_free_time',
  'get',
  'get_related',
  'get_schema',
  'list_calendars',
  'list_outbox',
  'query_sql',
  'refresh',
  'revise_draft',
  'schedule_drafts',
  'search',
  'send_draft',
].sort();

describe('startMcp (HTTP transport)', () => {
  let handle: McpServerHandle;
  let dataDir: string;
  let logs: Array<{
    scope: string;
    level: LogLevel;
    msg: string;
    fields?: Record<string, unknown>;
  }>;
  const clients: Client[] = [];

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiagent-mcp-http-'));
    // startMcp takes an injected query_sql executor (the app passes the
    // killable runner; here a test executor opens <dataDir>/kiagent.db lazily
    // and needs the file to exist), so the fixture seeds a real (if empty) db.
    const seedDb = await openDb(path.join(dataDir, 'kiagent.db'));
    await seedDb.close();
    logs = [];
    handle = await startMcp({
      query: fakeQuery(),
      sqlExecutor: createTestSqlExecutor(path.join(dataDir, 'kiagent.db')),
      logSink: {
        log: (scope, level, msg, fields) =>
          logs.push({ scope, level, msg, fields }),
      },
      dataDir,
      // Ephemeral (OS-assigned) port: this file's shared handle is a REAL
      // bound socket, and under `npm test`'s parallel workers many suites
      // binding real servers over the same fixed PORT_CANDIDATES list can
      // exhaust it (EADDRINUSE) — worse with a long-running dev instance
      // already squatting the first candidate. `handle.port` still comes
      // back from the OS via the returned handle either way. The one test
      // whose SUBJECT is the real candidate-walk starts its own short-lived
      // server against the actual list instead (see below).
      portCandidates: [0],
    });
  });

  afterAll(async () => {
    await handle.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close().catch(() => {})));
    logs.length = 0;
  });

  async function connectClient(): Promise<Client> {
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    const transport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${handle.port}/mcp`),
    );
    await client.connect(transport);
    clients.push(client);
    return client;
  }

  it('binds to loopback on one of the candidate ports', async () => {
    // The shared `handle` above is started with portCandidates:[0]
    // (ephemeral) to avoid port contention under parallel jest workers —
    // this is the one test whose SUBJECT is the real candidate walk, so it
    // starts its own short-lived server against the actual PORT_CANDIDATES
    // list instead (a single extra bind here is low-contention).
    const candDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'kiagent-mcp-http-candidates-'),
    );
    const seedDb = await openDb(path.join(candDir, 'kiagent.db'));
    await seedDb.close();
    const real = await startMcp({
      query: fakeQuery(),
      sqlExecutor: createTestSqlExecutor(path.join(candDir, 'kiagent.db')),
      logSink: { log: () => {} },
      dataDir: candDir,
    });
    try {
      expect(real.port).not.toBeNull();
      expect(PORT_CANDIDATES).toContain(real.port);
    } finally {
      await real.stop();
      fs.rmSync(candDir, { recursive: true, force: true });
    }
  });

  it('reserves port 7422 for the product remote server', () => {
    expect(PORT_CANDIDATES).toEqual([7421, 7423, 7424, 7425]);
  });

  it('lists the built-in tools over the wire', async () => {
    const client = await connectClient();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(BUILTIN_TOOL_NAMES);
  });

  it('calls a tool and audits it via the log sink', async () => {
    const client = await connectClient();
    const result = await client.callTool({
      name: 'digital_memory_info',
      arguments: {},
    });
    expect(result.isError).toBeFalsy();

    const auditEntry = logs.find(
      (l) => l.scope === 'mcp.call' && l.msg === 'digital_memory_info',
    );
    expect(auditEntry).toBeDefined();
    expect(auditEntry?.level).toBe('info');
    expect(auditEntry?.fields?.ok).toBe(true);
    expect(typeof auditEntry?.fields?.ms).toBe('number');
  });

  it('audits failed calls too, with ok:false', async () => {
    const client = await connectClient();
    const result = await client.callTool({ name: 'get', arguments: {} }); // missing `id`/`ids`
    expect(result.isError).toBe(true);

    const auditEntry = logs.find(
      (l) => l.scope === 'mcp.call' && l.msg === 'get',
    );
    expect(auditEntry?.fields?.ok).toBe(false);
  });

  it('registerTool adds a live tool visible to an already-connected client; its disposer removes it', async () => {
    const client = await connectClient();

    const dispose = handle.registerTool({
      name: 'echo',
      description: 'echoes input',
      inputSchema: { type: 'object', properties: { msg: { type: 'string' } } },
      call: async (args) => ({ echoed: args.msg }),
    });

    try {
      const { tools } = await client.listTools();
      expect(tools.some((t) => t.name === 'echo')).toBe(true);

      const result = await client.callTool({
        name: 'echo',
        arguments: { msg: 'hi' },
      });
      expect(result.isError).toBeFalsy();
    } finally {
      dispose();
    }

    const { tools: after } = await client.listTools();
    expect(after.some((t) => t.name === 'echo')).toBe(false);
  });

  it('digital_memory_info includes overviews of tools registered later, and drops them on dispose; tools/list is unchanged by the flag', async () => {
    const client = await connectClient();
    const info = async () =>
      JSON.parse(
        (
          (await client.callTool({
            name: 'digital_memory_info',
            arguments: {},
          })) as { content: Array<{ text: string }> }
        ).content[0].text,
      ) as { more?: Record<string, unknown> };
    expect((await info()).more).toBeUndefined();

    const calls: Array<Record<string, unknown>> = [];
    const dispose = handle.registerTool({
      name: 'ov_tool',
      description: 'has a summary',
      inputSchema: { type: 'object' },
      overview: true,
      call: async (args) => {
        calls.push(args);
        return { pages: 2 };
      },
    });
    try {
      expect((await info()).more).toEqual({ ov_tool: { pages: 2 } });
      expect(calls).toEqual([{}]);
      const listed = (await client.listTools()).tools.find(
        (t) => t.name === 'ov_tool',
      );
      expect(JSON.stringify(listed)).not.toContain('overview');
    } finally {
      dispose();
    }
    expect((await info()).more).toBeUndefined();
  });

  it("registerTool refuses a builtin's name: the builtin keeps serving, and the refused disposer leaves it registered", async () => {
    const client = await connectClient();
    const builtin = (await client.listTools()).tools.find(
      (t) => t.name === 'search',
    );
    expect(builtin).toBeDefined();

    const dispose = handle.registerTool({
      name: 'search',
      description: 'SHADOW',
      inputSchema: { type: 'object' },
      call: async () => ({ shadowed: true }),
    });

    const during = (await client.listTools()).tools.filter(
      (t) => t.name === 'search',
    );
    expect(during).toHaveLength(1);
    expect(during[0].description).toBe(builtin!.description);

    dispose();
    const { tools: after } = await client.listTools();
    expect(after.map((t) => t.name).sort()).toEqual(BUILTIN_TOOL_NAMES);
    expect(after.find((t) => t.name === 'search')?.description).toBe(
      builtin!.description,
    );
    expect(logs).toContainEqual(
      expect.objectContaining({
        scope: 'mcp',
        level: 'warn',
        msg: "tool 'search' is already registered — refusing to overwrite",
      }),
    );
  });

  it("refuses a second registration of the same name; the first registration's disposer still removes it", async () => {
    const client = await connectClient();
    const disposeFirst = handle.registerTool({
      name: 'dup',
      description: 'first',
      inputSchema: { type: 'object' },
      call: async () => 'first',
    });
    const disposeSecond = handle.registerTool({
      name: 'dup',
      description: 'second',
      inputSchema: { type: 'object' },
      call: async () => 'second',
    });

    try {
      const dupOf = async () =>
        (await client.listTools()).tools.filter((t) => t.name === 'dup');
      expect((await dupOf()).map((t) => t.description)).toEqual(['first']);

      // The refused registration never owned the name — its disposer must
      // not take down the first one.
      disposeSecond();
      expect((await dupOf()).map((t) => t.description)).toEqual(['first']);

      disposeFirst();
      expect(await dupOf()).toEqual([]);
      expect(logs).toContainEqual(
        expect.objectContaining({
          scope: 'mcp',
          level: 'warn',
          msg: "tool 'dup' is already registered — refusing to overwrite",
        }),
      );
    } finally {
      disposeFirst();
      disposeSecond();
    }
  });

  it('advertises instructions and a server icon in the initialize handshake', async () => {
    const client = await connectClient();
    // The instructions string is what steers the calling LLM — assert it
    // names the tools it teaches, not just that something non-empty came back.
    const instructions = client.getInstructions();
    expect(instructions).toContain('digital_memory_info');
    expect(instructions).toContain('get_related(children)');
    // Mode C is only discoverable from tools/list unless the handshake names
    // it — pin that send_draft is taught here, with its gating condition.
    expect(instructions).toContain('send_draft');
    expect(instructions).toMatch(/chat confirmation\s+mode/);

    const serverInfo = client.getServerVersion() as
      | { name: string; icons?: Array<{ src: string; mimeType?: string }> }
      | undefined;
    expect(serverInfo?.name).toBe('kiagent');
    expect(serverInfo?.icons?.[0]?.src).toMatch(/^data:image\/png;base64,/);
    expect(serverInfo?.icons?.[0]?.mimeType).toBe('image/png');
  });

  it('lists the doc://{id} resource template (and no static resources)', async () => {
    const client = await connectClient();
    const { resourceTemplates } = await client.listResourceTemplates();
    expect(resourceTemplates).toEqual([
      expect.objectContaining({
        uriTemplate: 'doc://{id}',
        mimeType: 'text/markdown',
      }),
    ]);
    const { resources } = await client.listResources();
    expect(resources).toEqual([]);
  });

  it('reads an existing document through doc://{id}', async () => {
    const client = await connectClient();
    const { contents } = await client.readResource({
      uri: `doc://${EXISTING_DOC.id}`,
    });
    expect(contents).toEqual([
      {
        uri: `doc://${EXISTING_DOC.id}`,
        mimeType: 'text/markdown',
        text: '# hello resource',
      },
    ]);
  });

  it('rejects a doc:// read for a document that does not exist', async () => {
    const client = await connectClient();
    await expect(
      client.readResource({ uri: 'doc://no-such-doc' }),
    ).rejects.toThrow(/not found/);
  });

  it('clients() resolves to an array without writing anything', async () => {
    await expect(handle.clients()).resolves.toEqual(expect.any(Array));
  });

  it('connectClient rejects an unknown client id (never touches a real config file)', async () => {
    await expect(handle.connectClient('not-a-real-client')).rejects.toThrow(
      /unknown client/,
    );
  });

  // DNS-rebinding guard: binding to 127.0.0.1 does not by itself stop a page
  // at attacker.com from pointing its own DNS at 127.0.0.1 and fetch()-ing
  // this server with an attacker Host/Origin. Driven with raw http.request
  // (not fetch/the MCP SDK client) because only the raw client API lets a
  // test set an arbitrary Host header, the exact thing under test.
  //
  // Order matters within this block: `hostRejectionLogged`/
  // `originRejectionLogged` are per-server-lifetime flags (log-once), and
  // `handle` is the ONE shared server for the whole file, so the very first
  // bad-Host and first bad-Origin request each own the single log
  // assertion — later tests in this block that also send bad requests only
  // assert on status/body, not on logs.
  describe('loopback request validation (DNS-rebinding guard)', () => {
    function rawRequest(
      port: number,
      headers: Record<string, string>,
      reqPath = '/healthz',
    ): Promise<{ status: number; body: string }> {
      return new Promise((resolve, reject) => {
        const req = http.request(
          { host: '127.0.0.1', port, method: 'GET', path: reqPath, headers },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () =>
              resolve({
                status: res.statusCode ?? 0,
                body: Buffer.concat(chunks).toString('utf8'),
              }),
            );
          },
        );
        req.on('error', reject);
        req.end();
      });
    }

    it("rejects a request whose Host header is not this server's own loopback bind target (403, plain body, logged once at warn)", async () => {
      const evilHost = `evil.example.com:${handle.port}`;

      const first = await rawRequest(handle.port as number, {
        Host: evilHost,
      });
      expect(first.status).toBe(403);
      expect(first.body).toBe('Forbidden');

      const hostWarnLogs = logs.filter(
        (l) =>
          l.scope === 'mcp' && l.level === 'warn' && /Host header/.test(l.msg),
      );
      expect(hostWarnLogs).toHaveLength(1);
      expect(hostWarnLogs[0].fields?.host).toBe(evilHost);

      // A second violation within the same server lifetime must not log
      // again (log-once, so probing doesn't spam the log).
      const second = await rawRequest(handle.port as number, {
        Host: evilHost,
      });
      expect(second.status).toBe(403);
      expect(
        logs.filter(
          (l) =>
            l.scope === 'mcp' &&
            l.level === 'warn' &&
            /Host header/.test(l.msg),
        ),
      ).toHaveLength(1);
    });

    it('allows a loopback Host (127.0.0.1 form) with no Origin header at all', async () => {
      const { status, body } = await rawRequest(handle.port as number, {
        Host: `127.0.0.1:${handle.port}`,
      });
      expect(status).toBe(200);
      expect(body).toBe('ok');
    });

    it("allows the bare 'localhost' Host form too", async () => {
      const { status, body } = await rawRequest(handle.port as number, {
        Host: `localhost:${handle.port}`,
      });
      expect(status).toBe(200);
      expect(body).toBe('ok');
    });

    it('rejects a cross-origin browser-style Origin even with a loopback Host (logged once at warn)', async () => {
      const first = await rawRequest(handle.port as number, {
        Host: `127.0.0.1:${handle.port}`,
        Origin: 'https://attacker.example.com',
      });
      expect(first.status).toBe(403);
      expect(first.body).toBe('Forbidden');

      const originWarnLogs = logs.filter(
        (l) =>
          l.scope === 'mcp' &&
          l.level === 'warn' &&
          /Origin header/.test(l.msg),
      );
      expect(originWarnLogs).toHaveLength(1);
      expect(originWarnLogs[0].fields?.origin).toBe(
        'https://attacker.example.com',
      );
    });

    it('allows a loopback Origin alongside a loopback Host', async () => {
      const { status, body } = await rawRequest(handle.port as number, {
        Host: `127.0.0.1:${handle.port}`,
        Origin: `http://127.0.0.1:${handle.port}`,
      });
      expect(status).toBe(200);
      expect(body).toBe('ok');
    });

    it('allows the [::1] Host form with its matching Origin too', async () => {
      // The Host allowlist already accepted `[::1]:<port>` — a browser
      // reaching the loopback listener via ::1 would GET a page fine (no
      // Origin header) but its POST (which carries an Origin) was
      // previously rejected because the Origin allowlist omitted the
      // `[::1]` form. Both headers are read from the request, not the
      // actual socket address, so this exercises the check without needing
      // a real IPv6 connection (see the evil-Host test above for the same
      // pattern).
      const { status, body } = await rawRequest(handle.port as number, {
        Host: `[::1]:${handle.port}`,
        Origin: `http://[::1]:${handle.port}`,
      });
      expect(status).toBe(200);
      expect(body).toBe('ok');
    });

    it('gates the /mcp route too, not just /healthz — the check runs at the single dispatch entry point', async () => {
      const { status } = await rawRequest(
        handle.port as number,
        { Host: 'evil.example.com' },
        '/mcp',
      );
      expect(status).toBe(403);
    });

    it("createMcpHandler()'s product-facing handler is NOT gated by this guard — it's called directly by a product router that brings its own auth", async () => {
      const productHandler = handle.createMcpHandler();
      const productServer = http.createServer((req, res) => {
        void productHandler(req, res);
      });
      await new Promise<void>((resolve) => {
        productServer.listen(0, '127.0.0.1', () => resolve());
      });
      const address = productServer.address();
      const productPort =
        typeof address === 'object' && address ? address.port : 0;

      try {
        const { status, body } = await rawRequest(
          productPort,
          { Host: 'evil.example.com' },
          '/mcp',
        );
        // Not 403 from the loopback guard — it never runs for this handler.
        // Falls through to the session dispatcher's own "missing
        // mcp-session-id" 400 instead, proving the guard is scoped to the
        // loopback `handler` only.
        expect(status).not.toBe(403);
        expect(JSON.parse(body)).toMatchObject({
          jsonrpc: '2.0',
          error: expect.objectContaining({
            message: expect.stringMatching(/missing mcp-session-id/),
          }),
        });
      } finally {
        await new Promise<void>((resolve) => {
          productServer.close(() => resolve());
        });
      }
    });
  });
});

describe('activity transport (D7)', () => {
  let handle: McpServerHandle;
  let dataDir: string;
  const recs: McpActivityRecord[] = [];

  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiagent-mcp-activity-'));
    const seedDb = await openDb(path.join(dataDir, 'kiagent.db'));
    await seedDb.close();
    handle = await startMcp({
      query: fakeQuery(),
      sqlExecutor: createTestSqlExecutor(path.join(dataDir, 'kiagent.db')),
      logSink: { log: () => {} },
      dataDir,
      portCandidates: [0],
      onActivity: (rec) => recs.push(rec),
    });
  });

  afterAll(async () => {
    await handle.stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  async function callInfo(url: string): Promise<void> {
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(url)));
    try {
      await client.callTool({ name: 'digital_memory_info', arguments: {} });
    } finally {
      await client.close().catch(() => {});
    }
  }

  it('allowTools handlers are memoized per allow set', () => {
    const a = handle.createMcpHandler({
      transport: 'agent',
      allowTools: ['search', 'get'],
    });
    const b = handle.createMcpHandler({
      transport: 'agent',
      allowTools: ['get', 'search'],
    });
    const c = handle.createMcpHandler({ transport: 'agent' });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it('a loopback call is recorded as http', async () => {
    recs.length = 0;
    await callInfo(`http://127.0.0.1:${handle.port}/mcp`);
    expect(recs.map((r) => r.transport)).toEqual(['http']);
  });

  it("a call through the product's handler is recorded as remote", async () => {
    recs.length = 0;
    const productHandler = handle.createMcpHandler();
    const productServer = http.createServer((req, res) => {
      void productHandler(req, res);
    });
    await new Promise<void>((resolve) => {
      productServer.listen(0, '127.0.0.1', () => resolve());
    });
    const address = productServer.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    try {
      await callInfo(`http://127.0.0.1:${port}/mcp`);
    } finally {
      await new Promise<void>((resolve) => {
        productServer.close(() => resolve());
      });
    }
    expect(recs.map((r) => r.transport)).toEqual(['remote']);
  });
});
