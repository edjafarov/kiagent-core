/**
 * @jest-environment node
 */
import { createHash } from 'crypto';
import { EventEmitter } from 'events';
import fs from 'fs';
import http from 'http';
import type { AddressInfo } from 'net';
import os from 'os';
import path from 'path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import type {
  AccountId,
  ConfirmMode,
  DocumentInput,
  McpActivityRecord,
  OutboxRow,
  Prefs,
  Sender,
} from '@shared/contracts';

import { openDb } from '../../../db/app-db';
import { createOutboundProxy } from '../../../mcp/outbound-proxy';
import { openStore, type CoreStore } from '../../store/store';
import { guardDraftTools } from '../../../outbound/follower-tools';
import {
  createOutboundService,
  type ConfirmOutcome,
  type OutboundService,
  type PeekResult,
} from '../../../outbound/service';
import { createOutboundRoutes } from '../../../outbound/routes';
import { startMcp, type McpServerHandle } from '../server';
import { createTestSqlExecutor } from './helpers/sql-executor';

const deps = {
  encrypt: (s: string) => Buffer.from(s, 'utf8'),
  decrypt: (b: Buffer) => b.toString('utf8'),
  detectLanguages: () => ['eng'],
};
const logSink = { log: () => {} };
// Chat confirmation is a GLOBAL Settings opt-in (decision 2026-07-27) — this
// prefs fake is the only way in. Mutable, and reset to 'review' by the
// file-scope beforeEach below so a chat test can never leak into the
// page-confirm suites (handleRemote's tests unwrap `confirm_url!`, which a
// leaked 'chat' would make undefined).
let defaultMode: ConfirmMode = 'review';
let readOnly = false;
const activity: McpActivityRecord[] = [];
const fakePrefs = {
  get: () => ({ outbound: { defaultMode } }),
  patch: async () => {},
  onChange: () => () => {},
} as unknown as Prefs;

beforeEach(() => {
  defaultMode = 'review';
  readOnly = false;
  activity.length = 0;
});

let dir: string;
let store: CoreStore;
let accountId: AccountId;
let docId: string;
let service: OutboundService;
let mcp: McpServerHandle;
let sendMock: jest.Mock;
let base: string;

const IMAP_CFG = {
  host: 'imap.example.com',
  port: 993,
  secure: true,
  user: 'me@example.com',
};

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiagent-outroutes-'));
  // startMcp's injected query_sql executor (a test executor here) reads
  // <dataDir>/kiagent.db, which must already exist — name the real store's db
  // file to match so query_sql and the outbound store/service share the SAME
  // on-disk db rather than needing a second throwaway seed file.
  store = openStore(await openDb(path.join(dir, 'kiagent.db')), deps);
  const account = await store.createAccount({
    source: 'imap',
    identifier: 'me@example.com@imap.example.com',
    config: IMAP_CFG,
  });
  accountId = account.id;
  const doc: DocumentInput = {
    externalId: 'INBOX:1:1',
    type: 'email.message',
    title: 'Hello',
    markdown: 'hi',
    metadata: {
      from: 'Alice <alice@example.com>',
      to: ['me@example.com'],
      mailbox: 'INBOX',
      uid: 1,
      messageId: 'm1@x',
    },
    createdAt: '2026-07-01T00:00:00Z',
  };
  await store.commit({ account: accountId, documents: [doc], cursor: null });
  docId = (await store.read.search({ limit: 1 }))[0].id as string;

  sendMock = jest.fn(async () => ({ externalMessageId: '<sent@x>' }));
  service = createOutboundService({
    store,
    prefs: fakePrefs,
    senders: new Map([['imap', { send: sendMock } as Sender]]),
    logSink,
  });
  mcp = await startMcp({
    query: store.read,
    sqlExecutor: createTestSqlExecutor(path.join(dir, 'kiagent.db')),
    logSink,
    dataDir: dir,
    outbound: guardDraftTools(service, {
      readOnly: () => readOnly,
      masterName: () => 'Work Mac',
    }),
    onActivity: (record) => activity.push(record),
    // Ephemeral (OS-assigned) port — this suite's subject is /outbox/*
    // routing, not the candidate walk, so avoid racing every other parallel
    // jest worker's startMcp() over the same fixed PORT_CANDIDATES list.
    portCandidates: [0],
  });
  base = `http://127.0.0.1:${mcp.port}`;
});

