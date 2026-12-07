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
