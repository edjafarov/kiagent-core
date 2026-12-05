/**
 * Who may send a chat request to the ONE llama-server right now.
 *
 * llama-server answers four requests at a time out of one shared cache
 * (server.ts). Sent more, it queues them in arrival order, so a person's
 * request waited behind background work; sent four large ones plus a person's,
 * it failed the lot ("Context size has been exceeded"). Callers found out by
 * failing. This queue is in front of the server instead:
 *
 *   - Background calls: at most three at a time, so one place is always free
 *     for a person. None starts while a person's call is running or waiting.
 *   - A person's call (the interactive lane) starts at once while fewer than
 *     four calls run, and goes ahead of every waiting background call.
 *   - Waiting background calls take turns by task: the task whose last start
 *     is oldest goes first, arrival order inside a task. One feature with a
 *     long backlog (a mail import being classified) cannot keep the others
 *     out.
 *
 * The embed swap (swap-gate.ts) is asked AFTER this queue: a call waiting
 * here does not count as chat in flight, so embeddings are not kept out by a
 * backlog. No timers: every rule is evaluated when a call enters or leaves.
 */
import type { Lane } from '@shared/contracts';

import { abortError } from '../../core/abort';

/** llama-server's own slot count (it picks four with a unified cache). */
export const CHAT_SLOTS = 4;
export const BACKGROUND_CHAT_SLOTS = CHAT_SLOTS - 1;

export interface ChatQueueSnapshot {
  running: number;
  runningBackground: number;
  waiting: number;
}

export interface ChatQueue {
  /** Resolves to an idempotent release once the call may be sent. Rejects
   *  `AbortError` when `signal` fires while it waits. */
  enter(lane: Lane, task?: string, signal?: AbortSignal): Promise<() => void>;
  snapshot(): ChatQueueSnapshot;
}

interface Waiter {
  interactive: boolean;
  task: string;
  start(): void;
}

export function createChatQueue(): ChatQueue {
  const waiters: Waiter[] = [];
  let interactive = 0;
  let background = 0;
  /** A counter, not a clock: which task started longest ago. */
  let turn = 0;
  const lastTurn = new Map<string, number>();

  const nextBackground = (): number => {
    let best = -1;
    let bestTurn = Infinity;
    waiters.forEach((w, i) => {
      const t = lastTurn.get(w.task) ?? -1;
      // strictly older: the first waiter of a task keeps arrival order
      if (t < bestTurn) {
        best = i;
        bestTurn = t;
      }
    });
    return best;
  };

  const pump = (): void => {
    for (;;) {
      const person = waiters.findIndex((w) => w.interactive);
      if (person >= 0) {
        if (interactive + background >= CHAT_SLOTS) return;
        waiters.splice(person, 1)[0].start();
        continue;
      }
      if (interactive > 0 || background >= BACKGROUND_CHAT_SLOTS) return;
      const i = nextBackground();
      if (i < 0) return;
      waiters.splice(i, 1)[0].start();
    }
  };

  return {
    enter(lane, task, signal) {
      if (signal?.aborted) return Promise.reject(abortError());
      const person = lane === 'interactive';
      return new Promise<() => void>((resolve, reject) => {
        const w: Waiter = {
          interactive: person,
          task: task ?? '',
          start() {
            signal?.removeEventListener('abort', onAbort);
            if (person) interactive += 1;
            else {
              background += 1;
              turn += 1;
              lastTurn.set(w.task, turn);
            }
            let released = false;
            resolve(() => {
              if (released) return;
              released = true;
              if (person) interactive -= 1;
              else background -= 1;
              pump();
            });
          },
        };
        const onAbort = (): void => {
          const i = waiters.indexOf(w);
          if (i < 0) return;
          waiters.splice(i, 1);
          reject(abortError());
          // a person who gave up no longer holds background work back
          pump();
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        waiters.push(w);
        pump();
      });
    },
    snapshot: () => ({
      running: interactive + background,
      runningBackground: background,
      waiting: waiters.length,
    }),
  };
}
