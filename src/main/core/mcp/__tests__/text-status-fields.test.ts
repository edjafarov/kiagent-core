import type {
  Account,
  Document,
  DocumentId,
  Query,
  TextStatusInfo,
} from '@shared/contracts';

import { makeGetTool, type McpDocument } from '../tools/get';
import { makeSearchTool, type SearchHit } from '../tools/search';

const ACCOUNT_ID = 'acc-1' as unknown as Account['id'];

function doc(id: string, over: Partial<Document> = {}): Document {
  return {
    id: id as unknown as DocumentId,
    accountId: ACCOUNT_ID,
    externalId: `ext-${id}`,
    type: 'file',
    title: `${id}.pdf`,
    markdown: null,
    metadata: { mime: 'application/pdf' },
    url: null,
    createdAt: '2026-11-20T12:37:31.000Z',
    parentId: null,
    contentHash: 'h',
    seq: 1,
    archivedAt: null,
    languages: [],
    ingestedAt: '2026-11-20T12:50:00.000Z',
    updatedAt: '2026-11-20T12:50:00.000Z',
    scopeRootId: null,
    ...over,
  } as unknown as Document;
}

const DOCS = [
  doc('unread'),
  doc('empty'),
  doc('half', { markdown: 'Page one of the lease.' }),
  doc('read', { markdown: 'The whole lease.' }),
  doc('photo', { markdown: 'A receipt.' }),
  doc('mail', { type: 'email.thread', markdown: 'Hello.' }),
];
const STATUS: Record<string, TextStatusInfo> = {
  unread: { status: 'waiting' },
  empty: { status: 'none' },
  half: { status: 'partial' },
  read: { status: 'ready' },
  photo: { status: 'ready', descriptions: 'pending' },
};

function query(withStatus = true): Query {
  const byId = new Map(DOCS.map((d) => [d.id as string, d]));
  return {
    accounts: async () => [{ id: ACCOUNT_ID, source: 'local' } as Account],
    document: async (id: DocumentId) => byId.get(id) ?? null,
    children: async () => [],
    search: async () => DOCS.map((d) => ({ ...d, snippet: d.markdown ?? '' })),
    ...(withStatus
      ? {
          textStatus: async (ids: string[]) =>
            Object.fromEntries(
              ids.filter((id) => STATUS[id]).map((id) => [id, STATUS[id]]),
            ),
        }
      : {}),
  } as unknown as Query;
}

const fields = (d: McpDocument | SearchHit) => {
  const { text_status, text_note, descriptions } = d as McpDocument;
  return { text_status, text_note, descriptions };
};

describe('text status on the assistant’s tools', () => {
  it('get says what state a file’s text is in, with a sentence to repeat', async () => {
    const get = makeGetTool(query());
    const out = (await get({
      ids: ['unread', 'empty', 'half', 'read', 'photo', 'mail'],
    })) as McpDocument[];
    expect(out.map(fields)).toEqual([
      { text_status: 'waiting', text_note: 'Kia has not read this file yet.' },
      {
        text_status: 'none',
        text_note: 'Kia found no readable text in this file.',
      },
      { text_status: 'partial', text_note: 'Kia read only part of this file.' },
      { text_status: 'ready' },
      { text_status: 'ready', descriptions: 'pending' },
      {},
    ]);
    const one = (await get({ id: 'empty' })) as McpDocument;
    expect(one.text_status).toBe('none');
    expect(one.text_note).toBe('Kia found no readable text in this file.');
  });

  it('a search hit carries its status only when the text is not all there', async () => {
    const search = makeSearchTool(query());
    const hits = (await search({ query: 'lease' })) as SearchHit[];
    expect(hits.map((h) => [h.id, h.text_status])).toEqual([
      ['unread', 'waiting'],
      ['empty', 'none'],
      ['half', 'partial'],
      ['read', undefined],
      ['photo', undefined],
      ['mail', undefined],
    ]);
    expect('text_status' in hits[3]).toBe(false);
  });

  it('a reader that cannot tell the status adds nothing', async () => {
    const get = makeGetTool(query(false));
    const out = (await get({ id: 'empty' })) as McpDocument;
    expect('text_status' in out).toBe(false);
    const search = makeSearchTool(query(false));
    const hits = (await search({ query: 'lease' })) as SearchHit[];
    expect(hits.every((h) => !('text_status' in h))).toBe(true);
  });
});
