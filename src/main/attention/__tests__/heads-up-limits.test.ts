import { createHeadsUpLimits } from '../heads-up-limits';

it('tracks at most 200 client names, dropping the one seen longest ago', () => {
  let now = 1000;
  const limits = createHeadsUpLimits({ now: () => now });
  for (let i = 0; i < 201; i += 1) {
    now += 1;
    limits.take(`app-${i}`);
  }
  const names = limits.seen().map((s) => s.name);
  expect(names).toHaveLength(200);
  expect(names).not.toContain('app-0');
  expect(names).toContain('app-200');
});
