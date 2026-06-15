// config/db.js
const { Pool } = require('pg');
const logger = require('./logger');
require('dotenv').config({ quiet: true });

const pool = new Pool({
  connectionString: process.env.DB_URL,
  max: 10,
  connectionTimeoutMillis: 5000,
  idleTimeoutMillis: 30000,
  statement_timeout: 10000,
  query_timeout: 10000,
  application_name: 'portfolioapi',
});

// An idle client emitting an error (e.g. the DB dropped the connection) would
// otherwise crash the process. Log it and let the pool evict the bad client.
pool.on('error', (err) => logger.error({ err }, 'Idle pg client error'));

const query = (text, params) => pool.query(text, params);

const getClient = () => pool.connect();

// Runs a write query with audit context (user_id + ip_address) exposed to the
// audit trigger via GUCs. The set_config calls use is_local=TRUE so the GUCs are
// TRANSACTION-LOCAL: Postgres auto-discards them at COMMIT/ROLLBACK. This closes
// the leak window that SESSION-scoped GUCs left open on pooled connections.
const queryWithAudit = async (text, params, req) => {
  const client = await getClient();
  try {
    const userId = req.usuario ? req.usuario.id : null;
    const ipAddress = req.ip;

    await client.query('BEGIN');
    await client.query(
      "SELECT set_config('audit.user_id', $1, true), set_config('audit.ip_address', $2, true)",
      [userId, ipAddress]
    );

    const res = await client.query(text, params);

    await client.query('COMMIT');
    return res;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

module.exports = {
  query,
  queryWithAudit,
  getClient,
  pool,
};
