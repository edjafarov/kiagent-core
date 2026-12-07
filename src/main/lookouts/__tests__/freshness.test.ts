import type { Account, AccountId } from '../../../shared/contracts';
import { createFreshness, createPassAt } from '../freshness';

const MIN = 60_000;
const NOW = Date.parse('2026-12-07T12:00:00.000Z');

const account = (over: Partial<Account>): Account => ({
  id: 'acc1' as AccountId,
  source: 'gmail',
  identifier: 'me@example.com',
  config: {},
  status: 'live',
  cursor: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  ...over,
});

const at = (minutesAgo: number): string =>
  new Date(NOW - minutesAgo * MIN).toISOString();

let since = NOW - 24 * 60 * MIN;
const check = (accounts: Account[], ids: string[]) =>
  createFreshness({ accounts: async () => accounts, since: () => since })(
    ids,
    NOW,
  );

beforeEach(() => {
  since = NOW - 24 * 60 * MIN;
});

describe('freshness', () => {
  it('caught up when a pass that started inside the window completed', async () => {
    await expect(
      check([account({ fullPassAt: at(59) })], ['acc1']),
    ).resolves.toBeNull();
  });

  it('the window is 60 minutes, whatever the lookout cadence', async () => {
    await expect(
      check([account({ fullPassAt: at(61) })], ['acc1']),
    ).resolves.toMatch(/^mail from me@example\.com has not finished syncing/);
  });

  it('a pass from before this device woke up does not count', async () => {
    since = NOW - 10 * MIN;
    await expect(
      check([account({ fullPassAt: at(20) })], ['acc1']),
    ).resolves.toBe(
      'mail from me@example.com has not been checked since this device woke up',
    );
    await expect(
      check([account({ fullPassAt: at(5) })], ['acc1']),
    ).resolves.toBeNull();
  });

  it('not caught up -> the sentence names the account', async () => {
    await expect(
      check([account({ fullPassAt: at(121) })], ['acc1']),
    ).resolves.toMatch(
      /^mail from me@example\.com has not finished syncing since \d{4}-\d\d-\d\d \d\d:\d\d$/,
    );
  });

  it('an account that never finished a pass says so', async () => {
    await expect(check([account({})], ['acc1'])).resolves.toBe(
      'mail from me@example.com has never finished syncing',
    );
  });

  it('an account in error -> needs attention', async () => {
    await expect(
      check([account({ status: 'needsReauth', fullPassAt: at(1) })], ['acc1']),
    ).resolves.toBe(
      'me@example.com needs attention before this can be checked',
    );
    await expect(
      check([account({ status: 'error', fullPassAt: at(1) })], ['acc1']),
    ).resolves.toBe(
      'me@example.com needs attention before this can be checked',
    );
  });

  it('an account still on its first sync is not caught up, even with an older pass recorded', async () => {
    await expect(
      check([account({ status: 'backfilling', fullPassAt: at(1) })], ['acc1']),
    ).resolves.toBe('mail from me@example.com has not finished its first sync');
    await expect(
      check([account({ status: 'backfilling' })], ['acc1']),
    ).resolves.toBe('mail from me@example.com has not finished its first sync');
  });

  it('an unknown account id -> account <id> is not connected', async () => {
    await expect(check([account({})], ['ghost'])).resolves.toBe(
      'account ghost is not connected',
    );
  });

  it('every listed account must be caught up', async () => {
    const a = account({ fullPassAt: at(5) });
    const b = account({
      id: 'acc2' as AccountId,
      identifier: 'work@example.com',
      fullPassAt: at(500),
    });
    await expect(check([a, b], ['acc1', 'acc2'])).resolves.toMatch(
      /^mail from work@example\.com has not finished syncing since/,
    );
  });
});

describe('the pass time an answer is as of', () => {
  const passAt = (accounts: Account[], ids: string[]) =>
    createPassAt({ accounts: async () => accounts })(ids);

  it('is the oldest start among the listed accounts', async () => {
    const a = account({ fullPassAt: at(5) });
    const b = account({
      id: 'acc2' as AccountId,
      fullPassAt: at(40),
    });
    const c = account({ id: 'acc3' as AccountId, fullPassAt: at(1) });
    await expect(passAt([a, b, c], ['acc1', 'acc2'])).resolves.toBe(
      NOW - 40 * MIN,
    );
  });

  it('is undefined when an account has none or is unknown', async () => {
    await expect(passAt([account({})], ['acc1'])).resolves.toBeUndefined();
    await expect(
      passAt([account({ fullPassAt: at(5) })], ['ghost']),
    ).resolves.toBeUndefined();
  });
});
