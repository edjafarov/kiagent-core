/** @jest-environment node */
import type { DocumentId, Store } from '@shared/contracts';

import { localProcessingStats } from '../local-processing-stats';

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
