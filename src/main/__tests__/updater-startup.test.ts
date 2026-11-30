/** @jest-environment node */
import { EventEmitter } from 'node:events';
import type { IpcMain } from 'electron';
import { INVOKE_CHANNELS, isProductInvokeChannel } from '@shared/ipc';
import { createUpdater } from '../updater/updater';
import type { RuntimeHandles } from '../runtime';

const mockWhenReady = jest.fn<Promise<void>, []>();
const mockHandle = jest.fn<void, Parameters<IpcMain['handle']>>();
const mockSend = jest.fn();
const mockShowNotification = jest.fn();
const mockNotificationEvents = new EventEmitter();
const mockNativeLog = {
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  transports: { file: { level: false as string | boolean } },
};
const mockAutoUpdater = Object.assign(new EventEmitter(), {
  logger: mockNativeLog,
  autoDownload: false,
  autoInstallOnAppQuit: false,
  allowPrerelease: true,
  checkForUpdates: jest.fn(async () => ({})),
  quitAndInstall: jest.fn(),
  setFeedURL: jest.fn(),
});

const mockBootTail = jest.fn();
const mockLogSink = { log: jest.fn() };
const handles = {
  platform: {
    prefs: {
      setOfflineQueue() {},
      setForwardUser() {},
      setForwardExt() {},
    },
    sync: {
      onQueueChange() {},
      onApplied() {},
      setSettingsOffer() {},
      setRunners() {},
    },
    afterPromote() {},
    logSink: mockLogSink,
  },
  bundled: {},
  extensions: { onUiBroadcast() {} },
} as unknown as RuntimeHandles;

jest.mock('electron', () => ({
  app: {
    isPackaged: false,
    getAppPath: () => '/test-app',
    getPath: () => '/test-data',
    getVersion: () => '1.0.0',
    setPath() {},
    requestSingleInstanceLock: () => true,
    on() {},
    whenReady: mockWhenReady,
  },
  BrowserWindow: { getAllWindows: () => [{ webContents: { send: mockSend } }] },
  Notification: Object.assign(
    jest.fn(() => ({
      on: mockNotificationEvents.on.bind(mockNotificationEvents),
      show: mockShowNotification,
    })),
    { isSupported: () => true },
  ),
  crashReporter: { start() {} },
  ipcMain: { handle: mockHandle },
  safeStorage: { isEncryptionAvailable: () => true },
}));
jest.mock('electron-log/main', () => mockNativeLog);
jest.mock('electron-updater', () => ({ autoUpdater: mockAutoUpdater }));
jest.mock('../crash-handlers', () => ({ installCrashHandlers() {} }));
jest.mock('../heap-watch', () => ({ startHeapWatch() {} }));
jest.mock('../quit-signals', () => ({ installQuitSignalHandlers() {} }));
jest.mock('../product', () => ({
  loadProductConfig: () => ({
    productName: 'Test App',
    headless: true,
    updateFeedUrl: 'https://updates.example.test/feed',
    macUpdatesEnabled: true,
  }),
}));
jest.mock('../runtime', () => ({
  EXTENSION_RETRY_MS: 60 * 60 * 1000,
  createRuntime: () => ({
    ready: Promise.resolve(handles),
    start: mockBootTail,
  }),
}));

// Electron's entry point performs module-level setup. Only load it after the
// stubs are in place, with readiness controlled by each test.
function loadMain() {
  return jest.requireActual<typeof import('../main')>('../main');
}

beforeEach(() => {
  jest.resetModules();
  jest.clearAllMocks();
  jest.useFakeTimers();
  jest.replaceProperty(process, 'env', {
    ...process.env,
    KIAGENT_DEV_UPDATES: '1',
  });
  mockAutoUpdater.removeAllListeners();
  mockNotificationEvents.removeAllListeners();
  mockNativeLog.transports.file.level = false;
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it('registers the core invoke contract using an existing updater without starting it', async () => {
  mockWhenReady.mockReturnValue(new Promise(() => {}));
  const { registerIpc } = loadMain();
  const updater = createUpdater({
    autoUpdater: mockAutoUpdater,
    log: mockNativeLog,
    isPackaged: true,
    platform: 'linux',
    currentVersion: '2.0.0',
  });

  registerIpc(handles, updater);

  const channels = mockHandle.mock.calls.map(([channel]) => channel);
  expect(channels.sort()).toEqual(
    INVOKE_CHANNELS.filter(
      (channel) => !isProductInvokeChannel(channel),
    ).sort(),
  );
  const handlers = new Map(mockHandle.mock.calls);
  expect(
    handlers.get('update:get-state')?.({} as Electron.IpcMainInvokeEvent),
  ).toMatchObject({ status: 'idle', currentVersion: '2.0.0' });
  await expect(
    handlers.get('ext:invoke')?.({} as Electron.IpcMainInvokeEvent),
  ).resolves.toMatchObject({ ok: false, code: 'EXT_UNTRUSTED_SENDER' });

  await jest.advanceTimersByTimeAsync(10_000);
  expect(mockAutoUpdater.checkForUpdates).not.toHaveBeenCalled();
  expect(mockAutoUpdater.setFeedURL).not.toHaveBeenCalled();
  expect(mockNativeLog.transports.file.level).toBe(false);
  mockAutoUpdater.emit('update-downloaded', { version: '2.1.0' });
  expect(mockSend).not.toHaveBeenCalled();
  expect(mockShowNotification).not.toHaveBeenCalled();
});

it('starts the updater once after registration and before the headless boot tail', async () => {
  mockWhenReady.mockResolvedValue(undefined);
  const schedule = jest.spyOn(global, 'setTimeout');
  loadMain();
  await jest.advanceTimersByTimeAsync(0);

  const registrations = mockHandle.mock.invocationCallOrder;
  expect(registrations).not.toHaveLength(0);
  const initialChecks = schedule.mock.calls.flatMap(([, delay], index) =>
    delay === 10_000 ? [schedule.mock.invocationCallOrder[index]] : [],
  );
  expect(initialChecks).toHaveLength(1);
  expect(initialChecks[0]).toBeGreaterThan(Math.max(...registrations));
  expect(initialChecks[0]).toBeLessThan(
    mockBootTail.mock.invocationCallOrder[0],
  );
  expect(mockAutoUpdater.setFeedURL).toHaveBeenCalledWith(
    'https://updates.example.test/feed',
  );
  expect(mockNativeLog.transports.file.level).toBe('info');

  await jest.advanceTimersByTimeAsync(10_000);
  expect(mockAutoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
  expect(mockSend.mock.calls).toEqual([
    ['push:update-state', expect.objectContaining({ status: 'checking' })],
  ]);
  expect(mockSend.mock.invocationCallOrder[0]).toBeGreaterThan(
    Math.max(...registrations),
  );

  mockAutoUpdater.emit('update-downloaded', { version: '1.1.0' });
  mockAutoUpdater.emit('update-downloaded', { version: '1.1.0' });
  expect(mockShowNotification).toHaveBeenCalledTimes(1);
  mockNotificationEvents.emit('click');
  expect(mockAutoUpdater.quitAndInstall).toHaveBeenCalledWith(false, true);
  mockAutoUpdater.logger.warn(
    'Failed https://updates.example.test/a?token=secret',
  );
  expect(mockLogSink.log).toHaveBeenCalledWith(
    'updater',
    'warn',
    'Failed https://updates.example.test/a',
  );
});
