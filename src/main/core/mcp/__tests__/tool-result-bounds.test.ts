/** @jest-environment node */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import type { Document, Query } from '@shared/contracts';
import { makeMcpServer } from '../make-server';
import { attachToolHandlers, createToolRegistry } from '../registry';
import { buildBuiltinTools } from '../tools';

const MIB = 1024 * 1024;
const DATE = '2026-01-01T00:00:00Z';
const NOTE: Document & { snippet: string } = {
  id: 'note' as Document['id'],
  accountId: 'garden' as Document['accountId'],
  externalId: 'garden-note',
  type: 'note',
  title: 'Garden note',
  markdown: 'ab🌱cd',
  snippet: 'ab🌱cd',
  metadata: {},
  createdAt: DATE,
  parentId: null,
  contentHash: 'garden-note-hash',
  seq: 1 as Document['seq'],
  ingestSeq: 1 as Document['ingestSeq'],
  archivedAt: null,
  languages: [],
  ingestedAt: DATE,
  updatedAt: DATE,
  scopeRootId: null,
};

let client: Client;
let server: ReturnType<typeof makeMcpServer>;
const query = {
  document: jest.fn(),
  children: jest.fn(),
  search: jest.fn(),
  accounts: jest.fn(),
  byExternalId: async () => null,
  count: async () => 0,
  countBy: async () => [],
} satisfies Query;

beforeEach(async () => {
  query.document
    .mockReset()
    .mockImplementation(async (id) => (id === NOTE.id ? NOTE : null));
  query.children.mockReset().mockResolvedValue([]);
  query.accounts.mockReset().mockResolvedValue([]);
  query.search.mockReset().mockResolvedValue([NOTE]);
  server = makeMcpServer();
  attachToolHandlers(server, createToolRegistry(buildBuiltinTools({ query })), {
    log: () => {},
  });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  client = new Client({ name: 'result-bounds', version: '0.0.0' });
  await client.connect(clientSide);
});

afterEach(async () => {
  await client.close();
  await server.close();
});

async function call(name: string, args: Record<string, unknown>) {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as Array<{ type: string; text: string }>;
  return { isError: result.isError, text: content[0].text };
}

it.each([
  ['get', 'ids', NOTE.id],
  ['search', 'queries', { query: 'garden' }],
])(
  '%s advertises and enforces the %s limit before reads',
  async (name, field, entry) => {
    const { tools } = await client.listTools();
    const schema = tools.find((tool) => tool.name === name)?.inputSchema;
    const maxItems = Number(
      (schema?.properties?.[field] as { maxItems?: number })?.maxItems,
    );
    expect(maxItems).toBeGreaterThan(0);
    expect(maxItems).toBeLessThanOrEqual(50);

    const over = await call(name, { [field]: Array(maxItems + 1).fill(entry) });
    expect(over.isError).toBe(true);
    expect(over.text).toContain(String(maxItems));
    expect(over.text).toMatch(/split/i);
    expect(query.accounts).not.toHaveBeenCalled();
    expect(query.document).not.toHaveBeenCalled();
    expect(query.search).not.toHaveBeenCalled();

    const atLimit = await call(name, { [field]: Array(maxItems).fill(entry) });
    expect(atLimit.isError).toBeFalsy();
    expect(JSON.parse(atLimit.text)).toHaveLength(maxItems);
  },
);

it('get truncates bodies in code points and keeps batch order and nulls', async () => {
  const { isError, text } = await call('get', {
    ids: ['absent', NOTE.id, 'absent'],
    max_chars: 3,
  });
  expect(isError).toBeFalsy();
  expect(JSON.parse(text)).toEqual([
    null,
    expect.objectContaining({ id: NOTE.id, markdown: 'ab🌱', truncated: true }),
    null,
  ]);

  const normal = await call('get', { id: NOTE.id, max_chars: 5 });
  expect(JSON.parse(normal.text)).toMatchObject({ markdown: 'ab🌱cd' });
  expect(JSON.parse(normal.text)).not.toHaveProperty('truncated');
});

