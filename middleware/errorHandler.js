// middleware/errorHandler.js
// Centralized Express error handler — MUST be registered LAST in the middleware stack.
// Maps known error types to HTTP responses and hides internal details in production.

const { AppError } = require('../src/errors/AppError');
const logger = require('../config/logger');

/**
 * Express error-handling middleware (4-arg signature).
 * Express detects this as an error handler by the 4 parameters.
 */
// Node/network-level connection error codes that indicate the DB is unreachable.
const CONNECTION_ERROR_CODES = new Set([
  // Node/network codes
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENOTFOUND',
  // pg SQLSTATEs: connection failures + cannot-connect-now + too-many-connections
  '08006',
  '08001',
  '08004',
  '57P03',
  '53300',
]);

// Substrings that identify pool acquisition timeouts which arrive WITHOUT a code
// (e.g. node-postgres throws a plain Error on pool timeout). Matched only as a
// last resort, when no statusCode and no known error code applied.
const POOL_TIMEOUT_HINTS = ['connection terminated', 'timeout exceeded', 'pool'];

const isConnectionError = (err) => {
  if (err.code && CONNECTION_ERROR_CODES.has(err.code)) {
    return true;
  }
  // Guarded message match: only when there is no statusCode and no code at all,
  // so we never reclassify an already-typed error as a connection failure.
  if (!err.statusCode && !err.code && typeof err.message === 'string') {
    const message = err.message.toLowerCase();
    return POOL_TIMEOUT_HINTS.some((hint) => message.includes(hint));
  }
  return false;
};

// eslint-disable-next-line no-unused-vars
const errorHandler = (err, req, res, _next) => {
  // Pick log level by error class: operational 4xx errors are expected and must
  // not pollute the error stream, otherwise they mask real 5xx incidents.
  const isOperational4xx =
    err instanceof AppError &&
    err.isOperational &&
    err.statusCode >= 400 &&
    err.statusCode < 500;
  const logPayload = { err, reqId: req.id };
  if (isOperational4xx) {
    logger.warn(logPayload, 'Operational error');
  } else {
    logger.error(logPayload, 'Unhandled error');
  }

  // --- Known AppError instances ---
  if (err instanceof AppError) {
    return res.status(err.statusCode).json({ error: err.message });
  }

  // --- Zod validation errors ---
  if (err.name === 'ZodError') {
    const fieldErrors = {};
    for (const issue of err.issues) {
      const field = issue.path.join('.');
      fieldErrors[field] = issue.message;
    }
    return res.status(400).json({ errors: fieldErrors });
  }

  // --- Multer upload errors (size / unexpected field) ---
  if (err.name === 'MulterError') {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'File too large.' });
    }
    return res.status(400).json({ error: 'Invalid file upload.' });
  }

  // --- Oversized request body (body-parser entity.too.large) -> 413 ---
  // express.json({ limit }) raises this before any handler runs. Map it to a
  // clean 413 instead of leaking body-parser's internal message via the fallback.
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request body too large.' });
  }

  // --- PostgreSQL unique violation ---
  if (err.code === '23505') {
    return res.status(409).json({ error: 'A record with that value already exists.' });
  }

  // --- PostgreSQL foreign-key violation ---
  if (err.code === '23503') {
    return res.status(400).json({ error: 'Referenced record does not exist.' });
  }

  // --- DB unreachable / connection failures -> 503 (retriable) ---
  // Placed before the generic fallback so transient pg/network failures map to a
  // retriable 503 with Retry-After instead of a non-retriable 500.
  if (isConnectionError(err)) {
    res.set('Retry-After', '5');
    return res.status(503).json({ error: 'Service temporarily unavailable.' });
  }

  // --- Unknown / unexpected errors ---
  const isProduction = process.env.NODE_ENV === 'production';
  res.status(err.statusCode || 500).json({
    error: isProduction ? 'Internal server error' : err.message || 'Internal server error',
  });
};

module.exports = errorHandler;