afterAll(async () => {
  await mcp.stop();
  await store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

// Non-null: every caller below drafts under the default 'review'/'link'
// modes, which always carry a confirm_url (only chat mode omits it).
const draftUrl = async () => {
  const r = await service.draftReply({ documentId: docId, body: 'Yo' });
  return r.confirm_url!;
};

describe('discard_draft over MCP', () => {
  let client: Client;

  beforeAll(async () => {
    client = new Client({ name: 'discard-client', version: '0.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}/mcp`)),
    );
  });

  afterAll(async () => client.close());

  const discard = (draftId: string) =>
    client.callTool({
      name: 'discard_draft',
      arguments: { draft_id: draftId },
    });

  const result = (response: Awaited<ReturnType<typeof discard>>) => {
    expect(response.isError).toBeFalsy();
    return JSON.parse((response.content as Array<{ text: string }>)[0].text);
  };

  it('discards a pending draft, frees its slot and keeps its history', async () => {
    const body = 'Private draft text';
    const { draft_id: id } = await service.draftReply({
      documentId: docId,
      body,
    });
    const pending = await store.outbox.countPending();
    expect(result(await discard(id))).toEqual({
      draft_id: id,
      status: 'discarded',
      discarded: true,
    });
    expect(await store.outbox.countPending()).toBe(pending - 1);
    expect(await store.outbox.get(id)).toMatchObject({
      status: 'discarded',
      bodyMarkdown: body,
    });
    expect(activity).toEqual([
      expect.objectContaining({
        client: 'discard-client',
        tool: 'discard_draft',
        ok: true,
        summary: `Discarded draft ${id}`,
      }),
    ]);
    expect(JSON.stringify(activity)).not.toContain(body);
    expect(result(await discard(id))).toEqual({
      draft_id: id,
      status: 'discarded',
      discarded: false,
    });
  });

  it('leaves a sent draft unchanged and reports its status', async () => {
    const { draft_id: id, confirm_url: url } = await service.draftReply({
      documentId: docId,
      body: 'Already sent',
    });
    await fetch(`${url}/1`, { method: 'POST' });
    sendMock.mockClear();
    const sent = await store.outbox.get(id);
    expect(sent?.status).toBe('sent');

    expect(result(await discard(id))).toEqual({
      draft_id: id,
      status: 'sent',
      discarded: false,
    });
    expect(await store.outbox.get(id)).toEqual(sent);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('validates the draft id and reports unknown drafts', async () => {
    expect(
      await client.callTool({
        name: 'discard_draft',
        arguments: { draft_id: 7 },
      }),
    ).toMatchObject({
      isError: true,
      content: [{ text: expect.stringMatching(/draft_id is required/) }],
    });
    expect(await discard('missing')).toMatchObject({
      isError: true,
      content: [{ text: expect.stringMatching(/unknown draft/) }],
    });
  });

  it('gates HTTP and the stdio proxy on a read-only copy', async () => {
    const { draft_id: id } = await service.draftReply({
      documentId: docId,
      body: 'Leave this on the leader',
    });
    readOnly = true;
    const proxy = createOutboundProxy(undefined, [mcp.port!]);
    expect(await discard(id)).toMatchObject({
      isError: true,
      content: [{ text: expect.stringMatching(/Work Mac.*read-only/) }],
    });
    await expect(proxy.discardDraft({ draftId: id })).rejects.toThrow(
      /Work Mac.*read-only/,
    );
    expect((await store.outbox.get(id))?.status).toBe('draft');

    readOnly = false;
    await expect(proxy.discardDraft({ draftId: id })).resolves.toEqual({
      draft_id: id,
      status: 'discarded',
      discarded: true,
    });
  });
});

describe('outbox confirm routes', () => {
  it('startMcp injected the base url into the service', async () => {
    expect(await draftUrl()).toContain(base);
  });

  it('GET renders the review page and does NOT send', async () => {
    const url = await draftUrl();
    const res = await fetch(url);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Alice');
    expect(html).toContain('Yo');
    expect(html).toContain('method="POST"');
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('escapes recipient/subject/body on the review page — a dropped esc() would leak raw <script> here', async () => {
    const evilDoc: DocumentInput = {
      externalId: 'INBOX:1:evil',
      type: 'email.message',
      title: '<script>alert(1)</script>',
      markdown: 'hi',
      metadata: {
        from: '"><img src=x> <eve@example.com>',
        to: ['me@example.com'],
        mailbox: 'INBOX',
        uid: 2,
        messageId: 'm2@x',
      },
      // Later than the fixture doc's createdAt so search({limit:1}) (ORDER
      // BY created_at DESC) deterministically returns THIS row.
      createdAt: '2026-07-02T00:00:00Z',
    };
    await store.commit({
      account: accountId,
      documents: [evilDoc],
      cursor: null,
    });
    const evilDocId = (await store.read.search({ limit: 1 }))[0].id as string;

    const r = await service.draftReply({
      documentId: evilDocId,
      body: '<script>alert(1)</script>',
    });
    const html = await (await fetch(r.confirm_url!)).text();

    // Escaped forms present...
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&quot;&gt;&lt;img src=x&gt;');
    // ...and the raw, unescaped payloads absent — this is the property the
    // whole confirm surface's XSS safety rests on.
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('"><img src=x>');
  });

  it('POST confirm sends exactly once; the link then dies', async () => {
    const url = await draftUrl();
    const res = await fetch(`${url}/1`, { method: 'POST' });
    expect(res.status).toBe(200);
    expect(await res.text()).toMatch(/sent/i);
    expect(sendMock).toHaveBeenCalledTimes(1);
    sendMock.mockClear();
    const again = await fetch(`${url}/1`, { method: 'POST' });
    expect(await again.text()).toMatch(/already/i);
    expect(sendMock).not.toHaveBeenCalled();
    const getAfter = await fetch(url);
    expect(await getAfter.text()).toMatch(/already|sent/i);
  });

  // A browser submitting the page's own form sends an Origin header; under
  // `Referrer-Policy: no-referrer` that Origin is "null" and the loopback
  // guard answers 403 (the page's Send / Add button was dead).
  it('a browser-shaped form POST (same-origin Origin) passes the loopback guard', async () => {
    const url = await draftUrl();
    const res = await fetch(`${url}/1`, {
      method: 'POST',
      headers: { origin: base },
    });
    expect(res.status).toBe(200);
    expect(sendMock).toHaveBeenCalledTimes(1);
    sendMock.mockClear();
    const nul = await fetch(`${base}/outbox/cancel/x`, {
      method: 'POST',
      headers: { origin: 'null' },
    });
    expect(nul.status).toBe(403);
  });

  it('POST cancel discards without sending', async () => {
    const url = await draftUrl();
    const cancel = url.replace('/outbox/confirm/', '/outbox/cancel/');
    const res = await fetch(cancel, { method: 'POST' });
    expect(await res.text()).toMatch(/cancel/i);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it('link mode serves the full review page: what is sent is what is shown', async () => {
    await store.setAccountConfig(accountId, {
      ...IMAP_CFG,
      outbound: { mode: 'link' },
    });
    try {
      const url = await draftUrl();
      const html = await (await fetch(url)).text();
      expect(html).toContain('Alice');
      expect(html).toContain('Yo');
      expect(html).toContain(
        `action="/outbox/confirm/${url.split('/').pop()}/1"`,
      );
    } finally {
      await store.setAccountConfig(accountId, IMAP_CFG);
    }
  });

  it('a confirm of an older revision answers 409 with the current draft', async () => {
    const url = await draftUrl();
    const token = url.split('/outbox/confirm/')[1];
    const { id } = (await store.outbox.listRecent(1))[0];
    await service.reviseDraft({ draftId: id, revision: 1, body: 'Revised' });
    const stale = await fetch(`${url}/1`, { method: 'POST' });
    expect(stale.status).toBe(409);
    const html = await stale.text();
    expect(html).toContain('Revised');
    expect(html).toContain('ob-changed');
    expect(html).toContain(`action="/outbox/confirm/${token}/2"`);
    expect(sendMock).not.toHaveBeenCalled();
    // a confirm that names no revision never sends either
    expect((await fetch(url, { method: 'POST' })).status).toBe(409);
    const ok = await fetch(`${url}/2`, { method: 'POST' });
    expect(ok.status).toBe(200);
    expect(sendMock).toHaveBeenCalledTimes(1);
  });

  it('a provably failed send reopens through its page as a new revision', async () => {
    sendMock.mockRejectedValueOnce(new Error('rate-limited: slow down'));
    const url = await draftUrl();
    const token = url.split('/outbox/confirm/')[1];
    await fetch(`${url}/1`, { method: 'POST' });
    const failed = await (await fetch(url)).text();
    expect(failed).toContain(`action="/outbox/reopen/${token}"`);
    const back = await fetch(`${base}/outbox/reopen/${token}`, {
      method: 'POST',
    });
    expect(back.status).toBe(200);
    expect(await back.text()).toContain(`action="/outbox/confirm/${token}/2"`);
  });

  it('the review page shows an email as it will arrive, not its Markdown', async () => {
    const r = await service.draftReply({
      documentId: docId,
      body: '## Plan\n\n- **one**',
    });
    const html = await (await fetch(r.confirm_url!)).text();
    expect(html).toContain('<strong>one</strong>');
    expect(html).toMatch(/<h2[^>]*>Plan<\/h2>/);
    expect(html).not.toContain('**one**');
  });

  it('pages run only their own script: a strict CSP whose hash is the page script', async () => {
    const r = await service.draftReply({ documentId: docId, body: 'Hi' });
    const res = await fetch(r.confirm_url!);
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).not.toMatch(/unsafe-inline'[^;]*;?\s*$|script-src[^;]*unsafe/);
    const html = await res.text();
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
      (m) => m[1],
    );
    expect(scripts).toHaveLength(1);
    const hash = createHash('sha256').update(scripts[0]).digest('base64');
    expect(csp).toContain(`script-src 'sha256-${hash}'`);
  });

  it('a scheduled draft’s page offers Send now and Cancel schedule; the draft stays', async () => {
    const r = await service.draftReply({ documentId: docId, body: 'Later' });
    const token = r.confirm_url!.split('/outbox/confirm/')[1];
    const at = new Date(Date.now() + 2 * 3600_000).toISOString();
    await service.scheduleById(r.draft_id, 1, at);
    const page = await (await fetch(r.confirm_url!)).text();
    expect(page).toContain(`action="/outbox/unschedule/${token}/1"`);
    expect(page).toContain('Cancel schedule');
    expect(page).toContain('Send now');
    expect(page).not.toContain(`action="/outbox/cancel/${token}"`);
    // A stale page changes nothing.
    const stale = await fetch(`${base}/outbox/unschedule/${token}/2`, {
      method: 'POST',
    });
    expect(stale.status).toBe(409);
    expect((await store.outbox.get(r.draft_id))?.sendAt).toBe(at);
    const ok = await fetch(`${base}/outbox/unschedule/${token}/1`, {
      method: 'POST',
    });
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain('Schedule cancelled');
    const got = await store.outbox.get(r.draft_id);
    expect(got?.status).toBe('draft');
    expect(got?.sendAt).toBeNull();
  });

  it('a suggested time is one click on the page, at the shown revision', async () => {
    sendMock.mockClear();
    const r = await service.draftReply({ documentId: docId, body: 'Later' });
    const token = r.confirm_url!.split('/outbox/confirm/')[1];
    const at = Date.now() + 2 * 3600_000;
    const iso = new Date(at).toISOString();
    await store.outbox.suggest(r.draft_id, iso);
    const page = await (await fetch(r.confirm_url!)).text();
    expect(page).toContain(
      `action="/outbox/schedule/${token}/1/${Date.parse(iso)}"`,
    );
    expect(page).toContain('Send now');
    // A page of an older revision schedules nothing.
    const stale = await fetch(
      `${base}/outbox/schedule/${token}/2/${Date.parse(iso)}`,
      { method: 'POST' },
    );
    expect(stale.status).toBe(409);
    expect((await store.outbox.get(r.draft_id))?.sendAt).toBeNull();
    const ok = await fetch(
      `${base}/outbox/schedule/${token}/1/${Date.parse(iso)}`,
      { method: 'POST' },
    );
    expect(ok.status).toBe(200);
    expect(await ok.text()).toMatch(/Scheduled/);
    const got = await store.outbox.get(r.draft_id);
    expect(got?.sendAt).toBe(iso);
    expect(got?.suggestedSendAt).toBeNull();
    expect(sendMock).not.toHaveBeenCalled();
    const bad = await fetch(`${base}/outbox/schedule/nope/1/${at}`, {
      method: 'POST',
    });
    expect(bad.status).toBe(404);
  });

  it('the page has Send later: a preset counts from the click, sends nothing', async () => {
    sendMock.mockClear();
    const r = await service.draftReply({ documentId: docId, body: 'Later' });
    const token = r.confirm_url!.split('/outbox/confirm/')[1];
    const page = await (await fetch(r.confirm_url!)).text();
    expect(page).toContain('Send later');
    expect(page).toContain(`action="/outbox/schedule/${token}/1/in15"`);
    expect(page).toContain(`action="/outbox/schedule/${token}/1/tomorrow-am"`);
    expect(page).toContain(`action="/outbox/schedule/${token}/1"`);
    expect(page).toContain('type="datetime-local"');
    const before = Date.now();
    const res = await fetch(`${base}/outbox/schedule/${token}/1/in60`, {
      method: 'POST',
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toMatch(/Scheduled/);
    const at = Date.parse((await store.outbox.get(r.draft_id))!.sendAt!);
    expect(at).toBeGreaterThanOrEqual(before + 60 * 60_000);
    expect(at).toBeLessThanOrEqual(Date.now() + 61 * 60_000);
    expect(at % 60_000).toBe(0);
    expect(sendMock).not.toHaveBeenCalled();
    // An unknown preset schedules nothing.
    const r2 = await service.draftReply({ documentId: docId, body: 'Two' });
    const t2 = r2.confirm_url!.split('/outbox/confirm/')[1];
    const odd = await fetch(`${base}/outbox/schedule/${t2}/1/someday`, {
      method: 'POST',
    });
    expect(odd.status).toBe(400);
    expect((await store.outbox.get(r2.draft_id))?.sendAt).toBeNull();
    // Under the account's pending-draft cap for the tests after this one.
    for (const t of [token, t2])
      await fetch(`${base}/outbox/cancel/${t}`, { method: 'POST' });
  });

  it('a custom time on the page schedules: the browser’s ms, else local `at`', async () => {
    const post = (token: string, body: string) =>
      fetch(`${base}/outbox/schedule/${token}/1`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body,
      });
    const r = await service.draftReply({ documentId: docId, body: 'Later' });
    const token = r.confirm_url!.split('/outbox/confirm/')[1];
    const ms = Math.ceil((Date.now() + 3 * 3600_000) / 60_000) * 60_000;
    const res = await post(token, `at=2001-01-01T00%3A00&ms=${ms}`);
    expect(res.status).toBe(200);
    expect((await store.outbox.get(r.draft_id))?.sendAt).toBe(
      new Date(ms).toISOString(),
    );
    // No script: `at` read as this computer's local time.
    const r2 = await service.draftReply({ documentId: docId, body: 'Two' });
    const t2 = r2.confirm_url!.split('/outbox/confirm/')[1];
    const d = new Date(Date.now() + 26 * 3600_000);
    const p = (n: number) => String(n).padStart(2, '0');
    const local = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
    expect((await post(t2, `at=${encodeURIComponent(local)}&ms=`)).status).toBe(
      200,
    );
    expect((await store.outbox.get(r2.draft_id))?.sendAt).toBe(
      new Date(Date.parse(local)).toISOString(),
    );
    // A time in the past or no time: nothing scheduled.
    const r3 = await service.draftReply({ documentId: docId, body: 'Three' });
    const t3 = r3.confirm_url!.split('/outbox/confirm/')[1];
    expect((await post(t3, `ms=${Date.now() - 60_000}`)).status).toBe(503);
    expect((await post(t3, 'at=soon')).status).toBe(400);
    expect((await store.outbox.get(r3.draft_id))?.sendAt).toBeNull();
    for (const t of [token, t2, t3])
      await fetch(`${base}/outbox/cancel/${t}`, { method: 'POST' });
  });

  it('a bad token 404s', async () => {
    const res = await fetch(`${base}/outbox/confirm/garbage`);
    expect(res.status).toBe(404);
  });

  it('/outbox/api answers ping', async () => {
    const res = await fetch(`${base}/outbox/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ op: 'ping' }),
    });
    expect(await res.json()).toEqual({
      ok: true,
      result: { pong: 'kiagent-outbox' },
    });
  });

  it('/outbox/api proxies draftReply', async () => {
    const res = await fetch(`${base}/outbox/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        op: 'draftReply',
        args: { documentId: docId, body: 'via api' },
      }),
    });
    const body = (await res.json()) as {
      ok: boolean;
      result: { confirm_url: string };
    };
    expect(body.ok).toBe(true);
    expect(body.result.confirm_url).toContain('/outbox/confirm/');
  });

  // Invariant: confirmUrlFor/redraft are PANEL-ONLY (service.ts) — the
  // loopback JSON dispatcher's closed if/else chain must never grow a case
  // for either, so they fall through to the same unknown-op rejection as
  // any other bogus op name.
  it('panel-only service methods are not /outbox/api ops', async () => {
    for (const op of ['redraft', 'confirmUrlFor']) {
      const res = await fetch(`${base}/outbox/api`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ op, draftId: 'x' }),
      });
      expect(await res.json()).toEqual({
        ok: false,
        error: `unknown op '${op}'`,
      });
    }
  });

  // fakeRes() in the unit-level suite below discards writeHead's header
  // arg entirely — only a real fetch over real HTTP catches a header
  // regression, so this pins the actual wire response.
  it('pins response headers: no-store HTML pages, nosniff JSON', async () => {
    const url = await draftUrl();
    const page = await fetch(url);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect(page.headers.get('referrer-policy')).toBe('same-origin');

    const api = await fetch(`${base}/outbox/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ op: 'ping' }),
    });
    expect(api.headers.get('content-type')).toContain('application/json');
    expect(api.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('/outbox/api handles the sendDraft op', async () => {
    defaultMode = 'chat'; // global opt-in
    const draftRes = await fetch(`${base}/outbox/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        op: 'draftReply',
        args: { documentId: docId, body: 'ok' },
      }),
    });
    const draft = (await draftRes.json()) as {
      ok: boolean;
      result: { draft_id: string };
    };
    const sendRes = await fetch(`${base}/outbox/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        op: 'sendDraft',
        args: { draftId: draft.result.draft_id, revision: 1 },
      }),
    });
    const sent = (await sendRes.json()) as {
      ok: boolean;
      result: { status: string };
    };
    expect(sent.ok).toBe(true);
    expect(sent.result.status).toBe('sent');
  });

  it('a chat-mode draft renders the full review page as fallback', async () => {
    defaultMode = 'chat'; // global opt-in
    const r = await service.draftReply({ documentId: docId, body: 'page me' });
    // Load-bearing: listOutbox re-links ANY pending row, so without this the
    // assertions below would pass on a review-mode draft and pin nothing
    // about the chat->reviewPage mapping in routes.ts.
    expect((await store.outbox.get(r.draft_id))?.confirmMode).toBe('chat');
    const item = (await service.listOutbox({})).find(
      (x) => x.draft_id === r.draft_id,
    );
    const page = await fetch(item!.confirm_url!);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('page me');
    expect(html).toContain('Cancel'); // review page, not the minimal link page
  });
});

// handleRemote is the second entry point (Task 2 of the remote-confirm
// phase): the same confirm/cancel pages served over the remote HTTPS
// tunnel, with NO Host/Origin loopback check (the remote server has real
// TLS Host semantics and the pages are HMAC-token-gated) — but /outbox/api
// must stay unreachable since it mints drafts with no token at all. This
// suite drives handleRemote through its own throwaway plain-HTTP server,
// reusing the outer scope's `service`/`store`/`docId` fixtures.
describe('handleRemote', () => {
  let remoteBase: string;
  let remoteSrv: http.Server;

  beforeAll(async () => {
    const routes = createOutboundRoutes(service);
    remoteSrv = http.createServer((req, res) => {
      void routes.handleRemote(req, res).then((handled) => {
        if (!handled) {
          res.writeHead(404);
          res.end();
        }
      });
    });
    await new Promise<void>((r) => remoteSrv.listen(0, '127.0.0.1', r));
    const addr = remoteSrv.address() as AddressInfo;
    remoteBase = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(() => remoteSrv.close());

  it('serves the review page and confirms via POST', async () => {
    const r = await service.draftReply({ documentId: docId, body: 'Remote!' });
    const token = r.confirm_url!.split('/outbox/confirm/')[1];
    const page = await fetch(`${remoteBase}/outbox/confirm/${token}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('Remote!');
    const sent = await fetch(`${remoteBase}/outbox/confirm/${token}/1`, {
      method: 'POST',
    });
    expect(sent.status).toBe(200);
    expect((await store.outbox.get(r.draft_id))?.status).toBe('sent');
  });

  it('never exposes /outbox/api remotely', async () => {
    const res = await fetch(`${remoteBase}/outbox/api`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ op: 'ping' }),
    });
    expect(res.status).toBe(404);
  });

  it('cancel works and unknown outbox paths 404', async () => {
    const r = await service.draftReply({ documentId: docId, body: 'bye' });
    const token = r.confirm_url!.split('/outbox/confirm/')[1];
    const cancelled = await fetch(`${remoteBase}/outbox/cancel/${token}`, {
      method: 'POST',
    });
    expect(cancelled.status).toBe(200);
    expect((await store.outbox.get(r.draft_id))?.status).toBe('discarded');
    expect((await fetch(`${remoteBase}/outbox/bogus`)).status).toBe(404);
  });
});

