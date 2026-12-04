import fs from 'fs';
import os from 'os';
import path from 'path';

import type { AccountId, DocumentId, DocumentInput } from '@shared/contracts';

import { openDb, type AppDb } from '../../../db/app-db';
import { createConvertWorker } from '../../../workers/convert/convert-worker';
import { workerConsumerName } from '../../engine/engine';
import { TEXT_CONSUMERS } from '../../text-status';
import { ensureQueryIndexes } from '../schema';
import { openStore } from '../store';
import type { CoreStore } from '../store';

const deps = {
  encrypt: (s: string) => Buffer.from(s, 'utf8'),
  decrypt: (b: Buffer) => b.toString('utf8'),
  detectLanguages: () => ['eng'],
};
const TEXT = 'The tenant shall pay the rent on the first day of each month.';
const NOW = new Date('2026-12-04T12:00:00Z');
const HOUR_AGO = '2026-12-04T11:00:00.000Z';
const TWO_DAYS_AGO = '2026-12-02T11:00:00.000Z';
const PDF = { mime: 'application/pdf', sizeBytes: 50_000 };
const IMG = { mime: 'image/jpeg', sizeBytes: 50_000 };

const file = (
  externalId: string,
  metadata: Record<string, unknown>,
  markdown: string | null = null,
  over: Partial<DocumentInput> = {},
): DocumentInput => ({
  externalId,
  type: 'file',
  title: `${externalId}.${metadata.mime === 'image/jpeg' ? 'jpg' : 'pdf'}`,
  markdown,
  metadata,
  createdAt: '2026-01-01T00:00:00Z',
  ...over,
});