it('search applies a batch snippet budget with a per-query override', async () => {
  const { isError, text } = await call('search', {
    max_chars: 3,
    queries: [{ query: 'garden' }, { query: 'plants', max_chars: 2 }],
  });
  expect(isError).toBeFalsy();
  expect(JSON.parse(text)).toEqual([
    [expect.objectContaining({ snippet: 'ab🌱', truncated: true })],
    [expect.objectContaining({ snippet: 'ab', truncated: true })],
  ]);
});

it('rejects invalid text budgets anywhere in a search batch before reads', async () => {
  const { isError, text } = await call('search', {
    queries: [{ query: 'garden' }, { query: 'plants', max_chars: 1.5 }],
  });
  expect(isError).toBe(true);
  expect(text).toMatch(/max_chars.*integer/i);
  expect(query.accounts).not.toHaveBeenCalled();
  expect(query.search).not.toHaveBeenCalled();
});

it('get enforces the serialized budget when escaped bodies fill the result', async () => {
  query.document.mockResolvedValue({ ...NOTE, markdown: '\n'.repeat(30_000) });
  const ids = Array(20).fill(NOTE.id);
  const oversized = await call('get', { ids });
  expect(oversized.isError).toBe(true);
  expect(oversized.text).toMatch(/1 MiB.*split.*max_chars/i);
  expect(Buffer.byteLength(oversized.text)).toBeLessThan(MIB);

  const retry = await call('get', { ids, max_chars: 2 });
  expect(retry.isError).toBeFalsy();
  expect(Buffer.byteLength(retry.text)).toBeLessThanOrEqual(MIB);
  expect(JSON.parse(retry.text)).toHaveLength(20);
});

it('get gives a recovery path when metadata and child titles fill the budget', async () => {
  query.document.mockResolvedValue({
    ...NOTE,
    metadata: { summary: '🌱'.repeat(140_000) },
  });
  query.children.mockResolvedValue([{ ...NOTE, title: '🌱'.repeat(140_000) }]);
  const { isError, text } = await call('get', { id: NOTE.id, max_chars: 1 });
  expect(isError).toBe(true);
  expect(text).toMatch(/1 MiB.*query_sql/i);
  expect(Buffer.byteLength(text)).toBeLessThan(MIB);
});

it('search bounds the entire serialized response including titles', async () => {
  query.search.mockResolvedValue([{ ...NOTE, title: '🌱'.repeat(270_000) }]);
  const { isError, text } = await call('search', {
    queries: [{}],
    max_chars: 1,
  });
  expect(isError).toBe(true);
  expect(text).toMatch(/1 MiB.*lower.*limit.*query_sql/i);
  expect(Buffer.byteLength(text)).toBeLessThan(MIB);
});

it.each([
  ['get', { ids: 'note' }, /ids.*array/i],
  ['get', { ids: [NOTE.id, null] }, /ids.*strings/i],
  ['search', { queries: 'garden' }, /queries.*array/i],
  ['search', { queries: [{ query: 'garden' }, null] }, /queries.*object/i],
  ['search', { queries: [[]] }, /queries.*object/i],
])(
  '%s rejects malformed batches before reads (%j)',
  async (name, args, error) => {
    const { isError, text } = await call(name, args);
    expect(isError).toBe(true);
    expect(text).toMatch(error);
    expect(query.accounts).not.toHaveBeenCalled();
    expect(query.document).not.toHaveBeenCalled();
    expect(query.search).not.toHaveBeenCalled();
  },
);

it('get keeps a child snippet within 280 whole code points', async () => {
  const prefix = 'x'.repeat(279);
  query.children.mockResolvedValue([{ ...NOTE, markdown: `${prefix}🌱end` }]);
  const { isError, text } = await call('get', { id: NOTE.id, max_chars: 1 });
  expect(isError).toBeFalsy();
  expect(JSON.parse(text)).toMatchObject({
    markdown: 'a',
    children: [{ snippet: `${prefix}🌱` }],
  });
});
