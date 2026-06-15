// middleware/errorHandler.js
// Centralized Express error handler — MUST be registered LAST in the middleware stack.
// Maps known error types to HTTP responses and hides internal details in production.

const { AppError } = require('../src/errors/AppError');
const logger = require('../config/logger');

/**
 * Express error-handling middleware (4-arg signature).
 * Express detects this as an error handler by the 4 parameters.
 */
// eslint-disable-next-line no-unused-vars
const errorHandler = (err, req, res, _next) => {
  // Structured error log with correlation ID
  logger.error({ err, reqId: req.id }, 'Unhandled error');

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

  // --- PostgreSQL unique violation ---
  if (err.code === '23505') {
    return res.status(409).json({ error: 'A record with that value already exists.' });
  }

  // --- PostgreSQL foreign-key violation ---
  if (err.code === '23503') {
    return res.status(400).json({ error: 'Referenced record does not exist.' });
  }

  // --- Unknown / unexpected errors ---
  const isProduction = process.env.NODE_ENV === 'production';
  res.status(err.statusCode || 500).json({
    error: isProduction ? 'Internal server error' : err.message || 'Internal server error',
  });
};

module.exports = errorHandler;
