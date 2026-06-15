// __tests__/helpers/mockDb.js
// Mock database functions with sensible defaults.
// Each test imports db and overrides with mockResolvedValue/mockResolvedValueOnce.

const query = jest.fn();
const queryWithAudit = jest.fn();
const getClient = jest.fn();
const pool = { end: jest.fn() };

// Sensible defaults — each test overrides as needed
query.mockResolvedValue({ rows: [], rowCount: 0 });
queryWithAudit.mockResolvedValue({ rows: [], rowCount: 0 });
getClient.mockResolvedValue({
  query: jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
  release: jest.fn(),
});

/**
 * Reset all mocks and restore defaults.
 * Call in beforeEach to isolate tests.
 */
function resetAll() {
  query.mockReset();
  queryWithAudit.mockReset();
  getClient.mockReset();
  pool.end.mockReset();

  query.mockResolvedValue({ rows: [], rowCount: 0 });
  queryWithAudit.mockResolvedValue({ rows: [], rowCount: 0 });
  getClient.mockResolvedValue({
    query: jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
    release: jest.fn(),
  });
}

module.exports = { query, queryWithAudit, getClient, pool, resetAll };
