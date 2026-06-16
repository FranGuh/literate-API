// scripts/cleanup-idempotency-keys.js
// One-shot runner for the idempotency key sweep. Intended for external schedulers
// (system cron, pg_cron wrapper, dedicated worker) that prefer to drive cleanup
// outside the application process instead of relying on the in-process setInterval.

const logger = require('../config/logger');
const db = require('../config/db');
const { cleanupExpiredIdempotencyKeys } = require('../utils/idempotencyCleanup');

(async () => {
  try {
    const result = await cleanupExpiredIdempotencyKeys();
    logger.info({ deleted: result.rowCount }, 'Idempotency key cleanup complete');
    process.exitCode = 0;
  } catch (err) {
    logger.error({ err }, 'Idempotency key cleanup failed');
    process.exitCode = 1;
  } finally {
    await db.pool.end().catch(() => {});
  }
})();
