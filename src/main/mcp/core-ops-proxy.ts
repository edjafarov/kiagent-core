/**
 * Core operations for the stdio sibling process: it has no runtime, so an
 * operation is forwarded to the RUNNING app's loopback server (`POST
 * /core/op`) and runs there as a local caller. If the app is not running the
 * call says so.
 */
import type { CoreOps } from '../core/ops';
import { PORT_CANDIDATES, createAppClient } from './app-port';

/** An op may wait on the leading device. */
const OP_TIMEOUT_MS = 30_000;

export function createCoreOpsProxy(
  fetchFn: typeof fetch = fetch,
  ports: readonly number[] = PORT_CANDIDATES,
  opTimeoutMs = OP_TIMEOUT_MS,
): Pick<CoreOps, 'run'> {
  const app = createAppClient({
    path: '/core/op',
    pong: 'kiagent-core-ops',
    notRunning:
      'The KIAgent app is not running — this needs the app open. Start KIAgent and try again.',
    timedOut: 'KIAgent did not answer in time; the action may still complete.',
    timeoutMs: opTimeoutMs,
    fetchFn,
    ports,
  });
  return {
    run: (op, args, caller) => app.call({ op, args, client: caller.client }),
  };
}
