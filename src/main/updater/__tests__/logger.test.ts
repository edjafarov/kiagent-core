/** @jest-environment node */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createLogs } from '../../core/logs';
import { createUpdaterLogger } from '../logger';

it('exports updater diagnostics with their severity and keeps signed URL arguments in the native log only', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kia-updater-log-'));
  try {
    const { store, sink } = createLogs(dir);
    const native = {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };
    const log = createUpdaterLogger(native, sink);
    const url =
      'https://user:pass@updates.example/release.zip?signature=(private)';
    log.info('Checking for updates');
    log.debug('Downloading %s', url);
    log.warn('Retrying %s', url);
    log.error(new Error('Download failed'));
    const lines = fs
      .readFileSync(await store.export(), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(lines).toEqual([
      expect.objectContaining({
        scope: 'updater',
        level: 'info',
        msg: 'Checking for updates',
      }),
      expect.objectContaining({
        scope: 'updater',
        level: 'info',
        msg: 'Downloading https://updates.example/release.zip',
      }),
      expect.objectContaining({
        scope: 'updater',
        level: 'warn',
        msg: 'Retrying https://updates.example/release.zip',
      }),
      expect.objectContaining({
        scope: 'updater',
        level: 'error',
        msg: expect.stringContaining('Download failed'),
      }),
    ]);
    expect(native.warn).toHaveBeenCalledWith('Retrying %s', url);
    expect(native.debug).toHaveBeenCalledWith('Downloading %s', url);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
