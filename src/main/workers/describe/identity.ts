/** The describe worker's identity, dependency-free so the wiring and the
 *  store can derive its ledger consumer without importing the worker. */
export const DESCRIBE_WORKER = { name: 'describe', version: 1 } as const;
