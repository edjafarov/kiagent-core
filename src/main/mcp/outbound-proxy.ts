/**
 * Outbound backend for the stdio sibling process (spec §4): the sibling has
 * a read-only corpus connection and no senders/secret, so draft ops are
 * forwarded to the RUNNING app's loopback server (/outbox/api). If the app
 * isn't running the tools explain that instead of failing mysteriously —
 * draft creation fundamentally needs the app (confirm pages + senders live
 * there).
 */
import { PORT_CANDIDATES, createAppClient } from './app-port';
import type { OutboundToolOp } from '../outbound/ops';
import type { CalendarToolApi } from '../calendar-out/service';
import type { OutboundToolApi } from '../outbound/service';

/** An op may wait on Gmail/Outlook (a send's deadline is 60 s). */
const OP_TIMEOUT_MS = 90_000;

export function createOutboundProxy(
  fetchFn: typeof fetch = fetch,
  ports: readonly number[] = PORT_CANDIDATES,
  opTimeoutMs = OP_TIMEOUT_MS,
): OutboundToolApi & CalendarToolApi {
  const app = createAppClient({
    path: '/outbox/api',
    pong: 'kiagent-outbox',
    notRunning:
      'The KIAgent app is not running — outbound drafting needs the app ' +
      'open. Start KIAgent and try again.',
    // The app got the request and is still working on it: sending it again
    // could create a second draft or reschedule a batch.
    timedOut:
      'KIAgent did not answer in time; the action may still complete — ' +
      'call list_outbox to see where it stands before trying again.',
    timeoutMs: opTimeoutMs,
    fetchFn,
    ports,
  });

  // `op: OutboundToolOp` (not `string`) is what keeps this client's
  // forwards below spelled the way the route dispatcher reads them — the
  // shared list in ops.ts is the referee for both.
  const call = (op: OutboundToolOp, args: unknown): Promise<unknown> =>
    app.call({ op, args });

  return {
    draftReply: (a) => call('draftReply', a) as never,
    draftMessage: (a) => call('draftMessage', a) as never,
    listOutbox: (a) => call('listOutbox', a) as never,
    sendDraft: (a) => call('sendDraft', a) as never,
    reviseDraft: (a) => call('reviseDraft', a) as never,
    discardDraft: (a) => call('discardDraft', a) as never,
    scheduleDrafts: (a) => call('scheduleDrafts', a) as never,
    listCalendars: (a) => call('listCalendars', a) as never,
    findFreeTime: (a) => call('findFreeTime', a) as never,
    draftEvent: (a) => call('draftEvent', a) as never,
  };
}
