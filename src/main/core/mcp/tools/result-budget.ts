/** Maximum UTF-8 bytes of compact JSON in a get/search result's MCP text block. */
const MAX_JSON_RESULT_BYTES = 1024 * 1024;

export function resolveMaxChars(
  value: unknown,
  fallback: number,
  maximum: number,
): number {
  if (value === undefined) return fallback;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > maximum
  ) {
    throw new Error(`max_chars must be an integer from 1 to ${maximum}.`);
  }
  return value;
}

/** Retain a prefix of whole Unicode code points without allocating an array. */
export function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  let chars = 0;
  let end = 0;
  for (const point of text) {
    if (chars === maxChars) return text.slice(0, end);
    chars += 1;
    end += point.length;
  }
  return text;
}

export function ensureJsonResultFits<T>(result: T, advice: string): T {
  // Match registry.ts's compact JSON, including escaped characters, all
  // projected fields and punctuation in nested result arrays.
  if (
    Buffer.byteLength(JSON.stringify(result), 'utf8') > MAX_JSON_RESULT_BYTES
  ) {
    throw new Error(`Result exceeds the 1 MiB JSON response limit. ${advice}`);
  }
  return result;
}