// Confirms the ALS transport tag server.ts wires through createMcpHandler()
// actually reaches the outbound service — not just by reading the code, but
// by driving a real tools/call for draft_reply over BOTH transports sharing
// the SAME live registry/service instance. This is the property that makes
// confirmByToken/cancelByToken skipping assertReady() safe: a remote session
// must be refused before it ever mints a 127.0.0.1 link.
describe('createMcpHandler() tags every call transport=remote', () => {
  let productServer: http.Server;
  let productUrl: URL;
  const clients: Client[] = [];

  beforeAll(async () => {
    const mcpHandler = mcp.createMcpHandler();
    productServer = http.createServer((req, res) => {
      void mcpHandler(req, res);
    });
    await new Promise<void>((resolve) => productServer.listen(0, resolve));
    const { port } = productServer.address() as AddressInfo;
    productUrl = new URL(`http://127.0.0.1:${port}/mcp`);
  });

  afterAll(async () => {
    await Promise.all(clients.splice(0).map((c) => c.close().catch(() => {})));
    await new Promise<void>((resolve) => productServer.close(() => resolve()));
  });

  async function connect(url: URL): Promise<Client> {
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    await client.connect(new StreamableHTTPClientTransport(url));
    clients.push(client);
    return client;
  }

  it('a draft_reply over the product/remote handler is refused while no remote base url is set', async () => {
    const client = await connect(productUrl);
    const result = await client.callTool({
      name: 'draft_reply',
      arguments: { document_id: docId, body: 'from remote' },
    });
    expect(result.isError).toBe(true);
    const text = (result.content as Array<{ text?: string }>)[0]?.text ?? '';
    expect(text).toMatch(/remote access fully set up/i);
  });

  it('the SAME draft_reply over loopback (local) succeeds', async () => {
    const client = await connect(new URL(`${base}/mcp`));
    const result = await client.callTool({
      name: 'draft_reply',
      arguments: { document_id: docId, body: 'from loopback' },
    });
    expect(result.isError).toBeFalsy();
  });
});

