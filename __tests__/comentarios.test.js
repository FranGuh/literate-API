// __tests__/comentarios.test.js
// Mock-based tests for comment CRUD + likes endpoints.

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
// GET /api/comentarios/proyecto/:id
// =============================================================================

describe('GET /api/comentarios/proyecto/:id', () => {
  it('returns paginated comments for a project', async () => {
    const comment = factories.createTestComentario();
    db.query
      .mockResolvedValueOnce({ rows: [comment], rowCount: 1 }) // comments query
      .mockResolvedValueOnce({ rows: [{ count: '1' }], rowCount: 1 }); // count

    const res = await request(app).get('/api/comentarios/proyecto/1');

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].mensaje).toBe('Great project!');
    expect(res.body.pagina).toBe(1);
  });

  it('returns empty data when no comments exist', async () => {
    db.query
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [{ count: '0' }], rowCount: 1 });

    const res = await request(app).get('/api/comentarios/proyecto/1');

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toEqual([]);
    expect(res.body.totalComentarios).toBe(0);
  });

  it('respects page and limit query params', async () => {
    db.query
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [{ count: '0' }], rowCount: 1 });

    await request(app).get('/api/comentarios/proyecto/1?page=2&limit=5');

    expect(db.query.mock.calls[0][1]).toEqual(['1', 5, 5]); // id, limit=5, offset=5
  });
});

// =============================================================================
// POST /api/comentarios
// =============================================================================

describe('POST /api/comentarios', () => {
  it('creates a top-level comment', async () => {
    const comment = factories.createTestComentario();
    db.queryWithAudit.mockResolvedValueOnce({ rows: [comment], rowCount: 1 });

    const res = await request(app)
      .post('/api/comentarios')
      .set('Authorization', 'Bearer fake-token')
      .send({ proyectoId: 1, mensaje: 'Great project!' });

    expect(res.statusCode).toBe(201);
    expect(res.body.data.mensaje).toBe('Great project!');
  });

  it('creates a reply comment with parentId', async () => {
    const reply = factories.createTestComentario({ id: 2, mensaje: 'Thanks!', parent_id: 1 });
    db.queryWithAudit.mockResolvedValueOnce({ rows: [reply], rowCount: 1 });

    const res = await request(app)
      .post('/api/comentarios')
      .set('Authorization', 'Bearer fake-token')
      .send({ proyectoId: 1, mensaje: 'Thanks!', parentId: 1 });

    expect(res.statusCode).toBe(201);
    expect(res.body.data.parent_id).toBe(1);
  });

  it('returns 400 when proyectoId is missing', async () => {
    const res = await request(app)
      .post('/api/comentarios')
      .set('Authorization', 'Bearer fake-token')
      .send({ mensaje: 'No project' });

    expect(res.statusCode).toBe(400);
  });

  it('returns 400 when mensaje is missing', async () => {
    const res = await request(app)
      .post('/api/comentarios')
      .set('Authorization', 'Bearer fake-token')
      .send({ proyectoId: 1 });

    expect(res.statusCode).toBe(400);
  });

  it('returns 401 without auth token', async () => {
    const res = await request(app)
      .post('/api/comentarios')
      .send({ proyectoId: 1, mensaje: 'Test' });

    expect(res.statusCode).toBe(401);
  });
});

// =============================================================================
// PATCH /api/comentarios/:id
// =============================================================================

describe('PATCH /api/comentarios/:id', () => {
  it('updates own comment', async () => {
    const updated = factories.createTestComentario({ id: 1, mensaje: 'Updated text' });
    db.queryWithAudit.mockResolvedValueOnce({ rows: [updated], rowCount: 1 });

    const res = await request(app)
      .patch('/api/comentarios/1')
      .set('Authorization', 'Bearer fake-token')
      .send({ mensaje: 'Updated text' });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.mensaje).toBe('Updated text');
  });

  it('returns 404 when comment not found or not owned', async () => {
    db.queryWithAudit.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const res = await request(app)
      .patch('/api/comentarios/999')
      .set('Authorization', 'Bearer fake-token')
      .send({ mensaje: 'Nope' });

    expect(res.statusCode).toBe(404);
  });
});

// =============================================================================
// DELETE /api/comentarios/:id
// =============================================================================

describe('DELETE /api/comentarios/:id', () => {
  it('deletes own comment', async () => {
    db.queryWithAudit.mockResolvedValueOnce({ rows: [], rowCount: 1 });

    const res = await request(app)
      .delete('/api/comentarios/1')
      .set('Authorization', 'Bearer fake-token');

    expect(res.statusCode).toBe(200);
    expect(res.body.message).toContain('deleted');
  });

  it('returns 404 when comment not found or not owned', async () => {
    db.queryWithAudit.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const res = await request(app)
      .delete('/api/comentarios/999')
      .set('Authorization', 'Bearer fake-token');

    expect(res.statusCode).toBe(404);
  });
});

// =============================================================================
// POST /api/comentarios/:id/like
// =============================================================================

describe('POST /api/comentarios/:id/like', () => {
  it('removes like when already liked', async () => {
    db.queryWithAudit.mockResolvedValueOnce({ rows: [], rowCount: 1 });

    const res = await request(app)
      .post('/api/comentarios/1/like')
      .set('Authorization', 'Bearer fake-token');

    expect(res.statusCode).toBe(200);
    expect(res.body.message).toContain('removed');
  });

  it('adds like when not previously liked', async () => {
    db.queryWithAudit
      .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // delete
      .mockResolvedValueOnce({ rows: [], rowCount: 1 }); // insert

    const res = await request(app)
      .post('/api/comentarios/1/like')
      .set('Authorization', 'Bearer fake-token');

    expect(res.statusCode).toBe(201);
    expect(res.body.message).toContain('added');
  });

  it('returns 401 without auth token', async () => {
    const res = await request(app).post('/api/comentarios/1/like');

    expect(res.statusCode).toBe(401);
  });
});

