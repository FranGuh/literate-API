// config/db.js
const { Pool } = require('pg');
require('dotenv').config();

const pool = new Pool({
  connectionString: process.env.DB_URL,
});

const query = (text, params) => pool.query(text, params);

const getClient = () => pool.connect();

const queryWithAudit = async (text, params, req) => {
  const client = await getClient();
  try {
    const userId = req.usuario ? req.usuario.id : null;
    const ipAddress = req.ip;

    await client.query(
      "SELECT set_config('audit.user_id', $1, false), set_config('audit.ip_address', $2, false)",
      [userId, ipAddress]
    );

    const res = await client.query(text, params);
    return res;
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