describe("createMcpHandler({ transport: 'agent' })", () => {
  let agentServer: http.Server;
  let agentUrl: URL;
  let client: Client | null = null;

  beforeAll(async () => {
    const h = mcp.createMcpHandler({ transport: 'agent' });
    agentServer = http.createServer((req, res) => {
      void h(req, res);
    });
    await new Promise<void>((resolve) => agentServer.listen(0, resolve));
    const { port } = agentServer.address() as AddressInfo;
    agentUrl = new URL(`http://127.0.0.1:${port}/mcp`);
  });

  afterAll(async () => {
    await client?.close().catch(() => {});
    await new Promise<void>((resolve) => agentServer.close(() => resolve()));
  });

  it('is memoized per transport and distinct from the remote handler', () => {
    const a = mcp.createMcpHandler({ transport: 'agent' });
    expect(mcp.createMcpHandler({ transport: 'agent' })).toBe(a);
    expect(mcp.createMcpHandler()).not.toBe(a);
    expect(mcp.createMcpHandler({ transport: 'remote' })).toBe(
      mcp.createMcpHandler(),
    );
  });

  it('drafts on the agent transport land as review drafts from mcp-agent', async () => {
    defaultMode = 'chat';
    client = new Client({ name: 'agent-client', version: '0.0.0' });
    await client.connect(new StreamableHTTPClientTransport(agentUrl));
    const result = await client.callTool({
      name: 'draft_reply',
      arguments: { document_id: docId, body: 'from the agent' },
    });
    defaultMode = 'review';
    expect(result.isError).toBeFalsy();
    const { draft_id: id } = JSON.parse(
      (result.content as Array<{ text: string }>)[0].text,
    ) as { draft_id: string };
    const row = await store.outbox.get(id);
    expect(row?.createdVia).toBe('mcp-agent');
    expect(row?.confirmMode).toBe('review');
  });
});

