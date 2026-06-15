// __tests__/proyectos.test.js
// Full mock-based tests for all 8 proyecto endpoints.
// ZERO real DB connections — mock functions control every response.

// === HOISTED MOCKS ===
jest.mock('../config/db');
jest.mock('../config/storage');
jest.mock('jsonwebtoken');
jest.mock('bcryptjs');

const db = require('../config/db');
const { getStorage } = require('../config/storage');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

// === STORAGE MOCK — same reference across tests ===
const storageMock = {
  store: jest.fn(),
  delete: jest.fn(),
  getUrl: jest.fn(),
};
getStorage.mockReturnValue(storageMock);

// === SETUP HELPERS ===
const factories = require('../test-helpers/factories');

const setupDefaults = () => {
  // DB
  db.query.mockReset().mockResolvedValue({ rows: [], rowCount: 0 });
  db.queryWithAudit.mockReset().mockResolvedValue({ rows: [], rowCount: 0 });
  db.getClient.mockReset().mockResolvedValue({
    query: jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
    release: jest.fn(),
  });
  if (!db.pool) db.pool = { end: jest.fn() };

  // Storage
  storageMock.store.mockReset().mockResolvedValue('/uploads/test.webp');
  storageMock.delete.mockReset().mockResolvedValue(undefined);
  storageMock.getUrl.mockReset().mockReturnValue('/uploads/test.webp');

  // JWT
  jwt.verify.mockReset().mockReturnValue({ usuario: { id: 1 } });
  jwt.sign.mockReset().mockImplementation((_p, _s, _o, cb) => {
    if (cb) cb(null, 'mock-jwt-token');
  });

  // Bcrypt
  bcrypt.genSalt.mockReset().mockResolvedValue('mocksalt');
  bcrypt.hash.mockReset().mockResolvedValue('mockhash');
  bcrypt.compare.mockReset().mockResolvedValue(true);
};

setupDefaults();

const request = require('supertest');
const app = require('../app');

beforeEach(setupDefaults);

// =============================================================================
// TESTS
// =============================================================================

describe('GET /api/proyectos', () => {
  it('returns paginated projects with default page/limit', async () => {
    const proyecto = factories.createTestProyecto();
    db.query
      .mockResolvedValueOnce({ rows: [proyecto], rowCount: 1 }) // paginated query
      .mockResolvedValueOnce({ rows: [{ count: '1' }], rowCount: 1 }); // count

    const res = await request(app).get('/api/proyectos');

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({
      data: [proyecto],
      pagina: 1,
      totalPaginas: 1,
      totalProyectos: 1,
    });
  });

  it('returns empty list when no projects exist', async () => {
    db.query
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [{ count: '0' }], rowCount: 1 });

    const res = await request(app).get('/api/proyectos');

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toEqual([]);
    expect(res.body.totalProyectos).toBe(0);
  });

  it('respects custom page and limit query params', async () => {
    db.query
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [{ count: '25' }], rowCount: 1 });

    await request(app).get('/api/proyectos?page=3&limit=5');

    // First query should have limit=5, offset=10
    expect(db.query.mock.calls[0][1]).toEqual([5, 10]);
  });
});

describe('GET /api/proyectos/:id', () => {
  it('returns a single project by id', async () => {
    const proyecto = factories.createTestProyecto();
    db.query.mockResolvedValueOnce({ rows: [proyecto], rowCount: 1 });

    const res = await request(app).get('/api/proyectos/1');

    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual(proyecto);
  });

  it('returns 404 when project not found', async () => {
    db.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const res = await request(app).get('/api/proyectos/999');

    expect(res.statusCode).toBe(404);
    expect(res.body.error).toBe('Project not found.');
  });
});

describe('POST /api/proyectos', () => {
  it('creates a project with valid auth', async () => {
    const proyecto = factories.createTestProyecto({ titulo: 'New Project' });
    db.queryWithAudit.mockResolvedValueOnce({ rows: [proyecto], rowCount: 1 });

    const res = await request(app)
      .post('/api/proyectos')
      .set('Authorization', 'Bearer fake-token')
      .send({ titulo: 'New Project', cuerpo: 'Body text' });

    expect(res.statusCode).toBe(201);
    expect(res.body.message).toContain('created');
    expect(res.body.data.titulo).toBe('New Project');
  });

  it('returns 401 without auth token', async () => {
    const res = await request(app)
      .post('/api/proyectos')
      .send({ titulo: 'Test', cuerpo: 'Body' });

    expect(res.statusCode).toBe(401);
  });

  it('returns 400 when titulo is missing (Zod validation)', async () => {
    const res = await request(app)
      .post('/api/proyectos')
      .set('Authorization', 'Bearer fake-token')
      .send({ cuerpo: 'No title' });

    expect(res.statusCode).toBe(400);
  });
});

