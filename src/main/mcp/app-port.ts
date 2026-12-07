/**
 * How the stdio sibling finds the running app: it POSTs a `ping` to each
 * candidate loopback port and takes the first that answers with the expected
 * pong. Shared by the outbound proxy and the core-operations proxy.
 */
import { PORT_CANDIDATES } from '../core/mcp/server';

export type ApiResponse =
  | { ok: true; result: unknown }
  | { ok: false; error: string; logMessage?: string };

// A DOMException, not always an Error in this realm: match by name.
export const timedOut = (e: unknown): boolean =>
  ['TimeoutError', 'AbortError'].includes((e as { name?: string })?.name ?? '');

export { PORT_CANDIDATES };

export async function probeAppPort(
  fetchFn: typeof fetch,
  ports: readonly number[],
  route: { path: string; pong: string; notRunning: string },
): Promise<number> {
  for (const port of ports) {
    try {
      const res = await fetchFn(`http://127.0.0.1:${port}${route.path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ op: 'ping' }),
        signal: AbortSignal.timeout(1000),
      });
      const parsed = (await res.json()) as ApiResponse;
      if (
        parsed.ok &&
        (parsed.result as { pong?: string })?.pong === route.pong
      ) {
        return port;
      }
    } catch {
      /* next candidate */
    }
  }
  throw new Error(route.notRunning);
}
