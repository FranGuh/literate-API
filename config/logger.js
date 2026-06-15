// config/logger.js
// Pino logger singleton — structured JSON logging.
// Level controlled by LOG_LEVEL env var (default: 'info').

const pino = require('pino');

const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
});

module.exports = logger;
