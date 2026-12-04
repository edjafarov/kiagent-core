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
  const counts = (over: Partial<Store> = {}) =>
    ({
      visualWaitingCount: async () => 3,
      describeWaitingCount: async () => 40,
      ...over,
    }) as unknown as Store;

  it('scans to read plus pictures and pages to describe', async () => {
    expect(await localWaitingCount(counts(), 'worker:vision:v2', true)).toBe(
      43,
    );
  });

  it('with no vision model on, descriptions are not counted: nothing will take them', async () => {
    expect(await localWaitingCount(counts(), 'worker:vision:v2', false)).toBe(
      3,
    );
  });

  it('asks for the scans of the consumer it is given', async () => {
    const visualWaitingCount = jest.fn(async () => 0);
    await localWaitingCount(
      counts({ visualWaitingCount }),
      'worker:vision:v2',
      false,
    );
    expect(visualWaitingCount).toHaveBeenCalledWith('worker:vision:v2');
  });
});
