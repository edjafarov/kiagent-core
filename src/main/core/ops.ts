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
  'lookouts.preview',
  'lookouts.create',
  'lookouts.manage',
] as const;

export type CoreOpName = (typeof OP_NAMES)[number];

export const isCoreOpName = (op: unknown): op is CoreOpName =>
  typeof op === 'string' && (OP_NAMES as readonly string[]).includes(op);

const TRANSPORTS: readonly string[] = ['local', 'remote', 'agent', 'app'];

export interface CoreOpCaller {
  client: string | null;
  transport: McpTransport | 'app';
}

export interface CoreOpRequest {
  op: CoreOpName;
  args: unknown;
  opId: string;
  client: string | null;
  transport: McpTransport | 'app';
}

export type CoreOpHandler = (
  args: unknown,
  ctx: CoreOpCaller & { opId: string },
) => Promise<unknown>;

export interface CoreOps {
  handle(op: CoreOpName, fn: CoreOpHandler): void;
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
    TRANSPORTS.includes(o.transport)
  );
};

export function createCoreOps(d: {
  readOnly(): boolean;
  forward(req: ForwardRequestWire): Promise<ForwardResultWire>;
  masterName(): string | null;
}): CoreOps {
  const handlers = new Map<CoreOpName, CoreOpHandler>();

  const runHere = (req: CoreOpRequest): Promise<unknown> => {
    const fn = handlers.get(req.op);
    if (!fn) return Promise.reject(new Error(`${req.op} has no handler here`));
    return fn(req.args, {
      client: req.client,
      transport: req.transport,
      opId: req.opId,
    });
  };

  return {
    handle(op, fn) {
      handlers.set(op, fn);
    },
    async run(op, args, caller) {
      const req: CoreOpRequest = {
        op,
        args,
        opId: randomUUID(),
        client: caller.client,
        transport: caller.transport,
      };
      if (!d.readOnly()) return runHere(req);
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
      return runHere(req);
    },
  };
}