describe('text status in the store', () => {
  let dir: string;
  let db: AppDb;
  let store: CoreStore;
  let accountId: AccountId;

  const row = async (externalId: string) =>
    (
      (await db.all(`SELECT id, seq FROM documents WHERE external_id = ?`, [
        externalId,
      ])) as Array<{ id: DocumentId; seq: number }>
    )[0];
  const put = (...documents: DocumentInput[]) =>
    store.commit({ account: accountId, documents, cursor: 1 });

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiagent-ts-'));
    db = await openDb(path.join(dir, 'test.db'));
    ensureQueryIndexes(db._conn!);
    store = openStore(db, deps);
    accountId = (
      await store.createAccount({ source: 'test', identifier: 'me' })
    ).id;
  });
  afterEach(async () => {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('the ledger consumers it reads are the convert and vision workers of this build', () => {
    expect(TEXT_CONSUMERS.convert).toBe(
      workerConsumerName(createConvertWorker()),
    );
    expect(TEXT_CONSUMERS).toEqual({
      convert: 'worker:convert:v5',
      vision: 'worker:vision:v2',
    });
  });

  it('gives each file its status from the full row and the workers’ ledger', async () => {
    await put(
      file('scan', { ...PDF, conversion: { status: 'text-poor' } }),
      file('gaveup', { ...PDF, conversion: { status: 'text-poor' } }),
      file(
        'report',
        { ...PDF, conversion: { status: 'ok', quality: 2 } },
        TEXT,
      ),
      file('mail', {}, TEXT, { type: 'email.thread', title: 'hello' }),
    );
    const [scan, gaveup, report, mail] = await Promise.all(
      ['scan', 'gaveup', 'report', 'mail'].map(row),
    );
    await store.ledgerRecord(TEXT_CONSUMERS.vision, gaveup.seq, 4, 'failed');
    expect(
      await store.read.textStatus!([scan.id, gaveup.id, report.id, mail.id]),
    ).toEqual({
      [scan.id]: { status: 'waiting' },
      [gaveup.id]: { status: 'none' },
      [report.id]: { status: 'ready' },
    });
    expect(await store.read.textStatus!([])).toEqual({});
  });

  it('counts the changes a worker has parked for later', async () => {
    await put(file('a', PDF), file('b', PDF), file('c', PDF));
    const [a, b, c] = await Promise.all(['a', 'b', 'c'].map(row));
    await store.ledgerRecord(TEXT_CONSUMERS.convert, a.seq, 4, 'deferred');
    await store.ledgerRecord(TEXT_CONSUMERS.convert, b.seq, 4, 'deferred');
    await store.ledgerRecord(TEXT_CONSUMERS.convert, c.seq, 4, 'done');
    await store.ledgerRecord(TEXT_CONSUMERS.vision, c.seq, 4, 'deferred');
    expect(await store.ledgerDeferredCount(TEXT_CONSUMERS.convert)).toBe(2);
    expect(await store.ledgerDeferredCount('worker:nobody:v1')).toBe(0);
  });

  it('counts the pictures and pages waiting for a description', async () => {
    const closed = { engine: 'local-ocr', at: 'x', v: 2, chars: 100 };
    await put(
      file('photo', {
        ...IMG,
        extraction: closed,
        describe: { pages: [1], at: HOUR_AGO },
      }),
      file('scan', {
        ...PDF,
        extraction: closed,
        describe: { pages: [2, 3, 5], at: HOUR_AGO },
      }),
      file('old-photo', {
        ...IMG,
        extraction: { engine: 'local-ocr', at: 'x' },
      }),
      file('old-tried', {
        ...IMG,
        extraction: { engine: 'local-ocr', at: 'x', vlm: 'unavailable' },
      }),
      file('old-described', {
        ...IMG,
        extraction: { engine: 'local-ocr+vlm', at: 'x' },
      }),
      file('old-scan', {
        ...PDF,
        extraction: { engine: 'local-ocr', at: 'x' },
      }),
      file('being-read', {
        ...PDF,
        describe: { pages: [1, 2], at: HOUR_AGO, ungrounded: true },
        ocrProgress: { pageCount: 9, pages: {} },
      }),
      file('done', {
        ...IMG,
        extraction: closed,
        describe: { pages: [], at: HOUR_AGO },
      }),
    );
    expect(await store.describeWaitingCount()).toBe(1 + 3 + 1);
  });

  it('lists the PDFs with no readable text, newest first; never an image, never one still coming', async () => {
    const empty = { engine: 'local-ocr', at: 'x', v: 2, chars: 0 };
    await put(
      file('blank-scan', { ...PDF, extraction: empty }, ''),
      file('gaveup', { ...PDF, conversion: { status: 'text-poor' } }),
      file('coming', { ...PDF, conversion: { status: 'text-poor' } }),
      file(
        'describing',
        { ...PDF, extraction: empty, describe: { pages: [1], at: HOUR_AGO } },
        '',
      ),
      file(
        'never-described',
        {
          ...PDF,
          extraction: empty,
          describe: { pages: [1], at: TWO_DAYS_AGO },
        },
        '',
      ),
      file('photo', { ...IMG, extraction: empty }, '', { title: 'photo.jpg' }),
      file(
        'report',
        { ...PDF, conversion: { status: 'ok', quality: 2 } },
        TEXT,
      ),
    );
    await store.ledgerRecord(
      TEXT_CONSUMERS.vision,
      (await row('gaveup')).seq,
      4,
      'failed',
    );
    const out = await store.pdfsWithoutText(50, NOW);
    expect(out.count).toBe(3);
    expect(out.recent.map((r) => r.title).sort()).toEqual([
      'blank-scan.pdf',
      'gaveup.pdf',
      'never-described.pdf',
    ]);
    expect(out.recent[0]).toEqual({
      id: expect.any(String),
      title: expect.any(String),
    });
    expect((await store.pdfsWithoutText(2, NOW)).recent).toHaveLength(2);
    expect((await store.pdfsWithoutText(2, NOW)).count).toBe(3);
  });

  it('a PDF read before the character count was kept, whose text is only labels, is listed', async () => {
    await put(
      file(
        'old-blank',
        { ...PDF, extraction: { engine: 'local-ocr', at: 'x' } },
        '**Text content (OCR):**\n\n--- page 1 ---\n\nab\n\n--- page 3 ---\n\nc',
      ),
      file(
        'old-read',
        { ...PDF, extraction: { engine: 'local-ocr', at: 'x' } },
        `**Text content (OCR):**\n\n${TEXT}`,
      ),
    );
    const out = await store.pdfsWithoutText(50, NOW);
    expect(out.recent.map((r) => r.title)).toEqual(['old-blank.pdf']);
  });

  it('the two counts are answered from their own partial indexes', async () => {
    const plan = async (sql: string) =>
      (
        (await db.all(`EXPLAIN QUERY PLAN ${sql}`)) as Array<{ detail: string }>
      ).map((r) => r.detail);
    const { PENDING_DESCRIBE_COUNT_SQL, PDF_NO_TEXT_SQL } = await import(
      '../store'
    );
    expect((await plan(PENDING_DESCRIBE_COUNT_SQL)).join(' ')).toContain(
      'docs_pending_describe',
    );
    expect((await plan(PDF_NO_TEXT_SQL)).join(' ')).toContain(
      'docs_pdf_no_text',
    );
  });
});
