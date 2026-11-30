import { format } from 'node:util';
import type log from 'electron-log';
import type { LogLevel } from '@shared/contracts';
import type { LogSink } from '../core/engine/engine';

export type UpdaterLogger = Pick<
  typeof log,
  'debug' | 'info' | 'warn' | 'error'
>;

/** Keep electron-log's usual output and also feed the viewer and bug-report export. */
export function createUpdaterLogger(
  native: UpdaterLogger,
  sink: LogSink,
): UpdaterLogger {
  function write(level: LogLevel | 'debug', args: unknown[]): void {
    native[level](...args);
    // Download URLs can contain temporary credentials in their query or userinfo.
    const message = format(...args).replace(
      /https?:\/\/[^\s"'<>]+/gi,
      (raw) => {
        try {
          const url = new URL(raw);
          return url.origin + url.pathname;
        } catch {
          return '[update URL]';
        }
      },
    );
    sink.log('updater', level === 'debug' ? 'info' : level, message);
  }
  return {
    debug: (...args) => write('debug', args),
    info: (...args) => write('info', args),
    warn: (...args) => write('warn', args),
    error: (...args) => write('error', args),
  };
}