describe('callTool (in-process, agent transport)', () => {
  const opts = {
    transport: 'agent' as const,
    allowTools: ['search', 'draft_reply', 'send_draft'],
    client: 'Kia (local)',
  };

  it('drafts as the agent: a review draft, attributed to the given client', async () => {
    defaultMode = 'chat';
    const out = await mcp.callTool(
      'draft_reply',
      { document_id: docId, body: 'from local Kia' },
      opts,
    );
    defaultMode = 'review';
    expect(out.ok).toBe(true);
    const { draft_id: id } = (out as { ok: true; result: { draft_id: string } })
      .result;
    const row = await store.outbox.get(id);
    expect(row?.createdVia).toBe('mcp-agent');
    expect(row?.confirmMode).toBe('review');
    expect(row?.createdBy).toBe('Kia (local)');
    expect(row?.status).toBe('draft');
  });

  it('can never send, even with send_draft on its allow-list', async () => {
    const drafted = await mcp.callTool(
      'draft_reply',
      { document_id: docId, body: 'try to send me' },
      opts,
    );
    const { draft_id: id } = (
      drafted as { ok: true; result: { draft_id: string } }
    ).result;
    const out = await mcp.callTool(
      'send_draft',
      { draft_id: id, revision: 1 },
      opts,
    );
    expect(out).toEqual({
      ok: false,
      error: expect.stringMatching(/can never send/),
    });
    expect((await store.outbox.get(id))?.status).toBe('draft');
  });

  it('refuses a tool outside its allow-list without running it', async () => {
    const out = await mcp.callTool('query_sql', { sql: 'select 1' }, opts);
    expect(out).toEqual({
      ok: false,
      error: "tool 'query_sql' is not available",
    });
  });
});

