import { EventEmitter } from 'node:events';
import { ImapFlow, type MailboxObject } from 'imapflow';
import {
  attachImapErrorHandler,
  connectImapClient,
  toFolderInfo,
  toImapFlowOptions,
} from '../client';
import type { ImapAccountConfig } from '../types';

describe('connectImapClient', () => {
  beforeEach(() => {
    jest.spyOn(ImapFlow.prototype, 'connect').mockResolvedValue();
    jest.spyOn(ImapFlow.prototype, 'logout').mockResolvedValue();
  });
  afterEach(() => jest.restoreAllMocks());

  const connect = () =>
    connectImapClient(
      { host: 'imap.example.com', port: 993, secure: true, user: 'me' },
      'fixture',
    );

  it('refreshes an already selected mailbox when its next UID changes', async () => {
    let server: MailboxObject = {
      path: 'INBOX',
      delimiter: '/',
      flags: new Set(),
      uidValidity: 91n,
      uidNext: 4,
      exists: 3,
      readOnly: false,
    };
    jest
      .spyOn(ImapFlow.prototype, 'mailboxOpen')
      .mockImplementation(async function open(this: ImapFlow) {
        this.mailbox = { ...server };
        return this.mailbox;
      });
    // ImapFlow reuses the selected mailbox when locking the same path again.
    jest
      .spyOn(ImapFlow.prototype, 'getMailboxLock')
      .mockImplementation(async function lock(this: ImapFlow, path) {
        if (!this.mailbox) await this.mailboxOpen(path);
        return { path: 'INBOX', release: () => {} };
      });
    const client = await connect();

    expect(await client.status('INBOX')).toEqual({
      uidValidity: 91,
      uidNext: 4,
      exists: 3,
    });
    server = { ...server, uidNext: 5 }; // append plus expunge, same count
    expect(await client.status('INBOX')).toEqual({
      uidValidity: 91,
      uidNext: 5,
      exists: 3,
    });
    await client.close();
  });

  it('distinguishes a failed UID search from a successful empty listing', async () => {
    jest.spyOn(ImapFlow.prototype, 'getMailboxLock').mockResolvedValue({
      path: 'INBOX',
      release: () => {},
    });
    jest
      .spyOn(ImapFlow.prototype, 'search')
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce([]);
    const client = await connect();

    await expect(client.listUids('INBOX')).rejects.toThrow(
      /could not list UIDs/,
    );
    await expect(client.listUids('INBOX')).resolves.toEqual([]);
    await client.close();
  });
});

describe('toImapFlowOptions', () => {
  it('maps our config + password to imapflow options', () => {
    const config: ImapAccountConfig = {
      host: 'imap.example.com',
      port: 993,
      secure: true,
      user: 'me@example.com',
    };
    const opts = toImapFlowOptions(config, 'hunter2');
    expect(opts).toMatchObject({
      host: 'imap.example.com',
      port: 993,
      secure: true,
      auth: { user: 'me@example.com', pass: 'hunter2' },
      logger: false,
    });
  });

  it('preserves secure:false (STARTTLS) verbatim', () => {
    const config: ImapAccountConfig = {
      host: 'h',
      port: 143,
      secure: false,
      user: 'u',
    };
    expect(toImapFlowOptions(config, 'p').secure).toBe(false);
  });
});

describe('attachImapErrorHandler', () => {
  it('attaches a listener so an emitted error does not throw', () => {
    const flow = new EventEmitter();
    const log = jest.fn();
    attachImapErrorHandler(flow, log);
    expect(() => flow.emit('error', new Error('socket timeout'))).not.toThrow();
    expect(log).toHaveBeenCalledWith(
      '[imap] client error',
      '',
      'socket timeout',
    );
  });

  it('reads a structured error code when present', () => {
    const flow = new EventEmitter();
    const log = jest.fn();
    attachImapErrorHandler(flow, log);
    flow.emit('error', { code: 'ECONNRESET', message: 'reset' });
    expect(log).toHaveBeenCalledWith(
      '[imap] client error',
      'ECONNRESET',
      'reset',
    );
  });
});

describe('toFolderInfo', () => {
  it('carries delimiter and parentPath and lower-cases flags', () => {
    expect(
      toFolderInfo({
        path: 'Projects/Acme',
        specialUse: undefined,
        flags: new Set(['\\HasNoChildren', '\\Noselect']),
        delimiter: '/',
        parentPath: 'Projects',
      }),
    ).toEqual({
      path: 'Projects/Acme',
      specialUse: undefined,
      flags: ['\\hasnochildren', '\\noselect'],
      delimiter: '/',
      parentPath: 'Projects',
    });
  });

  it('keeps an absent parentPath absent for top-level mailboxes', () => {
    const f = toFolderInfo({ path: 'INBOX', flags: [], delimiter: '.' });
    expect(f.parentPath).toBeUndefined();
    expect(f.delimiter).toBe('.');
  });
});
