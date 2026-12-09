/** A reconcile pass's own errors carry this prefix (engine reconcilePass). */
export const RECONCILE_ERROR_PREFIX = 'reconcile: ';

/** A live account whose source lists items the index lacks carries this
 *  notice in `lastError` (a reconcile-scoped value, so a healthy pass clears
 *  it). The Sources screen reads it. */
export const LISTING_GAP_PREFIX = `${RECONCILE_ERROR_PREFIX}incomplete: `;