// Unit-level: drive createOutboundRoutes directly against a fake
// OutboundService (no real store/HTTP server) so the honest-error and
// terminal-status rendering can be pinned down for cases the integration
// suite above can't easily force (an unexpected throw from confirmByToken;
// every OutboxStatus the 'gone'/'already' branches must cover).
function baseRow(overrides: Partial<OutboxRow> = {}): OutboxRow {
  return {
    id: 'draft-1',
    accountId: 'acc-1' as AccountId,
    kind: 'new',
    replyToDocumentId: null,
    outboundRef: null,
    recipientDisplay: 'Bob <bob@example.com>',
    to: ['bob@example.com'],
    cc: [],
    subject: 'Hi',
    bodyMarkdown: 'body',
    threading: null,
    confirmMode: 'review',
    status: 'draft',
    error: null,
    externalMessageId: null,
    createdVia: 'mcp-local',
    createdBy: null,
    createdAt: '2026-07-01T00:00:00Z',
    sentAt: null,
    expiresAt: '2026-07-02T00:00:00Z',
    revision: 1,
    bcc: [],
    attachments: [],
    mirror: null,
    sendAt: null,
    ...overrides,
  };
}

function fakeReq(method: string): http.IncomingMessage {
  return { method } as unknown as http.IncomingMessage;
}

