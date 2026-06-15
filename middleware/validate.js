// middleware/validate.js
// Generic Zod validation middleware.
// Validates req.body, req.params, and req.query against a Zod schema.
// If validation fails, the ZodError is forwarded to the error handler.

/**
 * @param {import('zod').ZodSchema} schema — a Zod schema expecting { body, params, query }
 * @returns {Function} Express middleware
 */
const validate = (schema) => (req, res, next) => {
  try {
    schema.parse({
      body: req.body,
      params: req.params,
      query: req.query,
    });
    next();
  } catch (err) {
    // Forward ZodError to the error handler (maps to 400 with field-level errors)
    next(err);
  }
};

module.exports = validate;
