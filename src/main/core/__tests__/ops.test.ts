import type {
  ForwardRequestWire,
  ForwardResultWire,
} from '../../../shared/contracts';
import { createCoreOps, type CoreOps } from '../ops';

/** A leader and a follower joined by a function standing in for `sync.forward`. */
function pair(
  opts: { leaderReachable?: boolean; masterName?: string | null } = {},
) {
  const leader = createCoreOps({
    readOnly: () => false,
    forward: async () => {
      throw new Error('the leader never forwards');
    },
    masterName: () => null,
  });
  const follower: CoreOps = createCoreOps({
    readOnly: () => true,
    masterName: () => opts.masterName ?? null,
    forward: async (req: ForwardRequestWire): Promise<ForwardResultWire> => {
      if (opts.leaderReachable === false)
        return { ok: false, code: 'no-master', message: 'none' };
      if (req.kind !== 'core' || req.name !== 'core:op')
        throw new Error(`unexpected ${req.kind} ${req.name}`);
      try {
        return { ok: true, value: await leader.runForwarded(req.payload) };
      } catch (e) {
        return { ok: false, code: 'handler', message: (e as Error).message };
      }
    },
  });
  return { leader, follower };
}

it("a follower's op runs on the leader with the caller's client and transport", async () => {
  const { leader, follower } = pair();
  const seen: unknown[] = [];
  leader.handle('headsup.add', async (args, ctx) => {
    seen.push({ args, client: ctx.client, transport: ctx.transport });
    return { done: true };
  });
  const out = await follower.run(
    'headsup.add',
    { title: 'x' },
    { client: 'Claude Desktop', transport: 'remote' },
  );
  expect(out).toEqual({ done: true });
  expect(seen).toEqual([
    {
      args: { title: 'x' },
      client: 'Claude Desktop',
      transport: 'remote',
    },
  ]);
});

it('the opId reaches the handler unchanged', async () => {
  const { leader, follower } = pair();
  const leaderIds: string[] = [];
  leader.handle('lookouts.create', async (_a, ctx) => {
    leaderIds.push(ctx.opId);
  });
  const sent: string[] = [];
  const spy = createCoreOps({
    readOnly: () => true,
    masterName: () => null,
    forward: async (req) => {
      sent.push((req.payload as { opId: string }).opId);
      return { ok: true, value: await leader.runForwarded(req.payload) };
    },
  });
  await spy.run('lookouts.create', {}, { client: null, transport: 'app' });
  await follower.run('lookouts.create', {}, { client: null, transport: 'app' });
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatch(/^[0-9a-f-]{36}$/);
  expect(leaderIds[0]).toBe(sent[0]);
  expect(leaderIds[1]).not.toBe(leaderIds[0]);
});

it('with no leader the call fails and says the leader is not reachable', async () => {
  const named = pair({ leaderReachable: false, masterName: 'Work Mac' });
  await expect(
    named.follower.run(
      'lookouts.manage',
      {},
      { client: null, transport: 'app' },
    ),
  ).rejects.toThrow("Can't do this yet: Work Mac is not reachable.");
  const unnamed = pair({ leaderReachable: false });
  await expect(
    unnamed.follower.run(
      'lookouts.manage',
      {},
      { client: null, transport: 'app' },
    ),
  ).rejects.toThrow("Can't do this yet: the leading device is not reachable.");
});

it("a handler's error message survives the trip", async () => {
  const { leader, follower } = pair();
  leader.handle('lookouts.preview', async () => {
    throw new Error('too many lookouts');
  });
  await expect(
    follower.run('lookouts.preview', {}, { client: null, transport: 'local' }),
  ).rejects.toThrow('too many lookouts');
});

it('an unknown op is refused on the leader', async () => {
  const { leader } = pair();
  await expect(
    leader.runForwarded({
      op: 'nope.nothing',
      args: {},
      opId: 'a',
      client: null,
      transport: 'app',
    }),
  ).rejects.toThrow(/unknown/i);
  await expect(leader.runForwarded('garbage')).rejects.toThrow(/core:op/);
  await expect(
    leader.runForwarded({
      op: 'headsup.add',
      args: {},
      client: null,
      transport: 'app',
    }),
  ).rejects.toThrow(/core:op/);
});