describe('PATCH /api/proyectos/:id', () => {
  it('updates a project owned by the authenticated user', async () => {
    const updated = factories.createTestProyecto({ titulo: 'Updated Title' });
    db.queryWithAudit.mockResolvedValueOnce({ rows: [updated], rowCount: 1 });

    const res = await request(app)
      .patch('/api/proyectos/1')
      .set('Authorization', 'Bearer fake-token')
      .send({ titulo: 'Updated Title' });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.titulo).toBe('Updated Title');
  });

  it('returns 404 when project not found or not owned', async () => {
    db.queryWithAudit.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const res = await request(app)
      .patch('/api/proyectos/999')
      .set('Authorization', 'Bearer fake-token')
      .send({ titulo: 'Nope' });

    expect(res.statusCode).toBe(404);
  });

  it('returns 400 when no fields provided', async () => {
    const res = await request(app)
      .patch('/api/proyectos/1')
      .set('Authorization', 'Bearer fake-token')
      .send({});

    expect(res.statusCode).toBe(400);
  });
});

describe('DELETE /api/proyectos/:id', () => {
  it('deletes a project owned by the authenticated user', async () => {
    const proyecto = factories.createTestProyecto();
    db.queryWithAudit.mockResolvedValueOnce({ rows: [proyecto], rowCount: 1 });

    const res = await request(app)
      .delete('/api/proyectos/1')
      .set('Authorization', 'Bearer fake-token');

    expect(res.statusCode).toBe(200);
    expect(res.body.message).toContain('deleted');
  });

  it('returns 404 when project not found or not owned', async () => {
    db.queryWithAudit.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const res = await request(app)
      .delete('/api/proyectos/999')
      .set('Authorization', 'Bearer fake-token');

    expect(res.statusCode).toBe(404);
  });
});

describe('POST /api/proyectos/:proyectoId/like', () => {
  it('removes a like when already liked', async () => {
    // DELETE returns rowCount=1 (like removed)
    db.queryWithAudit.mockResolvedValueOnce({ rows: [], rowCount: 1 });

    const res = await request(app)
      .post('/api/proyectos/1/like')
      .set('Authorization', 'Bearer fake-token');

    expect(res.statusCode).toBe(200);
    expect(res.body.message).toContain('removed');
  });

  it('adds a like when not previously liked', async () => {
    // DELETE returns 0 rows → then INSERT
    db.queryWithAudit
      .mockResolvedValueOnce({ rows: [], rowCount: 0 }) // delete
      .mockResolvedValueOnce({ rows: [], rowCount: 1 }); // insert

    const res = await request(app)
      .post('/api/proyectos/1/like')
      .set('Authorization', 'Bearer fake-token');

    expect(res.statusCode).toBe(201);
    expect(res.body.message).toContain('added');
  });
});

describe('POST /api/proyectos/:proyectoId/tecnologia', () => {
  it('associates a single technology with a project', async () => {
    db.query
      .mockResolvedValueOnce({ rows: [{ id: 1 }], rowCount: 1 }) // check proyecto
      .mockResolvedValueOnce({ rows: [{ id: 5 }], rowCount: 1 }); // check tecnologia
    db.queryWithAudit.mockResolvedValueOnce({ rows: [], rowCount: 1 }); // insert

    const res = await request(app)
      .post('/api/proyectos/1/tecnologia')
      .set('Authorization', 'Bearer fake-token')
      .send({ tecnologiaId: 5 });

    expect(res.statusCode).toBe(201);
  });

  it('returns 404 when project not found', async () => {
    db.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const res = await request(app)
      .post('/api/proyectos/1/tecnologia')
      .set('Authorization', 'Bearer fake-token')
      .send({ tecnologiaId: 5 });

    expect(res.statusCode).toBe(404);
  });

  it('returns 404 when technology not found', async () => {
    db.query
      .mockResolvedValueOnce({ rows: [{ id: 1 }], rowCount: 1 })
      .mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const res = await request(app)
      .post('/api/proyectos/1/tecnologia')
      .set('Authorization', 'Bearer fake-token')
      .send({ tecnologiaId: 999 });

    expect(res.statusCode).toBe(404);
  });
});

