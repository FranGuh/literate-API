// middleware/validate.js
// Generic Zod validation middleware.
// Validates req.body, req.params, and req.query against a Zod schema and — this
// is the load-bearing part — assigns the PARSED (coerced/defaulted/stripped)
// result back so downstream handlers consume the sanitized values.
//
// Express 5 makes req.query and req.params getter-only; assigning to them throws.
// We therefore mirror the validated copies onto req.validatedQuery /
// req.validatedParams. req.body is still writable, so we assign it directly.
//
// GUARD: a schema may legitimately omit the body/params/query section
// (e.g. getComentariosSchema has only params + query). For an omitted section
// the parsed value is `undefined`; a naive assignment would WIPE req.body or
// shadow a section with undefined. We only assign a key when it is present.

/**
 * @param {import('zod').ZodSchema} schema — a Zod schema expecting { body, params, query }
 * @returns {Function} Express middleware
 */
const validate = (schema) => (req, res, next) => {
  try {
    const parsed = schema.parse({
      body: req.body,
      params: req.params,
      query: req.query,
    });

    // Only assign sections the schema actually declared. `!== undefined` keeps
    // an omitted body from wiping the original req.body.
    if (parsed.body !== undefined) {
      req.body = parsed.body;
    }
    if (parsed.query !== undefined) {
      // req.query is getter-only in Express 5 — mirror onto a writable prop.
      req.validatedQuery = parsed.query;
    }
    if (parsed.params !== undefined) {
      // req.params is getter-only in Express 5 — mirror onto a writable prop.
      req.validatedParams = parsed.params;
    }

    next();
  } catch (err) {
    // Forward ZodError to the error handler (maps to 400 with field-level errors)
    next(err);
  }
};

module.exports = validate;
