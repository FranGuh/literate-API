// utils/asyncHandler.js
// Wraps async route handlers so that rejected promises / thrown errors
// are forwarded to Express's error-handling middleware (next(err)).

/**
 * @param {Function} fn — an async route handler (req, res, next) => Promise
 * @returns {Function} middleware that catches errors and calls next(err)
 */
const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

module.exports = asyncHandler;
