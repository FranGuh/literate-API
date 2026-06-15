// __tests__/loginLimiter.test.js
// Integration tests for the dedicated per-account login brute-force limiter.
// DB is mocked exactly like __tests__/auth.test.js (no live DB / JWT / bcrypt).
//
// The limiter is keyed on (normalized email + client ip) with a low max (5)
// and skipSuccessfulRequests:true. This file lives on its own so the limiter's
// in-memory store is not polluted by other suites' requests.

// === HOISTED MOCKS (mirror auth.test.js) ===
jest.mock('../config/db');
jest.mock('../config/storage');
jest.mock('jsonwebtoken');
jest.mock('bcryptjs');

const db = require('../config/db');
const { getStorage } = require('../config/storage');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

getStorage.mockReturnValue({
  store: jest.fn(),
  delete: jest.fn(),
  getUrl: jest.fn(),
});

const factories = require('../test-helpers/factories');

const setupDefaults = () => {
  db.query.mockReset().mockResolvedValue({ rows: [], rowCount: 0 });
  db.queryWithAudit.mockReset().mockResolvedValue({ rows: [], rowCount: 0 });
  db.getClient.mockReset().mockResolvedValue({
    query: jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
    release: jest.fn(),
  });
  if (!db.pool) db.pool = { end: jest.fn() };

  jwt.verify.mockReset().mockReturnValue({ usuario: { id: 1 } });
  jwt.sign.mockReset().mockImplementation((_p, _s, _o, cb) => {
    if (cb) cb(null, 'mock-jwt-token');
  });

  bcrypt.genSalt.mockReset().mockResolvedValue('mocksalt');
  bcrypt.hash.mockReset().mockResolvedValue('mockhash');
  bcrypt.compare.mockReset().mockResolvedValue(true);
};

setupDefaults();

const request = require('supertest');
const app = require('../app');
const { resetLimiters } = require('../config/rateLimiters');

beforeEach(async () => {
  setupDefaults();
  // Clear accumulated rate-limit counts so each case is isolated (both the
  // broad authLimiter and the per-account loginLimiter share one process).
  await resetLimiters();
});

// Force every login lookup to "user not found" -> 401 Invalid credentials,
// which counts against the limiter (failed request).
const failLogin = () => db.query.mockResolvedValue({ rows: [], rowCount: 0 });

describe('login brute-force limiter (POST /api/auth/login)', () => {
  it('blocks with 429 after 5 failed attempts for the same email+ip', async () => {
    failLogin();
    const email = 'brute-target@example.com';

    // First 5 failed attempts: all 401 (consume the budget).
    for (let i = 0; i < 5; i += 1) {
      const res = await request(app)
        .post('/api/auth/login')
        .send({ email, password: 'wrong-password' });
      expect(res.statusCode).toBe(401);
      expect(res.body.error).toBe('Invalid credentials.');
    }

    // 6th attempt for the SAME email+ip is throttled.
    const blocked = await request(app)
      .post('/api/auth/login')
      .send({ email, password: 'wrong-password' });

    expect(blocked.statusCode).toBe(429);
    expect(blocked.body.error).toMatch(/too many/i);
  });

  it('keys per-account: a different email is not blocked by another account budget', async () => {
    failLogin();

    // Burn the budget for account A.
    for (let i = 0; i < 6; i += 1) {
      await request(app)
        .post('/api/auth/login')
        .send({ email: 'account-a@example.com', password: 'x' });
    }

    // A fresh account on the same ip still gets a normal 401, not 429.
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'account-b@example.com', password: 'x' });

    expect(res.statusCode).toBe(401);
  });

  it('does not consume the budget on a successful login (skipSuccessfulRequests)', async () => {
    const email = 'reset-on-success@example.com';
    const existingUser = factories.createTestUser();

    // Helper to make the next login SUCCEED (user found + password matches).
    const succeedOnce = () => {
      db.query.mockResolvedValueOnce({ rows: [existingUser], rowCount: 1 });
      bcrypt.compare.mockResolvedValueOnce(true);
    };

    // 10 successful logins — far above the max of 5. None should be throttled
    // because skipSuccessfulRequests:true keeps successes off the budget.
    for (let i = 0; i < 10; i += 1) {
      succeedOnce();
      const res = await request(app)
        .post('/api/auth/login')
        .send({ email, password: 'correct-password' });
      expect(res.statusCode).toBe(200);
      expect(res.body.token).toBe('mock-jwt-token');
    }
  });
});
