/**
 * Core operations for the stdio sibling process: it has no runtime, so an
 * operation is forwarded to the RUNNING app's loopback server (`POST
 * /core/op`) and runs there as a local caller. If the app is not running the
 * call says so.
 */
import type { CoreOps } from '../core/ops';
import { withLogMessage } from '../core/mcp/log-safe';
import {
  PORT_CANDIDATES,
  probeAppPort,
  timedOut,
  type ApiResponse,
} from './app-port';

/** An op may wait on the leading device. */
const OP_TIMEOUT_MS = 30_000;

export function createCoreOpsProxy(
  fetchFn: typeof fetch = fetch,
  ports: readonly number[] = PORT_CANDIDATES,
  opTimeoutMs = OP_TIMEOUT_MS,
): Pick<CoreOps, 'run'> {
  let cachedPort: number | null = null;

  const probe = (): Promise<number> =>
    probeAppPort(fetchFn, ports, {
      path: '/core/op',
      pong: 'kiagent-core-ops',
      notRunning:
        'The KIAgent app is not running — this needs the app open. Start KIAgent and try again.',
    });

  const post = async (port: number, body: unknown): Promise<ApiResponse> => {
    const res = await fetchFn(`http://127.0.0.1:${port}/core/op`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(opTimeoutMs),
    });
    return (await res.json()) as ApiResponse;
  };

  return {
    async run(op, args, caller) {
      const body = { op, args, client: caller.client };
      if (cachedPort === null) cachedPort = await probe();
      let response: ApiResponse;
      try {
        response = await post(cachedPort, body);
      } catch (e) {
        // The app got the request and may still be working on it: sending
        // it again could do it twice.
        if (timedOut(e))
          throw new Error(
            'KIAgent did not answer in time; the action may still complete.',
          );
        // The app may have restarted onto another candidate port — once.
        cachedPort = await probe();
        response = await post(cachedPort, body);
      }
      if (!response.ok) {
        const err = new Error(response.error);
        throw response.logMessage
          ? withLogMessage(err, response.logMessage)
          : err;
      }
      return response.result;
    },
  };
}
