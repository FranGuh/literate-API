// __tests__/tecnologias.test.js
// Mock-based tests for tecnologia CRUD endpoints.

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
// GET /api/tecnologias
// =============================================================================

describe('GET /api/tecnologias', () => {
  it('returns empty array when no technologies exist', async () => {
    // Run FIRST while module-level cache is empty
    db.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const res = await request(app).get('/api/tecnologias');

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('returns all technologies (after cache invalidation)', async () => {
    // Invalidate the module-level cache by creating a tech (POST sets cache = null)
    db.queryWithAudit.mockResolvedValueOnce({
      rows: [factories.createTestTecnologia({ id: 0, nombre: '_invalidate' })],
      rowCount: 1,
    });
    await request(app)
      .post('/api/tecnologias')
      .set('Authorization', 'Bearer fake-token')
      .send({ nombre: '_invalidate' });

    // Now GET queries fresh
    const techs = [
      factories.createTestTecnologia({ id: 1, nombre: 'Node.js' }),
      factories.createTestTecnologia({ id: 2, nombre: 'React' }),
    ];
    db.query.mockResolvedValueOnce({ rows: techs, rowCount: 2 });

    const res = await request(app).get('/api/tecnologias');

    expect(res.statusCode).toBe(200);
    expect(res.body).toHaveLength(2);
    expect(res.body[0].nombre).toBe('Node.js');
  });
});

// =============================================================================
// POST /api/tecnologias
// =============================================================================

describe('POST /api/tecnologias', () => {
  it('creates a new technology', async () => {
    const tech = factories.createTestTecnologia({ id: 1, nombre: 'Python' });
    db.queryWithAudit.mockResolvedValueOnce({ rows: [tech], rowCount: 1 });

    const res = await request(app)
      .post('/api/tecnologias')
      .set('Authorization', 'Bearer fake-token')
      .send({ nombre: 'Python' });

    expect(res.statusCode).toBe(201);
    expect(res.body.data.nombre).toBe('Python');
  });

  it('returns 400 when nombre is missing', async () => {
    const res = await request(app)
      .post('/api/tecnologias')
      .set('Authorization', 'Bearer fake-token')
      .send({});

    expect(res.statusCode).toBe(400);
  });

  it('returns 401 without auth token', async () => {
    const res = await request(app)
      .post('/api/tecnologias')
      .send({ nombre: 'Python' });

    expect(res.statusCode).toBe(401);
  });

  it('returns 409 on duplicate name (PG 23505)', async () => {
    const err = new Error('duplicate key');
    err.code = '23505';
    db.queryWithAudit.mockRejectedValueOnce(err);

    const res = await request(app)
      .post('/api/tecnologias')
      .set('Authorization', 'Bearer fake-token')
      .send({ nombre: 'Duplicate' });

    expect(res.statusCode).toBe(409);
  });
});

// =============================================================================
// PATCH /api/tecnologias/:id
// =============================================================================

describe('PATCH /api/tecnologias/:id', () => {
  it('updates a technology name', async () => {
    const updated = factories.createTestTecnologia({ id: 1, nombre: 'TypeScript' });
    db.queryWithAudit.mockResolvedValueOnce({ rows: [updated], rowCount: 1 });

    const res = await request(app)
      .patch('/api/tecnologias/1')
      .set('Authorization', 'Bearer fake-token')
      .send({ nombre: 'TypeScript' });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.nombre).toBe('TypeScript');
  });

  it('returns 404 when technology not found', async () => {
    db.queryWithAudit.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const res = await request(app)
      .patch('/api/tecnologias/999')
      .set('Authorization', 'Bearer fake-token')
      .send({ nombre: 'Ghost' });

    expect(res.statusCode).toBe(404);
  });

  it('returns 400 when nombre is missing', async () => {
    const res = await request(app)
      .patch('/api/tecnologias/1')
      .set('Authorization', 'Bearer fake-token')
      .send({});

    expect(res.statusCode).toBe(400);
  });
});

// =============================================================================
// DELETE /api/tecnologias/:id
// =============================================================================

describe('DELETE /api/tecnologias/:id', () => {
  it('deletes a technology', async () => {
    db.queryWithAudit.mockResolvedValueOnce({ rows: [], rowCount: 1 });

    const res = await request(app)
      .delete('/api/tecnologias/1')
      .set('Authorization', 'Bearer fake-token');

    expect(res.statusCode).toBe(200);
    expect(res.body.message).toContain('deleted');
  });

  it('returns 404 when technology not found', async () => {
    db.queryWithAudit.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const res = await request(app)
      .delete('/api/tecnologias/999')
      .set('Authorization', 'Bearer fake-token');

    expect(res.statusCode).toBe(404);
  });

  it('returns 400 on FK violation (PG 23503)', async () => {
    const err = new Error('foreign key');
    err.code = '23503';
    db.queryWithAudit.mockRejectedValueOnce(err);

    const res = await request(app)
      .delete('/api/tecnologias/1')
      .set('Authorization', 'Bearer fake-token');

    expect(res.statusCode).toBe(400);
  });
});

