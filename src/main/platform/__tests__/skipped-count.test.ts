import { clampSkippedCount } from '../skipped-count';

describe('clampSkippedCount', () => {
  it.each([
    [0, 0],
    [7, 7],
    [10_000, 10_000],
    [10_001, 10_000],
    [1e300, 10_000],
    [Infinity, 0],
    [-5, 0],
    [3.9, 3],
    [NaN, 0],
    ['12', 0],
    [null, 0],
    [undefined, 0],
    [{ valueOf: (): number => 5 }, 0],
  ])('%p becomes %p', (input, expected) => {
    expect(clampSkippedCount(input)).toBe(expected);
  });
});
