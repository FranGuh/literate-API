// index.js

const app = require('./app');
const logger = require('./config/logger');
const db = require('./config/db');

const port = process.env.PORT || 4000;

const server = app.listen(port, () => {
  logger.info({ port }, 'Server started');
});

// --- Graceful Shutdown ---
// On SIGTERM/SIGINT: stop accepting new connections, wait up to 10s for
// existing requests to drain, close the database pool, then exit.

const SHUTDOWN_TIMEOUT_MS = 10_000;

const shutdown = (signal) => {
  logger.info({ signal }, 'Shutdown signal received — draining connections');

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

  // Force exit if graceful shutdown exceeds timeout
  setTimeout(() => {
    logger.error({ timeout: SHUTDOWN_TIMEOUT_MS }, 'Forced shutdown after timeout');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS).unref();
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
