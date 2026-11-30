import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLogs, recordRendererError } from '@main/core/logs';
import { INVOKE_CHANNELS, MAX_RENDERER_ERROR_CHARS } from '@shared/ipc';
import {
  installRendererErrorReporting,
  reportRendererError,
} from '../report-error';

it('exports global exceptions and unhandled rejections from the renderer', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kia-renderer-error-'));
  const { sink, store } = createLogs(dir);
  const invoke = jest.fn(async (_channel: string, msg: string) =>
    recordRendererError(sink, msg),
  );
  window.kiagent = {
    invoke: invoke as typeof window.kiagent.invoke,
    on: jest.fn(),
  };
  const remove = installRendererErrorReporting();
  try {
    expect(INVOKE_CHANNELS).toContain('logs:report-error');
    window.dispatchEvent(
      new ErrorEvent('error', { error: new Error('bad render') }),
    );
    window.dispatchEvent(
      Object.assign(new Event('unhandledrejection'), { reason: 'offline' }),
    );
    remove();
    window.dispatchEvent(
      Object.assign(new Event('unhandledrejection'), { reason: 'later' }),
    );
    const records = fs
      .readFileSync(await store.export(), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(records).toEqual([
      expect.objectContaining({
        scope: 'renderer',
        level: 'error',
        msg: expect.stringContaining('Error: bad render'),
      }),
      expect.objectContaining({
        scope: 'renderer',
        level: 'error',
        msg: expect.stringContaining('offline'),
      }),
    ]);
    expect(invoke).toHaveBeenCalledTimes(2);
  } finally {
    remove();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it('bounds messages on both sides and tolerates a failed IPC call', async () => {
  const invoke = jest.fn().mockRejectedValue(new Error('bridge closed'));
  window.kiagent = { invoke, on: jest.fn() };
  await expect(
    reportRendererError('Unhandled rejection', 'x'.repeat(20000)),
  ).resolves.toBeUndefined();
  expect(invoke.mock.calls[0][1]).toHaveLength(MAX_RENDERER_ERROR_CHARS);
  const sink = { log: jest.fn() };
  recordRendererError(sink, 'z'.repeat(20000));
  recordRendererError(sink, null);
  expect(sink.log).toHaveBeenCalledTimes(1);
  expect(sink.log.mock.calls[0][2]).toHaveLength(MAX_RENDERER_ERROR_CHARS);
});
