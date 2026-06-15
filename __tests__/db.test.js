// __tests__/db.test.js
// Unit tests for config/db.js queryWithAudit — verifies the transaction-local
// audit-context control flow against a mocked pg client. NO real DB.

// Mock pg so requiring config/db.js does not open a real pool.
const mockClient = {
  query: jest.fn(),
  release: jest.fn(),
};

const mockPool = {
  connect: jest.fn().mockResolvedValue(mockClient),
  query: jest.fn(),
  on: jest.fn(),
  end: jest.fn(),
};

jest.mock('pg', () => ({
  Pool: jest.fn(() => mockPool),
}));

const db = require('../config/db');

const fakeReq = { usuario: { id: 42 }, ip: '203.0.113.7' };

beforeEach(() => {
  mockClient.query.mockReset();
  mockClient.release.mockReset();
  mockPool.connect.mockReset().mockResolvedValue(mockClient);
});

describe('queryWithAudit', () => {
  it('runs BEGIN, transaction-local set_config, the query, then COMMIT in order', async () => {
    mockClient.query
      .mockResolvedValueOnce(undefined) // BEGIN
      .mockResolvedValueOnce(undefined) // set_config
      .mockResolvedValueOnce({ rows: [{ id: 1 }], rowCount: 1 }) // user query
      .mockResolvedValueOnce(undefined); // COMMIT

    const result = await db.queryWithAudit('INSERT INTO proyectos DEFAULT VALUES', [], fakeReq);

    const calls = mockClient.query.mock.calls;
    expect(calls).toHaveLength(4);
    expect(calls[0][0]).toBe('BEGIN');

    // set_config must use is_local=TRUE (3rd arg) so GUCs are transaction-local.
    expect(calls[1][0]).toContain('set_config');
    expect(calls[1][0]).toContain('true');
    expect(calls[1][0]).not.toContain('false');
    expect(calls[1][1]).toEqual([42, '203.0.113.7']);

    expect(calls[2][0]).toBe('INSERT INTO proyectos DEFAULT VALUES');
    expect(calls[3][0]).toBe('COMMIT');

    expect(result).toEqual({ rows: [{ id: 1 }], rowCount: 1 });
    expect(mockClient.release).toHaveBeenCalledTimes(1);
  });

  it('passes null user_id when req.usuario is absent', async () => {
    mockClient.query.mockResolvedValue(undefined);

    await db.queryWithAudit('SELECT 1', [], { ip: '198.51.100.1' });

    const setConfigCall = mockClient.query.mock.calls.find((c) => c[0].includes('set_config'));
    expect(setConfigCall[1]).toEqual([null, '198.51.100.1']);
  });

  it('ROLLBACKs and releases the client when the user query fails', async () => {
    const boom = new Error('constraint violation');
    mockClient.query
      .mockResolvedValueOnce(undefined) // BEGIN
      .mockResolvedValueOnce(undefined) // set_config
      .mockRejectedValueOnce(boom) // user query throws
      .mockResolvedValueOnce(undefined); // ROLLBACK

    await expect(db.queryWithAudit('BAD SQL', [], fakeReq)).rejects.toThrow('constraint violation');

    const calls = mockClient.query.mock.calls.map((c) => c[0]);
    expect(calls).toContain('BEGIN');
    expect(calls).toContain('ROLLBACK');
    expect(calls).not.toContain('COMMIT');
    expect(mockClient.release).toHaveBeenCalledTimes(1);
  });

  it('releases the client even if BEGIN itself rejects', async () => {
    mockClient.query
      .mockRejectedValueOnce(new Error('connection lost')) // BEGIN
      .mockResolvedValueOnce(undefined); // ROLLBACK

    await expect(db.queryWithAudit('SELECT 1', [], fakeReq)).rejects.toThrow('connection lost');
    expect(mockClient.release).toHaveBeenCalledTimes(1);
  });
});
