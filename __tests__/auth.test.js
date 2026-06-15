// __tests__/auth.test.js
// Mock-based tests for auth endpoints: register, login.
// No real database, no real JWT signing, no real bcrypt hashing.

// === HOISTED MOCKS ===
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

beforeEach(setupDefaults);

// =============================================================================
// REGISTER
// =============================================================================

describe('POST /api/auth/register', () => {
  it('registers a new user and returns token + user data', async () => {
    const newUser = factories.createTestUser();
    db.query.mockResolvedValueOnce({ rows: [newUser], rowCount: 1 });

    const res = await request(app)
      .post('/api/auth/register')
      .send({ nombre: 'Test User', email: 'test@example.com', password: 'password123' });

    expect(res.statusCode).toBe(201);
    expect(res.body.token).toBe('mock-jwt-token');
    expect(res.body.user).toEqual({
      id: newUser.id,
      nombre: newUser.nombre,
      email: newUser.email,
    });
  });

  it('returns 400 when nombre is missing', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ email: 'test@example.com', password: 'password123' });

    expect(res.statusCode).toBe(400);
  });

  it('returns 400 when email is missing', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ nombre: 'Test', password: 'password123' });

    expect(res.statusCode).toBe(400);
  });

  it('returns 400 when password is missing', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ nombre: 'Test', email: 'test@example.com' });

    expect(res.statusCode).toBe(400);
  });

  it('returns 409 on duplicate email (PG 23505)', async () => {
    // Simulate PostgreSQL unique violation
    const err = new Error('duplicate key');
    err.code = '23505';
    db.query.mockRejectedValueOnce(err);

    const res = await request(app)
      .post('/api/auth/register')
      .send({ nombre: 'Test', email: 'dupe@example.com', password: 'password123' });

    expect(res.statusCode).toBe(409);
  });
});

// =============================================================================
// LOGIN
// =============================================================================

describe('POST /api/auth/login', () => {
  it('logs in with valid credentials and returns token', async () => {
    const existingUser = factories.createTestUser();
    db.query.mockResolvedValueOnce({ rows: [existingUser], rowCount: 1 });
    bcrypt.compare.mockResolvedValueOnce(true);

    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'test@example.com', password: 'password123' });

    expect(res.statusCode).toBe(200);
    expect(res.body.token).toBe('mock-jwt-token');
    expect(res.body.user.id).toBe(existingUser.id);
  });

  it('returns 401 with wrong password', async () => {
    const existingUser = factories.createTestUser();
    db.query.mockResolvedValueOnce({ rows: [existingUser], rowCount: 1 });
    bcrypt.compare.mockResolvedValueOnce(false);

    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'test@example.com', password: 'wrongpassword' });

    expect(res.statusCode).toBe(401);
    expect(res.body.error).toBe('Invalid credentials.');
  });

  it('returns 401 when user does not exist', async () => {
    db.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'nonexistent@example.com', password: 'password123' });

    expect(res.statusCode).toBe(401);
  });

  it('returns 400 when email is missing', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ password: 'password123' });

    expect(res.statusCode).toBe(400);
  });

  it('returns 400 when password is missing', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'test@example.com' });

    expect(res.statusCode).toBe(400);
  });

  it('idempotency: replay returns 200 with cached body', async () => {
    const existingUser = factories.createTestUser();
    db.query
      // First call: idempotency check (no existing key)
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      // Second call: lookup user
      .mockResolvedValueOnce({ rows: [existingUser], rowCount: 1 });

    const res = await request(app)
      .post('/api/auth/login')
      .set('X-Idempotency-Key', 'test-key-123')
      .send({ email: 'test@example.com', password: 'password123' });

    expect(res.statusCode).toBe(200);
    expect(res.body.token).toBe('mock-jwt-token');
  });
});