// A streaming POST req for readJsonBody (routes.ts): a real EventEmitter so
// 'data'/'end'/'error' listeners behave like the genuine IncomingMessage
// they attach to, but with no real socket underneath — driving this at the
// unit level (rather than over a live loopback fetch()) tests the exact
// same size-cap code path without adding another real TCP server+client to
// an already server-heavy suite; a same-process HTTP req that gets
// genuinely destroy()'d (as the 64 KB cap does) proved to make the ambient
// jest run flaky (macOS ephemeral-port/TIME_WAIT churn across the many
// http.Server instances this file and its siblings spin up), independent of
// whether the destroy() call itself was correct.
function fakeStreamingPostReq(): http.IncomingMessage & {
  destroy: jest.Mock;
} {
  const req = new EventEmitter() as unknown as http.IncomingMessage & {
    method: string;
    destroy: jest.Mock;
  };
  req.method = 'POST';
  req.destroy = jest.fn();
  return req;
}

function fakeRes(): {
  res: http.ServerResponse;
  status(): number;
  body(): string;
} {
  let status = 0;
  let chunks = '';
  const res = {
    writeHead(code: number) {
      status = code;
      return res;
    },
    end(chunk?: string) {
      if (chunk) chunks += chunk;
    },
  } as unknown as http.ServerResponse;
  return { res, status: () => status, body: () => chunks };
}

function fakeService(overrides: Partial<OutboundService>): OutboundService {
  const notImplemented = async (): Promise<never> => {
    throw new Error('not implemented in this fake');
  };
  return {
    draftReply: notImplemented,
    draftMessage: notImplemented,
    listOutbox: notImplemented,
    sendDraft: notImplemented,
    peekByToken: notImplemented,
    confirmByToken: notImplemented,
    cancelByToken: notImplemented,
    setBaseUrl: () => {},
    ...overrides,
  } as OutboundService;
}

