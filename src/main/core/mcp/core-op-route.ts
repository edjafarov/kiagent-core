/**
 * `POST /core/op` on the loopback MCP server: how the stdio sibling process
 * (which has no runtime) runs a core operation in the app. It sits behind the
 * server's one loopback Host/Origin check, like `/outbox/api`, and is never
 * served on the remote transport. The caller's transport is always 'local'
 * here; only the client's name is taken from the body.
 */
import type http from 'http';

import {
  BodyTooLargeError,
  readJsonBody,
  sendJson,
} from '../../outbound/routes';
import { isCoreOpName, type CoreOps } from '../ops';
import { logMessageOf } from './log-safe';

export function createCoreOpRoute(coreOps: Pick<CoreOps, 'run'>): {
  handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean>;
} {
  return {
    async handle(req, res) {
      if (req.method !== 'POST') return false;
      try {
        const body = (await readJsonBody(req)) as {
          op?: unknown;
          args?: unknown;
          client?: unknown;
        } | null;
        const op = body?.op;
        if (op === 'ping') {
          sendJson(res, { ok: true, result: { pong: 'kiagent-core-ops' } });
        } else if (!isCoreOpName(op)) {
          sendJson(res, {
            ok: false,
            error: `unknown core operation '${String(op)}'`,
          });
        } else {
          const result = await coreOps.run(op, body?.args, {
            client: typeof body?.client === 'string' ? body.client : null,
            transport: 'local',
          });
          sendJson(res, { ok: true, result });
        }
      } catch (err) {
        if (err instanceof BodyTooLargeError) {
          sendJson(res, { ok: false, error: err.message }, 413);
          req.destroy();
        } else {
          const error = err instanceof Error ? err.message : String(err);
          const logMessage = logMessageOf(err);
          sendJson(res, {
            ok: false,
            error,
            ...(logMessage !== error ? { logMessage } : {}),
          });
        }
      }
      return true;
    },
  };
}
