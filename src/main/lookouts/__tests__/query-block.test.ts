/** @jest-environment node */
import fs from 'fs';
import os from 'os';
import path from 'path';

import { openDb } from '../../db/app-db';
import { openStore } from '../../core/store/store';
import { createTestSqlExecutor } from '../../core/mcp/__tests__/helpers/sql-executor';
import type { SqlExecutorHandle } from '../../core/mcp/sql-runner';
import { checkParams } from '../../../shared/params-schema';
import { createQueryBlock, checkQueryParams } from '../blocks/query';

const deps = {
  encrypt: (s: string) => Buffer.from(s, 'utf8'),
  decrypt: (b: Buffer) => b.toString('utf8'),
  detectLanguages: () => ['eng'],
};

describe('core/query', () => {
  let dir: string;
  let sqlh: SqlExecutorHandle;
  let account: string;
  const input = (params: Record<string, unknown>, everyMin = 5) => ({
    params,
    everyMin,
    now: 1_000,
    lookoutStartedAt: 0,
    state: null,
  });

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiagent-querybock-'));
    const dbPath = path.join(dir, 'test.db');
    const store = openStore(await openDb(dbPath), deps);
    account = (
      await store.createAccount({ source: 'gmail', identifier: 'me@x.com' })
    ).id;
    await store.commit({
      account,
      cursor: 1,
      documents: [
        {
          externalId: 'd0',
          type: 'email.message',
          title: "Invoice '; DROP TABLE documents; --",
          markdown: 'body',
          metadata: {},
          createdAt: '2026-01-01T00:00:00Z',
        },
      ],
    });
    await store.close();
    sqlh = createTestSqlExecutor(dbPath);
  });
  afterAll(async () => {
    await sqlh.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const block = (freshness = jest.fn(async () => null as string | null)) => ({
    freshness,
    ...createQueryBlock({ exec: sqlh.exec, freshness }),
  });

  it('declares itself as a cheap, corpus-woken source', () => {
    const { decl } = block();
    expect(decl).toMatchObject({
      id: 'core/query',
      role: 'source',
      minEveryMin: 5,
      wakesOnCorpus: true,
      cost: 'cheap',
      egress: null,
      summary: 'Checks your memory with a saved query',
    });
  });

  it('maps key, at, value, doc_id and data', async () => {
    const { poll } = block();
    const r = await poll(
      input({
        sql: `SELECT 'k1' AS key, 1767225600000 AS at, 'hello' AS value, 'doc-1' AS doc_id, 5 AS n, 'x' AS s, NULL AS z
              UNION ALL SELECT 42, '2026-01-02T00:00:00Z', NULL, NULL, 1, 'y', NULL`,
        dependsOn: ['none'],
      }),
    );
    expect(r).toEqual({
      status: 'ok',
      items: [
        {
          key: 'k1',
          at: 1767225600000,
          value: 'hello',
          docIds: ['doc-1'],
          data: { n: 5, s: 'x', z: null },
        },
        {
          key: '42',
          at: Date.parse('2026-01-02T00:00:00Z'),
          data: { n: 1, s: 'y', z: null },
        },
      ],
    });
  });

  it('lifts title and detail columns (cut at 200 and 400 code points), not into data', async () => {
    const { poll } = block();
    const r = await poll(
      input({
        sql: `SELECT 'k' AS key, 'Invoice' AS title, 'due Friday' AS detail, 'v' AS value, 'x' AS other`,
        dependsOn: ['none'],
      }),
    );
    expect(r).toEqual({
      status: 'ok',
      items: [
        {
          key: 'k',
          title: 'Invoice',
          detail: 'due Friday',
          value: 'v',
          data: { other: 'x' },
        },
      ],
    });
    const long = await poll(
      input({
        sql: `SELECT 'k' AS key, printf('%300s', 'a') AS title, printf('%500s', 'b') AS detail`,
        dependsOn: ['none'],
      }),
    );
    if (long.status !== 'ok') throw new Error('expected ok');
    expect(Array.from(long.items[0].title ?? '')).toHaveLength(200);
    expect(Array.from(long.items[0].detail ?? '')).toHaveLength(400);
  });

  it('cuts long data text at 1000 and value at 500', async () => {
    const { poll } = block();
    const r = await poll(
      input({
        sql: `SELECT 'k' AS key, printf('%2000s', 'a') AS value, printf('%2000s', 'b') AS big`,
        dependsOn: ['none'],
      }),
    );
    if (r.status !== 'ok') throw new Error('expected ok');
    expect(r.items[0].value).toHaveLength(500);
    expect(r.items[0].data.big).toHaveLength(1000);
  });

  it('a row without key is an error', async () => {
    const { poll } = block();
    await expect(
      poll(input({ sql: 'SELECT 1 AS n', dependsOn: ['none'] })),
    ).rejects.toThrow('core/query: every row needs a key column');
  });

  it('more than 500 rows is an error', async () => {
    const { poll } = block();
    await expect(
      poll(
        input({
          sql: `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < 600) SELECT x AS key FROM c`,
          dependsOn: ['none'],
        }),
      ),
    ).rejects.toThrow('core/query: more than 500 rows');
  });

  it('a result cut by size says so, and is not called a row-count problem', async () => {
    const { poll } = block();
    await expect(
      poll(
        input({
          sql: `WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x < 40) SELECT x AS key, printf('%65000s', 'a') AS big FROM c`,
          dependsOn: ['none'],
        }),
      ),
    ).rejects.toThrow('core/query: the result is larger than 1 MiB');
  });

  it('a long text value that was cut by the executor is not an error', async () => {
    const { poll } = block();
    const r = await poll(
      input({
        sql: `SELECT 'k' AS key, printf('%70000s', 'a') AS big`,
        dependsOn: ['none'],
      }),
    );
    if (r.status !== 'ok') throw new Error('expected ok');
    expect(r.items).toHaveLength(1);
    expect(r.items[0].data.big).toHaveLength(1000);
  });

  it('a refused parameter set is reported with one prefix, not two', async () => {
    const { poll } = block();
    await expect(
      poll(input({ sql: 'SELECT 1 AS key', dependsOn: [] })),
    ).rejects.toThrow(
      new Error(
        'core/query needs dependsOn: the accounts the answer depends on, or ["none"]',
      ),
    );
  });

  it('an unfinished dependency answers unavailable and runs no SQL', async () => {
    const exec = jest.fn(sqlh.exec);
    const freshness = jest.fn(async () => 'Gmail is still syncing');
    const { poll } = createQueryBlock({ exec, freshness });
    const r = await poll(
      input({ sql: "SELECT 'k' AS key", dependsOn: [account] }, 15),
    );
    expect(r).toEqual({
      status: 'unavailable',
      reason: 'Gmail is still syncing',
    });
    expect(freshness).toHaveBeenCalledWith([account], 1_000);
    expect(exec).not.toHaveBeenCalled();
  });

  it('answers asOf the oldest pass of its accounts, and none when it depends on none', async () => {
    const passAt = jest.fn(async () => 777);
    const { poll } = createQueryBlock({
      exec: sqlh.exec,
      freshness: async () => null,
      passAt,
    });
    const dep = await poll(
      input({ sql: "SELECT 'k' AS key", dependsOn: [account] }),
    );
    expect(dep).toMatchObject({ status: 'ok', asOf: 777 });
    expect(passAt).toHaveBeenCalledWith([account]);
    const none = await poll(
      input({ sql: "SELECT 'k' AS key", dependsOn: ['none'] }),
    );
    expect(none).not.toHaveProperty('asOf');
    expect(passAt).toHaveBeenCalledTimes(1);
  });

  it('reports its start when the runner sends its statement, after the freshness reads', async () => {
    const events: string[] = [];
    const { poll } = createQueryBlock({
      exec: sqlh.exec,
      freshness: async () => {
        events.push('freshness');
        return null;
      },
      passAt: async () => {
        events.push('passAt');
        return 1;
      },
    });
    const r = await poll(
      input({ sql: "SELECT 'k' AS key", dependsOn: [account] }),
      {
        signal: new AbortController().signal,
        started: () => events.push('started'),
      },
    );
    expect(r.status).toBe('ok');
    expect(events).toEqual(['freshness', 'passAt', 'started']);
  });

  it('an aborted poll does not run its statement', async () => {
    const exec = jest.fn(sqlh.exec);
    const ctl = new AbortController();
    ctl.abort();
    const { poll } = createQueryBlock({ exec, freshness: async () => null });
    await expect(
      poll(input({ sql: "SELECT 'k' AS key", dependsOn: ['none'] }), {
        signal: ctl.signal,
        started: () => undefined,
      }),
    ).rejects.toThrow(/cancelled before it started/);
    expect(exec).toHaveBeenCalledWith("SELECT 'k' AS key", undefined, {
      onStart: expect.any(Function),
      signal: ctl.signal,
    });
  });

  it('dependsOn "none" skips the freshness check', async () => {
    const { poll, freshness } = block();
    const r = await poll(
      input({ sql: "SELECT 'k' AS key", dependsOn: ['none'] }),
    );
    expect(r.status).toBe('ok');
    expect(freshness).not.toHaveBeenCalled();
  });

  it('a fresh dependency lets the query run', async () => {
    const { poll, freshness } = block();
    const r = await poll(
      input(
        {
          sql: 'SELECT id AS key, title AS value FROM documents WHERE account_id = :acct',
          bind: { acct: account },
          dependsOn: [account],
        },
        10,
      ),
    );
    expect(freshness).toHaveBeenCalledWith([account], 1_000);
    if (r.status !== 'ok') throw new Error('expected ok');
    expect(r.items.map((i) => i.value)).toEqual([
      "Invoice '; DROP TABLE documents; --",
    ]);
  });

  it('a bind value with quotes and "; DROP" is returned as data', async () => {
    const { poll } = block();
    const evil = `x'; DROP TABLE documents; --`;
    const r = await poll(
      input({
        sql: 'SELECT :v AS key',
        bind: { v: evil },
        dependsOn: ['none'],
      }),
    );
    expect(r).toEqual({ status: 'ok', items: [{ key: evil, data: {} }] });
    const still = await sqlh.exec('SELECT count(*) AS n FROM documents');
    expect(still.rows).toEqual([{ n: 1 }]);
  });

  it('a poll with invalid parameters throws the first problem', async () => {
    const { poll } = block();
    await expect(poll(input({ sql: 'SELECT 1' }))).rejects.toThrow(
      /dependsOn is required/,
    );
  });

  describe('checkQueryParams', () => {
    const good = { sql: 'SELECT 1 AS key', dependsOn: ['none'] };
    it('accepts a good set, with bind', () => {
      expect(checkQueryParams({ ...good, bind: { a: 'x', b: 1 } })).toEqual([]);
    });
    it('everyMin is not a parameter: it is refused as unknown', () => {
      expect(checkQueryParams({ ...good, everyMin: 15 })).toEqual([
        'unknown parameter "everyMin"',
      ]);
    });
    it('bind must be an object of plain values', () => {
      expect(checkQueryParams({ ...good, bind: 'x' })).toEqual([
        'bind must be an object',
      ]);
    });
    it('uses the same sentences as the generic checker for the declared part', () => {
      const { decl } = block();
      const bad = { sql: 5, dependsOn: 'none', other: 1 };
      expect(checkQueryParams(bad)).toEqual(checkParams(decl.params, bad));
      expect(checkQueryParams({})).toEqual([
        'sql is required',
        'dependsOn is required',
      ]);
    });
    it('refuses an empty dependsOn with a sentence', () => {
      expect(checkQueryParams({ ...good, dependsOn: [] })).toEqual([
        'core/query needs dependsOn: the accounts the answer depends on, or ["none"]',
      ]);
    });
    it('refuses "none" mixed with account ids', () => {
      expect(
        checkQueryParams({ ...good, dependsOn: ['none', 'acct'] }),
      ).toEqual(['dependsOn cannot mix "none" with account ids']);
    });
    it('allows 20 bind entries and refuses 21', () => {
      const bind = (n: number) =>
        Object.fromEntries(Array.from({ length: n }, (_, i) => [`v${i}`, i]));
      expect(checkQueryParams({ ...good, bind: bind(20) })).toEqual([]);
      expect(checkQueryParams({ ...good, bind: bind(21) })).toEqual([
        'bind must have at most 20 entries',
      ]);
    });
    it('checks bind names and values', () => {
      expect(checkQueryParams({ ...good, bind: { Bad: 1 } })).toEqual([
        'bind name Bad is not allowed (use letters, digits and _, starting with a lowercase letter)',
      ]);
      expect(checkQueryParams({ ...good, bind: { a: true } })).toEqual([
        'bind value a must be text, a number or null',
      ]);
      expect(checkQueryParams({ ...good, bind: [] })).toEqual([
        'bind must be an object',
      ]);
    });
  });
});
