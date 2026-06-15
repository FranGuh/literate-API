// config/logger.js
// Pino logger singleton — structured JSON logging.
// Level controlled by LOG_LEVEL env var (default: 'info').

const pino = require('pino');

// pino-http nests request headers under `req.headers`, so the `req.` prefix is
// REQUIRED for redaction to take effect. Without it, the Authorization header
// (a live JWT) would be serialized in cleartext on every request.
const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["x-idempotency-key"]',
      'req.headers["x-api-key"]',
    ],
    censor: '[REDACTED]',
  },
});

module.exports = logger;
