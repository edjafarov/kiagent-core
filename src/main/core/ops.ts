/** Core operations a follower asks the leading device to perform, with who
 *  asked (the MCP client's name and transport). Later features register
 *  handlers by name; the leader runs them, a follower forwards them as the
 *  one core verb `core:op`. */
import { randomUUID } from 'node:crypto';

import type {
  ForwardRequestWire,
  ForwardResultWire,
} from '../../shared/contracts';
import type { McpTransport } from './mcp/transport-context';

const OP_NAMES = [
  'headsup.add',
  'headsup.clients',
  'lookouts.preview',
  'lookouts.create',
  'lookouts.manage',
  'lookouts.catalog',
  'lookouts.list',
  'lookouts.get',
] as const;

export type CoreOpName = (typeof OP_NAMES)[number];

export const isCoreOpName = (op: unknown): op is CoreOpName =>
  typeof op === 'string' && (OP_NAMES as readonly string[]).includes(op);

/** Answers kept for repeated deliveries; one still in flight is never dropped. */
const REMEMBERED_OPS = 200;

const TRANSPORTS: readonly string[] = ['local', 'remote', 'agent', 'app'];

/** Which extension is asking, when one is. Trusted: only the platform's
 *  `host.lookouts` surface sets it (from its own record of the extension), and
 *  nothing that reads a request from outside (the MCP tools, the app channels,
 *  the loopback route) ever copies it from its input. `all` is true for an
 *  extension that ships with the app. */
export interface CoreOpExt {
  id: string;
  all: boolean;
}

export interface CoreOpCaller {
  client: string | null;
  transport: McpTransport | 'app';
  ext?: CoreOpExt;
}

export interface CoreOpRequest {
  op: CoreOpName;
  args: unknown;
  opId: string;
  client: string | null;
  transport: McpTransport | 'app';
  ext?: CoreOpExt;
}

export type CoreOpHandler = (
  args: unknown,
  ctx: CoreOpCaller & { opId: string },
) => Promise<unknown>;

/** Where an op runs: `'leader'` (the default) on the leading device, a
 *  read-only device forwarding it; `'here'` always on the device that was
 *  asked, never forwarded and never accepted as a forward. */
export type CoreOpWhere = 'leader' | 'here';

export interface CoreOps {
  handle(
    op: CoreOpName,
    fn: CoreOpHandler,
    opts?: { where?: CoreOpWhere },
  ): void;
  /** Makes the opId (uuid). */
  run(op: CoreOpName, args: unknown, caller: CoreOpCaller): Promise<unknown>;
  /** Leader side; validates the shape of what a follower sent. */
  runForwarded(req: unknown): Promise<unknown>;
}

const isRequest = (r: unknown): r is CoreOpRequest => {
  if (typeof r !== 'object' || r === null) return false;
  const o = r as Record<string, unknown>;
  return (
    typeof o.op === 'string' &&
    typeof o.opId === 'string' &&
    o.opId.length > 0 &&
    (o.client === null || typeof o.client === 'string') &&
    typeof o.transport === 'string' &&
    TRANSPORTS.includes(o.transport) &&
    (o.ext === undefined ||
      (typeof o.ext === 'object' &&
        o.ext !== null &&
        typeof (o.ext as Record<string, unknown>).id === 'string' &&
        typeof (o.ext as Record<string, unknown>).all === 'boolean'))
  );
};

export function createCoreOps(d: {
  readOnly(): boolean;
  forward(req: ForwardRequestWire): Promise<ForwardResultWire>;
  masterName(): string | null;
}): CoreOps {
  const handlers = new Map<
    CoreOpName,
    { fn: CoreOpHandler; where: CoreOpWhere }
  >();
  /** Answers already given or being worked out for 'leader' ops, so a
   *  delivery repeated with the same opId (even at the same moment) is
   *  answered by the first one and takes effect once. */
  const answers = new Map<
    string,
    { answer: Promise<unknown>; settled: boolean }
  >();

  const missing = (op: string) =>
    new Error(`KIAgent cannot do "${op}" yet on this device.`);

  const invoke = (
    h: { fn: CoreOpHandler },
    req: CoreOpRequest,
  ): Promise<unknown> =>
    h.fn(req.args, {
      client: req.client,
      transport: req.transport,
      ...(req.ext ? { ext: { id: req.ext.id, all: req.ext.all } } : {}),
      opId: req.opId,
    });

  const evict = (): void => {
    for (const [id, entry] of answers) {
      if (answers.size <= REMEMBERED_OPS) return;
      if (entry.settled) answers.delete(id);
    }
  };

  /** Runs on this device, as the leader or for a 'here' op. */
  const runHere = (req: CoreOpRequest): Promise<unknown> => {
    const h = handlers.get(req.op);
    if (!h) return Promise.reject(missing(req.op));
    if (h.where === 'here') return invoke(h, req);
    const earlier = answers.get(req.opId);
    if (earlier) return earlier.answer;
    const entry = { answer: invoke(h, req), settled: false };
    answers.set(req.opId, entry);
    entry.answer.then(
      () => {
        entry.settled = true;
      },
      () => {
        // A refused or failed run is judged afresh when retried.
        if (answers.get(req.opId) === entry) answers.delete(req.opId);
      },
    );
    evict();
    return entry.answer;
  };

  return {
    handle(op, fn, opts) {
      handlers.set(op, { fn, where: opts?.where ?? 'leader' });
    },
    async run(op, args, caller) {
      const req: CoreOpRequest = {
        op,
        args,
        opId: randomUUID(),
        client: caller.client,
        transport: caller.transport,
        ...(caller.ext ? { ext: caller.ext } : {}),
      };
      if (!d.readOnly() || handlers.get(op)?.where === 'here')
        return runHere(req);
      const r = await d.forward({
        kind: 'core',
        name: 'core:op',
        payload: req,
      });
      if (r.ok) return r.value;
      if (r.code === 'no-master')
        throw new Error(
          `Can't do this yet: ${d.masterName() ?? 'the leading device'} is not reachable.`,
        );
      throw new Error(r.message);
    },
    async runForwarded(req) {
      if (!isRequest(req))
        throw new Error('core:op needs { op, args, opId, client, transport }');
      if (!(OP_NAMES as readonly string[]).includes(req.op))
        throw new Error(`unknown core operation: ${String(req.op)}`);
      if (handlers.get(req.op)?.where === 'here')
        throw new Error(
          `${req.op} runs on the device it was asked on and is not forwarded.`,
        );
      return runHere(req);
    },
  };
}
