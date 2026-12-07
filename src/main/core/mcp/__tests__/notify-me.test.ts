import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import type { ForwardResultWire, Query } from '@shared/contracts';

import { createHeadsUp } from '../../../attention/heads-up';
import { createHeadsUpLimits } from '../../../attention/heads-up-limits';
import {
  createAttentionService,
  type AttentionService,
} from '../../../attention/service';
import { openDb, type AppDb } from '../../../db/app-db';
import { createCoreOps, type CoreOps } from '../../ops';
import {
  createDbUserPrefsStore,
  createPrefs,
  type CorePrefs,
} from '../../prefs';
import { registerHeadsUpOp } from '../tools/notify-me';
import { buildBuiltinTools } from '../tools';
import { runWithClient, runWithTransport } from '../transport-context';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const T0 = 1_800_000_000_000;

describe('notify_me', () => {
  let dir: string;
  let db: AppDb;
  let attention: AttentionService;
  let prefs: CorePrefs;
  let clock: number;
  const shown: Array<{ title: string; body: string }> = [];

  const leaderOps = (): CoreOps =>
    createCoreOps({
      readOnly: () => false,
      forward: async () => {
        throw new Error('the leader never forwards');
      },
      masterName: () => null,
    });

  let leader: CoreOps;
  let limits: ReturnType<typeof createHeadsUpLimits>;

  const toolOn = (ops: CoreOps) => {
    const tool = buildBuiltinTools(
      {} as Query,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { coreOps: ops },
    ).find((t) => t.name === 'notify_me');
    if (!tool) throw new Error('notify_me is not offered');
    return tool;
  };
  const notifyAs = (
    client: string | null,
    args: Record<string, unknown> = { title: 'Build finished' },
    ops: CoreOps = leader,
  ): Promise<unknown> => runWithClient(client, () => toolOn(ops).call(args));

  beforeEach(async () => {
    shown.length = 0;
    clock = T0;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notify-me-'));
    db = await openDb(path.join(dir, 'test.db'));
    attention = createAttentionService({
      db,
      onChanged: jest.fn(),
      policy: { views: ['home'], paramKeys: [] },
    });
    prefs = createPrefs(
      path.join(dir, 'prefs'),
      createDbUserPrefsStore(db, () => true),
    );
    await prefs.ready;
    await prefs.attachUser(createDbUserPrefsStore(db, () => true));
    const headsUp = createHeadsUp({
      attention,
      showDesktop: (n) => shown.push(n),
      emit: () => undefined,
      now: () => clock,
    });
    limits = createHeadsUpLimits({ now: () => clock });
    leader = leaderOps();
    registerHeadsUpOp({
      coreOps: leader,
      headsUp,
      limits,
      prefs,
      now: () => clock,
    });
  });

  afterEach(async () => {
    await attention.dispose();
    await db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('adds an item from the calling client and notifies', async () => {
    const out = await notifyAs('Claude Code', {
      title: 'Build finished',
      body: 'All 214 tests passed',
    });
    expect(out).toEqual({ delivered: 'notified' });
    const items = await attention.list();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      producer: 'core.heads-up',
      title: 'Build finished',
      detail: 'All 214 tests passed',
      from: 'Claude Code',
      expiresAt: T0 + 7 * DAY,
    });
    expect(shown).toEqual([
      {
        title: 'Claude Code',
        body: 'Build finished — All 214 tests passed',
      },
    ]);
  });

  it('an unnamed client is shown as "An AI app"', async () => {
    await notifyAs(null);
    expect((await attention.list())[0]).toMatchObject({ from: 'An AI app' });
  });

  it('call 11 within 10 minutes fails with the seconds to wait and adds nothing', async () => {
    for (let i = 0; i < 10; i += 1) {
      await notifyAs('Claude Code', { title: `Job ${i}` });
    }
    clock = T0 + 6 * MIN;
    await expect(notifyAs('Claude Code', { title: 'Job 10' })).rejects.toThrow(
      'Too many heads-ups from this app. Try again in 240 seconds.',
    );
    expect(await attention.list()).toHaveLength(10);
    // the refused call took nothing: the first slot frees at 10 minutes
    clock = T0 + 10 * MIN;
    await expect(notifyAs('Claude Code', { title: 'Job 10' })).resolves.toEqual(
      { delivered: 'notified' },
    );
  });

  it('call 61 in a day fails', async () => {
    for (let i = 0; i < 60; i += 1) {
      clock = T0 + i * 2 * MIN;
      await notifyAs('Claude Code', { title: `Job ${i}` });
    }
    clock = T0 + 120 * MIN;
    await expect(notifyAs('Claude Code', { title: 'Job 60' })).rejects.toThrow(
      'Try again in 79200 seconds.',
    );
    expect(await attention.list()).toHaveLength(60);
  });

  it('two client names have separate limits', async () => {
    for (let i = 0; i < 10; i += 1) {
      await notifyAs('Claude Code', { title: `Job ${i}` });
    }
    await expect(notifyAs('Claude Code')).rejects.toThrow('Too many');
    await expect(notifyAs('Cursor')).resolves.toEqual({
      delivered: 'notified',
    });
  });

  it('unnamed clients share one limit', async () => {
    for (let i = 0; i < 10; i += 1) {
      await notifyAs(null, { title: `Job ${i}` });
    }
    await expect(notifyAs(null)).rejects.toThrow('Too many');
    await expect(notifyAs('Cursor')).resolves.toEqual({
      delivered: 'notified',
    });
  });

  it("a muted client's call succeeds, the item is added, nothing is notified", async () => {
    await prefs.updateCore('core.headsup', () => ({ muted: ['Cursor'] }));
    await expect(notifyAs('Cursor')).resolves.toEqual({ delivered: 'shown' });
    expect(await attention.list()).toHaveLength(1);
    expect(shown).toEqual([]);
    await expect(notifyAs('Claude Code')).resolves.toEqual({
      delivered: 'notified',
    });
  });

  it('a malformed mute list mutes nobody', async () => {
    await prefs.updateCore('core.headsup', () => ({ muted: 'Cursor' }));
    await expect(notifyAs('Cursor')).resolves.toEqual({
      delivered: 'notified',
    });
  });

  it('an 81-character title is refused and takes no limit', async () => {
    await expect(
      notifyAs('Claude Code', { title: 'x'.repeat(81) }),
    ).rejects.toThrow('The title must be 1 to 80 characters.');
    await expect(notifyAs('Claude Code', { title: '' })).rejects.toThrow(
      'The title must be 1 to 80 characters.',
    );
    expect(await attention.list()).toHaveLength(0);
    for (let i = 0; i < 10; i += 1) {
      await notifyAs('Claude Code', { title: `Job ${i}` });
    }
  });

  it('counts characters, not UTF-16 units: 80 emoji are accepted, 81 refused', async () => {
    await expect(
      notifyAs('Claude Code', { title: '\u{1F600}'.repeat(80) }),
    ).resolves.toEqual({ delivered: 'notified' });
    await expect(
      notifyAs('Claude Code', { title: '\u{1F600}'.repeat(81) }),
    ).rejects.toThrow('The title must be 1 to 80 characters.');
    await expect(
      notifyAs('Claude Code', {
        title: 'Done',
        body: '\u{1F600}'.repeat(160),
      }),
    ).resolves.toEqual({ delivered: 'notified' });
    await expect(
      notifyAs('Claude Code', {
        title: 'Done',
        body: '\u{1F600}'.repeat(161),
      }),
    ).rejects.toThrow('The body must be one line of at most 160 characters.');
  });

  it.each([
    ['a tab', 'a\tb'],
    ['a NUL', 'a\u0000b'],
    ['an escape', 'a\u001bb'],
    ['a line separator', 'a\u2028b'],
    ['a next-line control', 'a\u0085b'],
  ])('%s in the title or body is refused', async (_name, text) => {
    await expect(notifyAs('Claude Code', { title: text })).rejects.toThrow(
      'The title must be one line of plain text.',
    );
    await expect(
      notifyAs('Claude Code', { title: 'Done', body: text }),
    ).rejects.toThrow('The body must be one line of at most 160 characters.');
    expect(await attention.list()).toHaveLength(0);
  });

  it('a newline in the title says so, and a blank title is refused', async () => {
    await expect(
      notifyAs('Claude Code', { title: 'one\ntwo' }),
    ).rejects.toThrow('The title must be one line of plain text.');
    await expect(notifyAs('Claude Code', { title: '   ' })).rejects.toThrow(
      'The title must not be blank.',
    );
  });

  it('a client name longer than 60 characters is cut for the item', async () => {
    const long = '\u{1F600}'.repeat(70);
    await expect(notifyAs(long)).resolves.toEqual({ delivered: 'notified' });
    expect((await attention.list())[0]).toMatchObject({
      from: '\u{1F600}'.repeat(60),
    });
  });

  it('an item the attention service rejects fails in words, not as notified', async () => {
    await expect(
      leader.runForwarded({
        op: 'headsup.add',
        args: { title: 'Done' },
        opId: 'OP-UPPER',
        client: 'Claude Code',
        transport: 'remote',
      }),
    ).rejects.toThrow('The heads-up could not be added:');
    expect(shown).toEqual([]);
  });

  it('two simultaneous deliveries of one opId add one item, notify once and use one slot', async () => {
    for (let i = 0; i < 8; i += 1) {
      await notifyAs('Claude Code', { title: `Job ${i}` });
    }
    const req = {
      op: 'headsup.add',
      args: { title: 'Once' },
      opId: 'op-8',
      client: 'Claude Code',
      transport: 'remote',
    };
    const [a, b] = await Promise.all([
      leader.runForwarded(req),
      leader.runForwarded(req),
    ]);
    expect(a).toEqual({ delivered: 'notified' });
    expect(b).toEqual({ delivered: 'notified' });
    expect(await attention.list()).toHaveLength(9);
    expect(shown).toHaveLength(9);
    // 9 slots used, so exactly one more fits in the ten
    await expect(notifyAs('Claude Code')).resolves.toEqual({
      delivered: 'notified',
    });
    await expect(notifyAs('Claude Code')).rejects.toThrow('Too many');
  });

  it('a refused delivery is judged again on retry with the same opId', async () => {
    const req = {
      op: 'headsup.add',
      args: { title: 'Retry' },
      opId: 'op-9',
      client: 'Claude Code',
      transport: 'remote',
    };
    for (let i = 0; i < 10; i += 1) {
      await notifyAs('Claude Code', { title: `Job ${i}` });
    }
    await expect(leader.runForwarded(req)).rejects.toThrow('Too many');
    clock = T0 + 10 * MIN;
    await expect(leader.runForwarded(req)).resolves.toEqual({
      delivered: 'notified',
    });
  });

  it('a body with a newline is refused', async () => {
    await expect(
      notifyAs('Claude Code', { title: 'Done', body: 'one\ntwo' }),
    ).rejects.toThrow('The body must be one line of at most 160 characters.');
    await expect(
      notifyAs('Claude Code', { title: 'Done', body: 'y'.repeat(161) }),
    ).rejects.toThrow('The body must be one line of at most 160 characters.');
    expect(await attention.list()).toHaveLength(0);
  });

  it('records when each named client was last seen, not unnamed ones', async () => {
    await notifyAs('Claude Code');
    clock = T0 + MIN;
    await notifyAs('Cursor');
    await notifyAs(null);
    clock = T0 + 2 * MIN;
    await notifyAs('Claude Code');
    expect(limits.seen().sort((a, b) => a.name.localeCompare(b.name))).toEqual([
      { name: 'Claude Code', lastAt: T0 + 2 * MIN },
      { name: 'Cursor', lastAt: T0 + MIN },
    ]);
  });

  describe('on a follower device', () => {
    const follower = (): CoreOps =>
      createCoreOps({
        readOnly: () => true,
        masterName: () => 'Mac mini',
        forward: async (req): Promise<ForwardResultWire> => {
          try {
            return { ok: true, value: await leader.runForwarded(req.payload) };
          } catch (e) {
            return {
              ok: false,
              code: 'handler',
              message: (e as Error).message,
            };
          }
        },
      });

    it("the item is added on the leader with the follower caller's name", async () => {
      const out = await runWithTransport('remote', () =>
        notifyAs('Claude Desktop', { title: 'Report ready' }, follower()),
      );
      expect(out).toEqual({ delivered: 'notified' });
      expect((await attention.list())[0]).toMatchObject({
        title: 'Report ready',
        from: 'Claude Desktop',
      });
    });

    it('a refusal on the leader reaches the follower caller as the same sentence', async () => {
      for (let i = 0; i < 10; i += 1) {
        await notifyAs('Claude Desktop', { title: `Job ${i}` }, follower());
      }
      await expect(
        notifyAs('Claude Desktop', { title: 'Job 10' }, follower()),
      ).rejects.toThrow(
        'Too many heads-ups from this app. Try again in 600 seconds.',
      );
    });

    it('the same opId delivered twice adds one item and notifies once', async () => {
      const req = {
        op: 'headsup.add',
        args: { title: 'Once' },
        opId: 'op-7',
        client: 'Claude Desktop',
        transport: 'remote',
      };
      const first = await leader.runForwarded(req);
      const second = await leader.runForwarded(req);
      expect(second).toEqual(first);
      expect(await attention.list()).toHaveLength(1);
      expect(shown).toHaveLength(1);
    });
  });

  it('is not offered when no core operations are supplied', () => {
    expect(
      buildBuiltinTools({} as Query).find((t) => t.name === 'notify_me'),
    ).toBeUndefined();
  });

  it('describes itself with the agreed description', () => {
    expect(toolOn(leader).description).toBe(
      'Send the person one short heads-up on their phone and computer. Use it when a long job you were asked to do has ended, or when something they asked to be told about has happened. Not for progress updates.',
    );
  });
});
