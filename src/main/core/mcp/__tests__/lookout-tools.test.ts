/** @jest-environment node */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';

import type { McpTool, Query } from '@shared/contracts';

import { createHeadsUp } from '../../../attention/heads-up';
import { createAttentionService } from '../../../attention/service';
import { openDb, type AppDb } from '../../../db/app-db';
import { createQueryBlock } from '../../../lookouts/blocks/query';
import { registerLookoutOps } from '../../../lookouts/ops';
import { createBlockRegistry } from '../../../lookouts/registry';
import {
  createLookoutsService,
  type LookoutsService,
} from '../../../lookouts/service';
import { createLookoutStoreClient } from '../../../lookouts/store-client';
import { createCoreOps, type CoreOps } from '../../ops';
import { migrate } from '../../store/schema';
import { buildBuiltinTools } from '../tools';
import { collectOverviews } from '../tools/digital-memory-info';
import { runWithClient, runWithTransport } from '../transport-context';

const T0 = Date.parse('2026-12-07T08:00:00.000Z');

describe('lookout tools', () => {
  let dir: string;
  let appDb: AppDb;
  let db: Database.Database;
  let service: LookoutsService;
  let ops: CoreOps;
  let tools: McpTool[];
  let attention: ReturnType<typeof createAttentionService>;
  let now: number;

  const tool = (name: string, t: McpTool[] = tools): McpTool => {
    const found = t.find((x) => x.name === name);
    if (!found) throw new Error(`${name} is not offered`);
    return found;
  };
  const callAs = (
    client: string | null,
    name: string,
    args: Record<string, unknown> = {},
  ): Promise<unknown> =>
    runWithTransport('remote', () =>
      runWithClient(client, () => tool(name).call(args)),
    );

  const preview = async (): Promise<string> => {
    const r = (await callAs('Claude Desktop', 'preview_lookout', {
      request: 'tell me when the landlord answers',
      recipe: 'ext/watch',
      params: { q: 'rent' },
    })) as { problems: string[]; draft_id: string };
    expect(r.problems).toEqual([]);
    return r.draft_id;
  };

  beforeEach(async () => {
    now = T0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lookout-tools-'));
    appDb = await openDb(path.join(dir, 'attention.db'));
    attention = createAttentionService({
      db: appDb,
      onChanged: jest.fn(),
      policy: { views: ['lookouts'], paramKeys: ['lookoutId', 'firingId'] },
    });
    db = new Database(':memory:');
    migrate(db);
    const blocks = createBlockRegistry();
    const query = createQueryBlock({
      exec: async () => {
        throw new Error('not used here');
      },
      freshness: async () => null,
    });
    blocks.registerCore(query.decl, (input) => query.poll(input));
    blocks.registerCore(
      {
        id: 'core/test',
        role: 'source',
        title: 'Test source',
        description: 'A source the test controls',
        params: {
          type: 'object',
          properties: { q: { type: 'string' } },
          required: ['q'],
        },
        summary: 'Watches {{q}}',
        egress: null,
        cost: 'cheap',
        minEveryMin: 5,
      },
      async () => ({ status: 'ok', items: [{ key: 'a', data: {} }] }),
    );
    blocks.setExtension(
      'ext',
      { title: 'Example', hasNet: false },
      [],
      [
        {
          id: 'ext/watch',
          title: 'Watch a thing',
          description: 'Watches a thing',
          params: {
            type: 'object',
            properties: { q: { type: 'string' } },
            required: ['q'],
          },
          definition: {
            source: { block: 'core/test', params: { q: '{{q}}' } },
            when: { fire: 'once', baseline: 'include_existing', everyMin: 30 },
            steps: [],
            endings: [],
            tell: { notify: 'quiet', capPerDay: 3 },
          },
        },
      ],
      async () => ({}),
    );
    service = createLookoutsService({
      store: createLookoutStoreClient({ _conn: db }, { now: () => now }),
      blocks,
      headsUp: createHeadsUp({
        attention,
        showDesktop: jest.fn(),
        emit: () => undefined,
        now: () => now,
      }),
      attention,
      now: () => now,
      checksOn: () => null,
    });
    ops = createCoreOps({
      readOnly: () => false,
      forward: async () => {
        throw new Error('the leader never forwards');
      },
      masterName: () => null,
    });
    registerLookoutOps(ops, service);
    tools = buildBuiltinTools({ query: {} as Query, coreOps: ops });
  });

  afterEach(async () => {
    await service.stop();
    await attention.dispose();
    await appDb.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('lookout_catalog lists core/query and appears under digital_memory_info "more"', async () => {
    const answer = (await callAs(null, 'lookout_catalog')) as {
      blocks: { id: string }[];
      recipes: { id: string }[];
      limits: unknown;
      how: string;
    };
    expect(answer.blocks.map((b) => b.id)).toEqual(['core/query', 'core/test']);
    expect(answer.recipes.map((r) => r.id)).toEqual(['ext/watch']);
    expect(answer.limits).toEqual({ maxLive: 20 });
    expect(answer.how.match(/[.!?](\s|$)/g)).toHaveLength(6);
    expect(answer.how).toMatch(/lookout_id/);
    expect(answer.how).toMatch(/steps/);
    expect(answer.how).toMatch(/ends_on/);
    expect(answer.how).toMatch(/preview_lookout first/);

    const more = await collectOverviews(tools);
    expect(Object.keys(more)).toEqual(['lookout_catalog']);
  });

  it('an ext in a tool call is never taken as the caller’s extension', async () => {
    await callAs('Claude Desktop', 'preview_lookout', {
      request: 'tell me when the landlord answers',
      recipe: 'ext/watch',
      params: { q: 'rent' },
      ext: { id: 'ext.a', all: true },
      client: 'Someone else',
    });
    expect(
      db.prepare('SELECT created_client, created_ext FROM lookouts').all(),
    ).toEqual([{ created_client: 'Claude Desktop', created_ext: null }]);
  });

  it('preview then create through the tools makes an active lookout created by that client', async () => {
    const draftId = await preview();
    const made = (await callAs('Claude Desktop', 'create_lookout', {
      draft_id: draftId,
    })) as { id: string; state: string; createdBy: unknown };
    expect(made).toMatchObject({
      id: draftId,
      state: 'active',
      createdBy: { client: 'Claude Desktop', transport: 'remote' },
    });
    const listed = (await callAs(null, 'list_lookouts')) as {
      lookouts: { id: string; lastOutcome: unknown }[];
    };
    expect(listed.lookouts.map((l) => l.id)).toEqual([draftId]);
    expect(listed.lookouts[0].lastOutcome).toBeNull();
  });

  it('depends on the machine time zone: preview_lookout takes display and ends_on (end of that local day) and returns the steps', async () => {
    const r = (await callAs('Claude Desktop', 'preview_lookout', {
      request: 'tell me when the landlord answers',
      recipe: 'ext/watch',
      params: { q: 'rent' },
      display: { summary: 'The landlord', assumptions: ['Mail only'] },
      ends_on: '2026-12-24',
    })) as {
      problems: string[];
      draft_id: string;
      display: unknown;
      steps: { kind: string; facts: { label: string; value: string }[] }[];
    };
    expect(r.problems).toEqual([]);
    expect(r.display).toEqual({
      summary: 'The landlord',
      assumptions: ['Mail only'],
    });
    const ends = r.steps.at(-1)!;
    expect(ends.facts[0].value).toMatch(/ or On 24 December 2026$/);
    const stored = (await callAs(null, 'create_lookout', {
      draft_id: r.draft_id,
    })) as { endAt: number };
    // The last moment of the 24th, in the zone this process runs in.
    const day = new Date(stored.endAt);
    expect([day.getFullYear(), day.getMonth(), day.getDate()]).toEqual([
      2026, 11, 24,
    ]);
    expect([day.getHours(), day.getMinutes(), day.getSeconds()]).toEqual([
      23, 59, 59,
    ]);
  });

  it('preview_lookout with lookout_id changes that lookout: display and ends_on round trip, list_lookouts shows versions, items and counts', async () => {
    const id = await preview();
    await callAs('Claude Desktop', 'create_lookout', { draft_id: id });
    const r = (await callAs('Claude Desktop', 'preview_lookout', {
      request: 'only until Christmas',
      lookout_id: id,
      recipe: 'ext/watch',
      params: { q: 'rent' },
      display: { summary: 'Until Christmas', assumptions: [] },
      ends_on: '2026-12-24',
    })) as { problems: string[]; draft_id: string; editOf: string };
    expect(r.problems).toEqual([]);
    expect(r.editOf).toBe(id);
    const changed = (await callAs('Claude Desktop', 'create_lookout', {
      draft_id: r.draft_id,
    })) as { id: string; activeVersion: number; endAt: number };
    expect(changed).toMatchObject({ id, activeVersion: 2 });
    expect(new Date(changed.endAt).getDate()).toBe(24);
    const one = (await callAs(null, 'list_lookouts', { id })) as {
      version: { version: number; request: string; display: unknown };
      versions: { version: number; request: string }[];
      items: unknown[];
      counts: unknown;
    };
    expect(one.version).toMatchObject({
      version: 2,
      request: 'only until Christmas',
      display: { summary: 'Until Christmas' },
    });
    expect(one.versions.map((v) => v.version)).toEqual([2, 1]);
    expect(one.items).toEqual([]);
    expect(one.counts).toEqual({
      told: 0,
      waiting: 0,
      alreadyThere: 0,
      endedQuietly: 0,
    });
  });

  it('a change keeps the end date when ends_on is left out and clears it when ends_on is null', async () => {
    const first = (await callAs('Claude Desktop', 'preview_lookout', {
      request: 'until Christmas',
      recipe: 'ext/watch',
      params: { q: 'rent' },
      ends_on: '2026-12-24',
    })) as { draft_id: string };
    const { id, endAt } = (await callAs('Claude Desktop', 'create_lookout', {
      draft_id: first.draft_id,
    })) as { id: string; endAt: number };
    const edit = async (extra: Record<string, unknown>) => {
      const r = (await callAs('Claude Desktop', 'preview_lookout', {
        request: 'tweak',
        lookout_id: id,
        recipe: 'ext/watch',
        params: { q: 'rent' },
        ...extra,
      })) as { problems: string[]; draft_id: string };
      expect(r.problems).toEqual([]);
      return (await callAs('Claude Desktop', 'create_lookout', {
        draft_id: r.draft_id,
      })) as { endAt: number | null };
    };
    expect((await edit({})).endAt).toBe(endAt);
    expect((await edit({ ends_on: null })).endAt).toBeNull();
  });

  it('ends_on that is not a real date is refused in words', async () => {
    for (const bad of ['tomorrow', '2026-02-30', '2026-12-4']) {
      await expect(
        callAs('Claude Desktop', 'preview_lookout', {
          request: 'r',
          recipe: 'ext/watch',
          params: { q: 'rent' },
          ends_on: bad,
        }),
      ).rejects.toThrow('ends_on must be a date like 2026-12-31.');
    }
  });

  it('list_lookouts with an id returns the request, description, firings and last check', async () => {
    const id = await preview();
    await callAs('Claude Desktop', 'create_lookout', { draft_id: id });
    const one = (await callAs(null, 'list_lookouts', { id })) as {
      lookout: { request: string };
      description: string;
      firings: unknown[];
      check: unknown;
    };
    expect(one.lookout.request).toBe('tell me when the landlord answers');
    expect(one.description).toBe(
      'Watches rent. Checks every 30 minutes. Tells you once, quietly on Home.',
    );
    expect(one.firings).toEqual([]);
    expect(one.check).toEqual({
      lastAt: null,
      result: null,
      lastOutcome: null,
      nextAt: null,
    });
  });

  it('list_lookouts on a device that does not check says where it is checked, in words', async () => {
    const id = await preview();
    await callAs('Claude Desktop', 'create_lookout', { draft_id: id });
    const follower = createCoreOps({
      readOnly: () => true,
      forward: async () => {
        throw new Error('list and get never forward');
      },
      masterName: () => 'Desktop',
    });
    registerLookoutOps(
      follower,
      createLookoutsService({
        store: createLookoutStoreClient({ _conn: db }, { now: () => now }),
        blocks: createBlockRegistry(),
        headsUp: createHeadsUp({
          attention,
          showDesktop: jest.fn(),
          emit: () => undefined,
          now: () => now,
        }),
        attention,
        now: () => now,
        checksOn: () => 'Desktop',
      }),
    );
    const onFollower = buildBuiltinTools({
      query: {} as Query,
      coreOps: follower,
    });
    const one = (await tool('list_lookouts', onFollower).call({ id })) as {
      check: unknown;
      checked: string;
    };
    expect(one.check).toEqual({ onDevice: 'Desktop' });
    expect(one.checked).toBe('Checked on Desktop.');
  });

  it('list_lookouts for an unknown id says so', async () => {
    await expect(callAs(null, 'list_lookouts', { id: 'nope' })).rejects.toThrow(
      'There is no such lookout.',
    );
  });

  it('manage_lookout pauses and resumes', async () => {
    const id = await preview();
    await callAs('Claude Desktop', 'create_lookout', { draft_id: id });
    await expect(
      callAs(null, 'manage_lookout', { id, action: 'pause' }),
    ).resolves.toMatchObject({ id, state: 'paused' });
    await expect(
      callAs(null, 'manage_lookout', { id, action: 'resume' }),
    ).resolves.toMatchObject({ id, state: 'active' });
  });

  it('manage_lookout with an unknown action is refused in words', async () => {
    await expect(
      callAs(null, 'manage_lookout', { id: 'x', action: 'explode' }),
    ).rejects.toThrow('The action must be pause, resume, stop or delete.');
  });

  it('create_lookout with an expired or unknown draft is refused in a sentence', async () => {
    await expect(
      callAs(null, 'create_lookout', { draft_id: 'gone' }),
    ).rejects.toThrow('This preview has expired. Preview it again.');
    await expect(
      callAs(null, 'create_lookout', { draft_id: 42 }),
    ).rejects.toThrow('The draft_id must be the id you were given.');
  });

  it('a long or multi-line refusal reaches the caller as one line of at most 300 characters; a thrown non-error gets the generic sentence', async () => {
    const odd = createCoreOps({
      readOnly: () => false,
      forward: async () => {
        throw new Error('never');
      },
      masterName: () => null,
    });
    odd.handle('lookouts.get', async (args) => {
      if ((args as { id: string }).id === 'text')
        // eslint-disable-next-line no-throw-literal
        throw 'boom';
      throw new Error(`first line\n    at stack ${'y'.repeat(400)}`);
    });
    const list = tool(
      'list_lookouts',
      buildBuiltinTools({ query: {} as Query, coreOps: odd }),
    );
    const message = await list.call({ id: 'long' }).then(
      () => '',
      (e: Error) => e.message,
    );
    expect(message.startsWith('first line at stack yyy')).toBe(true);
    expect(Array.from(message)).toHaveLength(300);
    await expect(list.call({ id: 'text' })).rejects.toThrow(
      'That did not work. Try again.',
    );
  });
});
