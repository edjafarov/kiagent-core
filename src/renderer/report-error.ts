import { MAX_RENDERER_ERROR_CHARS } from '@shared/ipc';

export async function reportRendererError(
  context: string,
  reason: unknown,
): Promise<void> {
  try {
    let detail: string;
    if (reason instanceof Error) detail = reason.stack || reason.message;
    else if (reason && typeof reason === 'object') {
      detail =
        'message' in reason && typeof reason.message === 'string'
          ? reason.message
          : 'Unknown error';
    } else detail = String(reason);
    await window.kiagent?.invoke(
      'logs:report-error',
      `${context}\n${detail}`.slice(0, MAX_RENDERER_ERROR_CHARS),
    );
  } catch {
    // A disconnected bridge must not trigger another unhandled rejection.
  }
}

export function installRendererErrorReporting(): () => void {
  const onError = (event: ErrorEvent) => {
    const file = event.filename?.split(/[?#]/, 1)[0];
    const where = file ? ` at ${file}:${event.lineno}:${event.colno}` : '';
    void reportRendererError(
      `Uncaught error${where}`,
      event.error ?? event.message,
    );
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    void reportRendererError('Unhandled rejection', event.reason);
  };
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  return () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
  };
}
