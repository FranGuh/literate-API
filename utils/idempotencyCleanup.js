// utils/idempotencyCleanup.js
// Sweeps expired idempotency_keys rows behind a transaction-scoped advisory lock.
// pg_try_advisory_xact_lock ensures at most one instance executes the DELETE per
// tick in a horizontally-scaled deployment; the lock is automatically released
// when the implicit single-statement transaction ends, so it is pool-safe.

const db = require('../config/db');

// Stable arbitrary key used to identify this sweep across all instances.
const SWEEP_ADVISORY_LOCK_KEY = 4815162342;

// Must match TTL_HOURS in middleware/idempotency.js.
const TTL_HOURS = 24;

const cleanupExpiredIdempotencyKeys = () =>
  db.query(
    `WITH sweep_lock AS (SELECT pg_try_advisory_xact_lock($1) AS acquired)
     DELETE FROM idempotency_keys
     WHERE created_at < now() - interval '${TTL_HOURS} hours'
       AND (SELECT acquired FROM sweep_lock)`,
    [SWEEP_ADVISORY_LOCK_KEY]
  );

module.exports = { cleanupExpiredIdempotencyKeys, SWEEP_ADVISORY_LOCK_KEY, TTL_HOURS };
