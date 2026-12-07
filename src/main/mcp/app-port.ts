/**
 * How the stdio sibling finds the running app: it POSTs a `ping` to each
 * candidate loopback port and takes the first that answers with the expected
 * pong. `createAppClient` adds the cached port, the post, the timeout and
 * one re-probe; the outbound proxy and the core-operations proxy sit on it.
 */
import { withLogMessage } from '../core/mcp/log-safe';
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

export interface AppClient {
  /** Posts `body` to the app's route and returns the answer's result. */
  call(body: unknown): Promise<unknown>;
}

export function createAppClient(d: {
  path: string;
  pong: string;
  notRunning: string;
  /** Said when the app got the request and did not answer in time. The call
   *  is never repeated after that: it may still be running. */
  timedOut: string;
  timeoutMs: number;
  fetchFn?: typeof fetch;
  ports?: readonly number[];
}): AppClient {
  const fetchFn = d.fetchFn ?? fetch;
  const ports = d.ports ?? PORT_CANDIDATES;
  let cachedPort: number | null = null;

  const probe = (): Promise<number> =>
    probeAppPort(fetchFn, ports, {
      path: d.path,
      pong: d.pong,
      notRunning: d.notRunning,
    });

  const post = async (port: number, body: unknown): Promise<ApiResponse> => {
    const res = await fetchFn(`http://127.0.0.1:${port}${d.path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(d.timeoutMs),
    });
    return (await res.json()) as ApiResponse;
  };

  return {
    async call(body) {
      if (cachedPort === null) cachedPort = await probe();
      let response: ApiResponse;
      try {
        response = await post(cachedPort, body);
      } catch (e) {
        // The app got the request and may still be working on it: sending
        // it again could do it twice.
        if (timedOut(e)) throw new Error(d.timedOut);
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
