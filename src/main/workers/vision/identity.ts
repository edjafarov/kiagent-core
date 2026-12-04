/** The vision worker's identity, dependency-free so the stats handler and
 *  tests can derive its ledger consumer without importing the worker. */
// 2: recognition only; descriptions moved to the describe worker. A helper
// device on an older build must not be lent this work.
export const VISION_WORKER = { name: 'vision', version: 2 } as const;
