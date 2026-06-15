// index.js

const app = require('./app');
const logger = require('./config/logger');
const db = require('./config/db');

// --- Startup validation (fail-fast before binding the port) ---
// A missing/weak secret or DB URL must crash at boot, not silently mid-request.
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET || JWT_SECRET.length < 16) {
  logger.fatal('JWT_SECRET is missing or too short (min 16 chars). Refusing to start.');
  process.exit(1);
}
if (!process.env.DB_URL) {
  logger.fatal('DB_URL is missing. Refusing to start.');
  process.exit(1);
}

const port = process.env.PORT || 4000;

const server = app.listen(port, () => {
  logger.info({ port }, 'Server started');
});

// Surface bind-time failures (port in use, insufficient privileges) clearly.
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    logger.fatal({ port }, 'Port already in use. Cannot start server.');
  } else if (err.code === 'EACCES') {
    logger.fatal({ port }, 'Insufficient privileges to bind port.');
  } else {
    logger.fatal({ err }, 'Server error');
  }
  process.exit(1);
});

// --- Idempotency key cleanup ---
// Hourly sweep of expired idempotency keys (TTL: 24h).
// NOTE: in a multi-instance deployment, every instance would run this. Move it
// to a single external scheduled job (e.g. pg_cron or a dedicated worker) so the
// DELETE runs exactly once per interval.
const CLEANUP_INTERVAL_MS = 3_600_000; // 1 hour
const cleanupInterval = setInterval(() => {
  db.query("DELETE FROM idempotency_keys WHERE created_at < now() - interval '24 hours'").catch(
    (err) => logger.error({ err }, 'Idempotency key cleanup failed')
  );
}, CLEANUP_INTERVAL_MS);
cleanupInterval.unref();

// --- Graceful Shutdown ---
// On SIGTERM/SIGINT: stop accepting new connections, wait up to 10s for
// existing requests to drain, close the database pool, then exit.

const SHUTDOWN_TIMEOUT_MS = 10_000;

const shutdown = (signal) => {
  logger.info({ signal }, 'Shutdown signal received — draining connections');

  clearInterval(cleanupInterval);

  server.close(async () => {
    logger.info('HTTP server closed — all connections drained');

    try {
      await db.pool.end();
      logger.info('Database pool closed');
    } catch (err) {
      logger.error({ err }, 'Error closing database pool');
    }

    process.exit(0);
  });

  // Force exit if graceful shutdown exceeds timeout.
  setTimeout(async () => {
    logger.error({ timeout: SHUTDOWN_TIMEOUT_MS }, 'Forced shutdown after timeout');
    try {
      await db.pool.end();
    } catch {
      // Best-effort — we are exiting non-zero regardless.
    }
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// --- Process-level safety nets ---
// On a truly unexpected error the process state is unreliable, so we log and
// exit hard rather than attempting the full graceful drain.
process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'Uncaught exception — exiting');
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  logger.fatal({ err: reason }, 'Unhandled promise rejection — exiting');
  process.exit(1);
});
