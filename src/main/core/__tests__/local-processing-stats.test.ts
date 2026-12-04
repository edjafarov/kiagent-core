/** @jest-environment node */
import type { DocumentId, Store } from '@shared/contracts';

import {
  localProcessingStats,
  localWaitingCount,
} from '../local-processing-stats';

const stats = { processed: 7, recent: [] };
const noText = {
  count: 1,
  recent: [{ id: 'a' as DocumentId, title: 'scan.pdf' }],
};
const store = (over: Partial<Store> = {}) =>
  ({
    extractionStats: async () => stats,
    describeWaitingCount: async () => 4,
    pdfsWithoutText: async () => noText,
    ...over,
  }) as unknown as Store;

it('answers the processed list with the two counts', async () => {
  expect(await localProcessingStats(store(), true)).toEqual({
    ...stats,
    describe: { waiting: 4, modelOn: true },
    noTextPdfs: noText,
  });
});

it('a count that fails is left out; the rest is still answered', async () => {
  const failing = async () => {
    throw new Error('db busy');
  };
  expect(
    await localProcessingStats(
      store({ describeWaitingCount: failing, pdfsWithoutText: failing }),
      false,
    ),
  ).toEqual(stats);
});

describe('how much is waiting (the sidebar and the Local AI sheet)', () => {
  const CONSUMERS = {
    vision: 'worker:vision:v2',
    convert: 'worker:convert:v5',
  };
  const counts = (over: Record<string, unknown> = {}) =>
    ({
      visualWaitingCount: async () => 3,
      describeWaitingCount: async () => 40,
      ledgerDeferredCount: async () => 500,
      ...over,
    }) as never;

  it('scans to read, files parked for conversion, and pictures and pages to describe', async () => {
    expect(await localWaitingCount(counts(), CONSUMERS, true)).toBe(543);
  });

  it('with no vision model on, descriptions are not counted: nothing will take them', async () => {
    expect(await localWaitingCount(counts(), CONSUMERS, false)).toBe(503);
  });

  it('asks for the scans and the parked files of the consumers it is given', async () => {
    const visualWaitingCount = jest.fn(async () => 0);
    const ledgerDeferredCount = jest.fn(async () => 0);
    await localWaitingCount(
      counts({ visualWaitingCount, ledgerDeferredCount }),
      CONSUMERS,
      false,
    );
    expect(visualWaitingCount).toHaveBeenCalledWith('worker:vision:v2');
    expect(ledgerDeferredCount).toHaveBeenCalledWith('worker:convert:v5');
  });
});
