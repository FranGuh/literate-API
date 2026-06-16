// __tests__/idempotencyCleanup.test.js
// Unit tests for the advisory-lock-guarded idempotency key sweep utility.
// db is mocked; no live DB connection is made.

jest.mock('../config/db');

const db = require('../config/db');
const {
  cleanupExpiredIdempotencyKeys,
  SWEEP_ADVISORY_LOCK_KEY,
} = require('../utils/idempotencyCleanup');

beforeEach(() => {
  db.query.mockReset();
});

describe('cleanupExpiredIdempotencyKeys', () => {
  it('issues exactly one query that uses the advisory lock, deletes expired rows, and returns the result', async () => {
    db.query.mockResolvedValueOnce({ rowCount: 5 });

    const result = await cleanupExpiredIdempotencyKeys();

    expect(db.query).toHaveBeenCalledTimes(1);

    const [sql, params] = db.query.mock.calls[0];
    // Advisory lock guard must be present.
    expect(sql).toContain('pg_try_advisory_xact_lock');
    // The DELETE target must be correct.
    expect(sql).toContain('DELETE FROM idempotency_keys');
    // TTL must match the 24-hour policy.
    expect(sql).toContain("interval '24 hours'");
    // Lock key must be the stable constant.
    expect(params).toEqual([SWEEP_ADVISORY_LOCK_KEY]);

    // The caller receives the query result so it can log rowCount.
    expect(result.rowCount).toBe(5);
  });
});
