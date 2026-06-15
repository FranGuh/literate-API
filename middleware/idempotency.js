// middleware/idempotency.js
// Idempotency-key middleware for POST and PATCH endpoints.
// Derives a DB key from userId + method + (baseUrl + path) + body hash.
//
// Concurrency model — reserve-before-execute (atomic):
//   1. Atomically reserve the key with INSERT ... ON CONFLICT DO NOTHING.
//   2. rowCount === 1 → we own the key, run the handler.
//   3. rowCount === 0 → a row already exists:
//        - status 'completed' within TTL  → replay the cached 2xx response.
//        - status 'processing'            → 409, a concurrent request is in flight.
//        - expired (> 24 h)               → treat as new (re-reserve).
//   4. On finish: persist only 2xx (status='completed'); otherwise delete the
//      placeholder so a transient error cannot block the key for 24 h.
//   5. On close WITHOUT a prior finish (client disconnect / aborted response):
//      delete the placeholder — the response was never delivered, so the key
//      must be freed for retry instead of cached as a bogus default-200.

const crypto = require('crypto');
const db = require('../config/db');

const TTL_HOURS = 24;
const IDEMPOTENCY_TTL = `INTERVAL '${TTL_HOURS} hours'`;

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
  // Route scope: bare req.path collides across mounted routers
  // (e.g. /api/proyectos/5/like and /api/comentarios/5/like both have path '/5/like').
  const route = (req.baseUrl || '') + req.path;
  const dbKey = `${userId}:${req.method}:${route}:${bodyHash}`;

  try {
    // Step 1: atomically reserve the key.
    const reservation = await db.query(
      `INSERT INTO idempotency_keys (idempotency_key, status)
       VALUES ($1, 'processing')
       ON CONFLICT DO NOTHING`,
      [dbKey]
    );

    if (reservation.rowCount === 0) {
      // Step 2: a row already exists — inspect it.
      const { rows } = await db.query(
        `SELECT status, response_status, response_body,
                created_at <= NOW() - ${IDEMPOTENCY_TTL} AS expired
         FROM idempotency_keys
         WHERE idempotency_key = $1`,
        [dbKey]
      );

      if (rows.length > 0) {
        const existing = rows[0];

        if (existing.expired) {
          // Stale key — re-reserve it for this request.
          await db.query(
            `UPDATE idempotency_keys
             SET status = 'processing',
                 response_status = NULL,
                 response_body = NULL,
                 created_at = NOW()
             WHERE idempotency_key = $1`,
            [dbKey]
          );
        } else if (existing.status === 'completed') {
          // Replay the cached response.
          return res.status(existing.response_status).json(existing.response_body);
        } else {
          // Another request is processing the same key.
          return res.status(409).json({ error: 'Request in progress.' });
        }
      } else {
        // Row vanished between INSERT and SELECT (e.g. cleanup) — re-reserve.
        await db.query(
          `INSERT INTO idempotency_keys (idempotency_key, status)
           VALUES ($1, 'processing')
           ON CONFLICT (idempotency_key) DO UPDATE
             SET status = 'processing', response_status = NULL,
                 response_body = NULL, created_at = NOW()`,
          [dbKey]
        );
      }
    }

    // We own the placeholder. Capture the response body for persistence.
    let capturedBody;
    const originalJson = res.json.bind(res);
    res.json = function (data) {
      capturedBody = data;
      return originalJson(data);
    };

    // Free the key so it can be retried. Fire-and-forget: the response is
    // already over by the time this runs, so a storage failure is non-fatal.
    const freeKey = () =>
      db.query('DELETE FROM idempotency_keys WHERE idempotency_key = $1', [dbKey]).catch(() => {});

    // Settle the placeholder exactly once when the response ends.
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;

      const status = res.statusCode;
      const isSuccess = status >= 200 && status < 300;

      if (isSuccess) {
        // Persist the cached result. Do NOT refresh created_at — keys must age
        // out at the TTL relative to their original reservation.
        db.query(
          `UPDATE idempotency_keys
           SET status = 'completed', response_status = $2, response_body = $3
           WHERE idempotency_key = $1`,
          [dbKey, status, capturedBody]
        ).catch(() => {
          // Response already sent; storage failure is non-fatal.
        });
      } else {
        // Free the key so a transient failure does not block it for 24 h.
        freeKey();
      }
    };

    // A 'close' WITHOUT a preceding 'finish' means the response was aborted
    // before it was delivered (e.g. the client disconnected mid-request). At
    // that point res.statusCode is still the default 200, so running `settle`
    // would cache a bogus 200/empty body and poison the key for the whole TTL.
    // Free the key instead so the client can safely retry.
    const abort = () => {
      if (settled) return;
      settled = true;
      freeKey();
    };

    res.on('finish', settle);
    res.on('close', abort);

    next();
  } catch (err) {
    next(err);
  }
};

module.exports = idempotency;