describe('POST /api/proyectos/:proyectoId/tecnologias (batch)', () => {
  it('associates multiple technologies at once', async () => {
    const mockClient = {
      query: jest.fn()
        .mockResolvedValueOnce(undefined) // BEGIN
        .mockResolvedValueOnce({ rows: [{ id: 1 }], rowCount: 1 }) // check proyecto
        .mockResolvedValueOnce(undefined) // set_config audit.user_id (is_local=true)
        .mockResolvedValueOnce(undefined) // set_config audit.ip_address (is_local=true)
        .mockResolvedValueOnce({ rows: [{ id: 1 }, { id: 2 }], rowCount: 2 }) // check tecnologias
        .mockResolvedValueOnce({ rows: [{ proyecto_id: 1, tecnologia_id: 1 }, { proyecto_id: 1, tecnologia_id: 2 }], rowCount: 2 }) // insert
        .mockResolvedValueOnce(undefined), // COMMIT
      release: jest.fn(),
    };
    db.getClient.mockResolvedValue(mockClient);

    const res = await request(app)
      .post('/api/proyectos/1/tecnologias')
      .set('Authorization', 'Bearer fake-token')
      .send({ tecnologiaIds: [1, 2] });

    expect(res.statusCode).toBe(201);
    expect(res.body.data).toHaveLength(2);

    // GUCs must be set transaction-local (is_local=true) so audit context does
    // not leak to the next request that reuses this pooled connection.
    const userIdSetConfig = mockClient.query.mock.calls.find(
      (c) => typeof c[0] === 'string' && c[0].includes('audit.user_id')
    );
    const ipSetConfig = mockClient.query.mock.calls.find(
      (c) => typeof c[0] === 'string' && c[0].includes('audit.ip_address')
    );
    expect(userIdSetConfig[0]).toBe("SELECT set_config('audit.user_id', $1, true)");
    expect(ipSetConfig[0]).toBe("SELECT set_config('audit.ip_address', $1, true)");
  });

  it('returns 400 when tecnologiaIds is not an array', async () => {
    const res = await request(app)
      .post('/api/proyectos/1/tecnologias')
      .set('Authorization', 'Bearer fake-token')
      .send({ tecnologiaIds: 'not-an-array' });

    expect(res.statusCode).toBe(400);
  });

  it('returns 404 when one or more technologies not found', async () => {
    const mockClient = {
      query: jest.fn()
        .mockResolvedValueOnce(undefined) // BEGIN
        .mockResolvedValueOnce({ rows: [{ id: 1 }], rowCount: 1 }) // check proyecto
        .mockResolvedValueOnce(undefined) // set_config
        .mockResolvedValueOnce(undefined) // set_config
        .mockResolvedValueOnce({ rows: [{ id: 1 }], rowCount: 1 }) // only 1 found, expected 2
        .mockResolvedValueOnce(undefined), // ROLLBACK
      release: jest.fn(),
    };
    db.getClient.mockResolvedValue(mockClient);

    const res = await request(app)
      .post('/api/proyectos/1/tecnologias')
      .set('Authorization', 'Bearer fake-token')
      .send({ tecnologiaIds: [1, 999] });

    expect(res.statusCode).toBe(404);
  });
});

describe('DELETE /api/proyectos/:proyectoId/tecnologias/:tecnologiaId', () => {
  it('disassociates a technology from a project', async () => {
    db.queryWithAudit.mockResolvedValueOnce({ rows: [], rowCount: 1 });

    const res = await request(app)
      .delete('/api/proyectos/1/tecnologias/5')
      .set('Authorization', 'Bearer fake-token');

    expect(res.statusCode).toBe(200);
  });

  it('returns 404 when association not found', async () => {
    db.queryWithAudit.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const res = await request(app)
      .delete('/api/proyectos/1/tecnologias/999')
      .set('Authorization', 'Bearer fake-token');

    expect(res.statusCode).toBe(404);
  });
});