it('an op with no handler on the leader says so', async () => {
  const { follower } = pair();
  await expect(
    follower.run('headsup.add', {}, { client: null, transport: 'app' }),
  ).rejects.toThrow(/headsup\.add/);
});

it('a missing handler answers in words', async () => {
  const { leader } = pair();
  await expect(
    leader.run('lookouts.catalog', {}, { client: null, transport: 'app' }),
  ).rejects.toThrow('KIAgent cannot do "lookouts.catalog" yet on this device.');
});

it("a 'here' op runs on a follower without forwarding", async () => {
  const { follower } = pair({ leaderReachable: false });
  follower.handle(
    'lookouts.list',
    async (_a, ctx) => ({ ranHere: true, client: ctx.client }),
    { where: 'here' },
  );
  await expect(
    follower.run('lookouts.list', {}, { client: 'Cursor', transport: 'local' }),
  ).resolves.toEqual({ ranHere: true, client: 'Cursor' });
});

it("a 'here' op arriving as a forward is refused", async () => {
  const { leader } = pair();
  const calls: string[] = [];
  leader.handle(
    'lookouts.get',
    async () => {
      calls.push('ran');
      return {};
    },
    { where: 'here' },
  );
  await expect(
    leader.runForwarded({
      op: 'lookouts.get',
      args: {},
      opId: 'x1',
      client: null,
      transport: 'app',
    }),
  ).rejects.toThrow('lookouts.get');
  expect(calls).toEqual([]);
  // A local run on the leader still serves it.
  await leader.run('lookouts.get', {}, { client: null, transport: 'app' });
  expect(calls).toEqual(['ran']);
});

it('the same opId run twice at once on the leader calls the handler once and both callers get its answer', async () => {
  const { leader } = pair();
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  leader.handle('headsup.add', async () => {
    calls += 1;
    await gate;
    return { delivered: 'notified' };
  });
  const req = {
    op: 'headsup.add',
    args: {},
    opId: 'same-id',
    client: null,
    transport: 'app',
  };
  const a = leader.runForwarded(req);
  const b = leader.runForwarded(req);
  release();
  expect(await a).toEqual({ delivered: 'notified' });
  expect(await b).toEqual({ delivered: 'notified' });
  expect(calls).toBe(1);
});

it('a rejected run is forgotten, so the same opId can be tried again', async () => {
  const { leader } = pair();
  let calls = 0;
  leader.handle('headsup.add', async () => {
    calls += 1;
    if (calls === 1) throw new Error('first try fails');
    return { ok: calls };
  });
  const req = {
    op: 'headsup.add',
    args: {},
    opId: 'retry-id',
    client: null,
    transport: 'app',
  };
  await expect(leader.runForwarded(req)).rejects.toThrow('first try fails');
  await expect(leader.runForwarded(req)).resolves.toEqual({ ok: 2 });
});

it('at most 200 answers are remembered and one still in flight is never dropped', async () => {
  const { leader } = pair();
  let slowCalls = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  leader.handle('headsup.add', async (_a, ctx) => {
    if (ctx.opId === 'slow') {
      slowCalls += 1;
      await gate;
    }
    return { id: ctx.opId };
  });
  const send = (opId: string) =>
    leader.runForwarded({
      op: 'headsup.add',
      args: {},
      opId,
      client: null,
      transport: 'app',
    });
  const slow = send('slow');
  for (let i = 0; i < 250; i += 1) await send(`fast-${i}`);
  const again = send('slow');
  release();
  await slow;
  await again;
  expect(slowCalls).toBe(1);
});

it("a 'here' op is not remembered by opId", async () => {
  const { leader } = pair();
  let calls = 0;
  leader.handle(
    'lookouts.list',
    async () => {
      calls += 1;
      return {};
    },
    { where: 'here' },
  );
  await leader.run('lookouts.list', {}, { client: null, transport: 'app' });
  await leader.run('lookouts.list', {}, { client: null, transport: 'app' });
  expect(calls).toBe(2);
});
