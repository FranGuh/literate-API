// middleware/requestLogger.js
// pino-http middleware with automatic correlation IDs.
// Uses X-Request-ID header if present; generates UUID v4 otherwise.
// Attaches req.id and req.log for use by downstream handlers/error handler.

const pinoHttp = require('pino-http');
const crypto = require('crypto');
const logger = require('../config/logger');

const requestLogger = pinoHttp({
  logger,
  genReqId: (req) => req.headers['x-request-id'] || crypto.randomUUID(),
});

module.exports = requestLogger;
