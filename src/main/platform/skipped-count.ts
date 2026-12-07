const MAX = 10_000;

/** A count an extension child reports about itself, as an integer in
 *  0..10000. Anything that is not a finite number is 0: the value is printed
 *  into a log line, so it must not carry text, NaN or a huge number. */
export function clampSkippedCount(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return 0;
  return Math.min(MAX, Math.max(0, Math.trunc(v)));
}
