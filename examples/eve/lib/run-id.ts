import { randomUUID } from 'node:crypto';

/**
 * One nonce per process.
 *
 * `Idempotency-Key` values are replayed by the server for 24 hours per
 * principal, operation and key, so a key derived from eve's call id alone would
 * collide with a different intended write from an earlier run. The same nonce
 * gives the synthetic reference URL a distinct value per run.
 */
export const RUN_ID = randomUUID();
