// middleware/idempotency.js
// Idempotency-key middleware for POST and PATCH endpoints.
// Derives a DB key from userId + method + path + body hash.
// On replay (same key within 24 h), returns the cached response immediately.
// On first use, stores the response after the handler completes.

const crypto = require('crypto');
const db = require('../config/db');

const IDEMPOTENCY_TTL = "INTERVAL '24 hours'";

/**
 * Express middleware — applies to POST and PATCH only.
 * Skips if the X-Idempotency-Key header is absent.
 */
const idempotency = async (req, res, next) => {
  if (req.method !== 'POST' && req.method !== 'PATCH') {
    return next();
  }

  const clientKey = req.headers['x-idempotency-key'] || req.headers['idempotency-key'];
  if (!clientKey) {
    return next();
  }

  const userId = req.usuario ? req.usuario.id : 'anonymous';
  const bodyHash = crypto.createHash('sha256').update(JSON.stringify(req.body)).digest('hex');
  const dbKey = `${userId}:${req.method}:${req.path}:${bodyHash}`;

  try {
    // Check for an existing (non-expired) key
    const { rows } = await db.query(
      `SELECT response_status, response_body FROM idempotency_keys
       WHERE idempotency_key = $1 AND created_at > NOW() - ${IDEMPOTENCY_TTL}`,
      [dbKey]
    );

    if (rows.length > 0) {
      const { response_status, response_body } = rows[0];
      return res.status(response_status).json(response_body);
    }

    // Intercept res.json to capture and persist the response after the handler runs
    const originalJson = res.json.bind(res);
    res.json = function (data) {
      const status = res.statusCode;

      // Fire-and-forget store — do not block the response
      db.query(
        `INSERT INTO idempotency_keys (idempotency_key, response_status, response_body)
         VALUES ($1, $2, $3)
         ON CONFLICT (idempotency_key) DO UPDATE
           SET response_status = EXCLUDED.response_status,
               response_body = EXCLUDED.response_body,
               created_at = NOW()`,
        [dbKey, status, data]
      ).catch(() => {
        // Silently ignore storage errors — the HTTP response was already sent
      });

      return originalJson(data);
    };

    next();
  } catch (err) {
    next(err);
  }
};

module.exports = idempotency;
