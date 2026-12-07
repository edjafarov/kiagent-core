/**
 * Which errors say "the extension's process is gone": it exited, was stopped
 * by the platform, or is not running. Recognised by the identity of the error
 * object the platform itself made, never by a `code` or a message: an
 * extension can throw an error carrying any code, and its errors are rebuilt
 * on this side as new objects, so none of them can ever be in this set.
 */
const gone = new WeakSet<object>();

export function markGone<E extends Error>(error: E): E {
  gone.add(error);
  return error;
}

export function isHostGone(error: unknown): boolean {
  return typeof error === 'object' && error !== null && gone.has(error);
}