describe('outbox routes — honest errors and terminal statuses (unit, fake service)', () => {
  it('an unexpected throw from confirmByToken renders unknown-state, never "failed"', async () => {
    const routes = createOutboundRoutes(
      fakeService({
        confirmByToken: async () => {
          throw new Error('bookkeeping exploded after sender.send() resolved');
        },
      }),
    );
    const { res, status, body } = fakeRes();
    const handled = await routes.handle(
      fakeReq('POST'),
      res,
      new URL('http://x/outbox/confirm/tok'),
    );
    expect(handled).toBe(true);
    expect(status()).toBe(500);
    expect(body()).not.toMatch(/failed to send|send failed/i);
    expect(body()).toMatch(/sent folder|may have|unknown/i);
  });

  it('a mail app unreachable before the send says nothing was sent, the draft still there', async () => {
    const routes = createOutboundRoutes(
      fakeService({
        confirmByToken: async () => ({
          kind: 'failed',
          row: baseRow(),
          error: "not sent: couldn't reach Gmail — try again",
        }),
      }),
    );
    const { res, status, body } = fakeRes();
    await routes.handle(
      fakeReq('POST'),
      res,
      new URL('http://x/outbox/confirm/tok/1'),
    );
    expect(status()).toBe(503);
    expect(body()).toMatch(/NOT sent/);
    expect(body()).toMatch(/Reload this page/);
    expect(body()).not.toMatch(/In progress/);
  });

  it('a mirrored draft that left Drafts says so on its page', async () => {
    const routes = createOutboundRoutes(
      fakeService({
        peekByToken: async () => ({
          kind: 'gone',
          row: baseRow({
            status: 'delivery_unknown',
            error:
              'No longer in Drafts — sent from Gmail or deleted there; check Sent',
          }),
        }),
      }),
    );
    const { res, body } = fakeRes();
    await routes.handle(
      fakeReq('GET'),
      res,
      new URL('http://x/outbox/confirm/tok'),
    );
    expect(body()).toMatch(/No longer in Drafts/);
    expect(body()).not.toMatch(/The app closed/);
  });

  it('an unexpected throw from cancelByToken renders unknown-state, never claims cancellation', async () => {
    const routes = createOutboundRoutes(
      fakeService({
        cancelByToken: async () => {
          throw new Error('db closed mid-transition');
        },
      }),
    );
    const { res, status, body } = fakeRes();
    await routes.handle(
      fakeReq('POST'),
      res,
      new URL('http://x/outbox/cancel/tok'),
    );
    expect(status()).toBe(500);
    // "This draft was cancelled" is the honest-success copy for a CLEAN
    // cancelByToken outcome (see the 'cancelled' branch below) — a throw
    // must never render that same confident claim.
    expect(body()).not.toMatch(/this draft was cancelled/i);
    expect(body()).toMatch(/status unknown|something went wrong/i);
  });

  it('an unexpected throw from peekByToken (GET) renders a 500, not a crash', async () => {
    const routes = createOutboundRoutes(
      fakeService({
        peekByToken: async () => {
          throw new Error('store unavailable');
        },
      }),
    );
    const { res, status } = fakeRes();
    const handled = await routes.handle(
      fakeReq('GET'),
      res,
      new URL('http://x/outbox/confirm/tok'),
    );
    expect(handled).toBe(true);
    expect(status()).toBe(500);
  });

  const goneCases: Array<{ status: OutboxRow['status']; expect: RegExp }> = [
    { status: 'sent', expect: /already sent/i },
    { status: 'discarded', expect: /cancel/i },
    { status: 'failed', expect: /send failed/i },
    { status: 'delivery_unknown', expect: /sent folder/i },
    { status: 'expired', expect: /expired/i },
  ];

  for (const c of goneCases) {
    it(`peekByToken 'gone' with row.status=${c.status} renders the matching terminal page`, async () => {
      const routes = createOutboundRoutes(
        fakeService({
          peekByToken: async (): Promise<PeekResult> => ({
            kind: 'gone',
            row: baseRow({ status: c.status, error: 'boom' }),
          }),
        }),
      );
      const { res, status, body } = fakeRes();
      await routes.handle(
        fakeReq('GET'),
        res,
        new URL('http://x/outbox/confirm/tok'),
      );
      expect(status()).toBe(200);
      expect(body()).toMatch(c.expect);
    });
  }

  it("confirmByToken 'already' (a raced/reused link) renders the same terminal page as 'gone'", async () => {
    const routes = createOutboundRoutes(
      fakeService({
        confirmByToken: async (): Promise<ConfirmOutcome> => ({
          kind: 'already',
          row: baseRow({ status: 'sent' }),
        }),
      }),
    );
    const { res, status, body } = fakeRes();
    await routes.handle(
      fakeReq('POST'),
      res,
      new URL('http://x/outbox/confirm/tok'),
    );
    expect(status()).toBe(200);
    expect(body()).toMatch(/already sent/i);
  });

  it('a failed row cannot get a fresh link — the failed page never renders a confirm form', async () => {
    const routes = createOutboundRoutes(
      fakeService({
        peekByToken: async (): Promise<PeekResult> => ({
          kind: 'gone',
          row: baseRow({ status: 'failed', error: 'SMTP auth rejected' }),
        }),
      }),
    );
    const { res, body } = fakeRes();
    await routes.handle(
      fakeReq('GET'),
      res,
      new URL('http://x/outbox/confirm/tok'),
    );
    expect(body()).toContain('SMTP auth rejected');
    expect(body()).not.toContain('method="POST"');
  });

  it('/outbox/api caps the buffered body at 64 KB — an oversized POST gets a clean 413, never unbounded buffering or a hang', async () => {
    const routes = createOutboundRoutes(fakeService({}));
    const req = fakeStreamingPostReq();
    const { res, status, body } = fakeRes();
    const handled = routes.handle(req, res, new URL('http://x/outbox/api'));
    // Two 40 KB chunks comfortably clear the 64 KB cap in routes.ts.
    req.emit('data', Buffer.alloc(40 * 1024, 'a'));
    req.emit('data', Buffer.alloc(40 * 1024, 'a'));
    expect(await handled).toBe(true);
    expect(status()).toBe(413);
    const parsed = JSON.parse(body()) as { ok: boolean; error: string };
    expect(parsed.ok).toBe(false);
    expect(parsed.error).toMatch(/exceeds/i);
    // The connection is only destroyed AFTER the 413 was written (never
    // before — that would race the response itself) — and it IS destroyed,
    // so an oversized/never-ending client can't hold the request open
    // forever once it's over cap.
    expect(req.destroy).toHaveBeenCalledTimes(1);
  });
});
