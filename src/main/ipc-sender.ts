import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const SENDER_VALIDATED_CHANNELS = new Set([
  'attention:list',
  'attention:act',
  // A lookout watches the person's memory and tells them; the mute list
  // decides which AI apps may notify. Only the app's own renderer.
  'lookouts:catalog',
  'lookouts:list',
  'lookouts:get',
  'lookouts:preview',
  'lookouts:create',
  'lookouts:manage',
  'headsup:clients',
  'headsup:mute',
  'logs:report-error',
  // B1 backstop only: `ext:invoke` is registered in main.ts through
  // `createExtInvokeHandler` directly, NOT through `guardIpcHandler`, so
  // this entry is normally inert in production (see main.ts's registration
  // loop). It exists so that if a future refactor ever drops that ternary
  // and lets `ext:invoke` fall through to `guardIpcHandler` like every
  // other channel, an untrusted sender is still rejected here instead of
  // silently reaching `handlers['ext:invoke']` (itself hardened to be
  // inert — see main.ts).
  'ext:invoke',
  // The in-app review's Send carries no signed token (Airy §9): only the
  // app's own renderer may name a draft to send.
  'outbox:send',
  'outbox:reopen',
  // A schedule is a confirm whose send comes later.
  'outbox:schedule',
  // A file the user picks is read off disk and attached with no path rule.
  'outbox:add-files',
  'outbox:remove-files',
  // An event confirm creates a real calendar entry (and sends invites).
  'calendar-out:confirm',
  'calendar-out:confirm-all',
  'calendar-out:retry',
  'calendar-out:discard',
  'calendar-out:restore',
  // A change to an event with guests makes the provider email them.
  'calendar-out:update-event',
]);

export function guardIpcHandler<Req, Res>(
  channel: string,
  handler: (request: Req) => Res,
  isTrustedSender: (event: unknown) => boolean,
): (event: unknown, request: Req) => Res {
  return (event, request) => {
    if (SENDER_VALIDATED_CHANNELS.has(channel) && !isTrustedSender(event))
      throw new Error('untrusted renderer');
    return handler(request);
  };
}

export interface BrowserWindowLike {
  isDestroyed(): boolean;
  webContents: { getURL(): string; mainFrame?: unknown };
}

export function expectedRendererUrl(app: {
  isPackaged?: boolean;
  getAppPath(): string;
}): string {
  if (process.env.NODE_ENV === 'development') {
    return new URL(`http://localhost:${process.env.PORT || '1212'}/index.html`)
      .href;
  }
  return pathToFileURL(
    path.join(app.getAppPath(), 'dist', 'renderer', 'index.html'),
  ).href;
}

export function createTrustedRendererPredicate(deps: {
  app: { isPackaged?: boolean; getAppPath(): string };
  BrowserWindow: { getAllWindows(): BrowserWindowLike[] };
}): (event: unknown) => boolean {
  return (event: unknown): boolean => {
    const e = event as {
      sender?: BrowserWindowLike['webContents'];
      senderFrame?: unknown;
    };
    if (!e.sender || !e.senderFrame) return false;
    const expected = expectedRendererUrl(deps.app);
    const matches = deps.BrowserWindow.getAllWindows().filter((win) => {
      if (win.isDestroyed()) return false;
      return win.webContents.getURL() === expected;
    });
    if (matches.length !== 1) return false;
    const sender = matches[0].webContents;
    return e.sender === sender && e.senderFrame === sender.mainFrame;
  };
}
