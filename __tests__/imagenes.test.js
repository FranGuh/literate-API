// __tests__/imagenes.test.js
// Mock-based tests for image endpoints: serve, update alt text, delete.

// === HOISTED MOCKS ===
jest.mock('../config/db');
jest.mock('../config/storage');
jest.mock('jsonwebtoken');
jest.mock('bcryptjs');
const { Readable } = require('stream');

jest.mock('fs', () => ({
  ...jest.requireActual('fs'),
  existsSync: jest.fn(),
}));

const db = require('../config/db');
const { getStorage } = require('../config/storage');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const fs = require('fs');

const storageMock = {
  store: jest.fn(),
  delete: jest.fn(),
  getUrl: jest.fn(),
};
getStorage.mockReturnValue(storageMock);

const factories = require('../test-helpers/factories');

const setupDefaults = () => {
  db.query.mockReset().mockResolvedValue({ rows: [], rowCount: 0 });
  db.queryWithAudit.mockReset().mockResolvedValue({ rows: [], rowCount: 0 });
  db.getClient.mockReset().mockResolvedValue({
    query: jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
    release: jest.fn(),
  });
  if (!db.pool) db.pool = { end: jest.fn() };

  storageMock.store.mockReset().mockResolvedValue('/uploads/test.webp');
  storageMock.delete.mockReset().mockResolvedValue(undefined);
  storageMock.getUrl.mockReset().mockReturnValue('/uploads/test.webp');

  jwt.verify.mockReset().mockReturnValue({ usuario: { id: 1 } });
  jwt.sign.mockReset().mockImplementation((_p, _s, _o, cb) => {
    if (cb) cb(null, 'mock-jwt-token');
  });

  bcrypt.genSalt.mockReset().mockResolvedValue('mocksalt');
  bcrypt.hash.mockReset().mockResolvedValue('mockhash');
  bcrypt.compare.mockReset().mockResolvedValue(true);

  fs.existsSync.mockReset().mockReturnValue(true);
};

setupDefaults();

const request = require('supertest');
const app = require('../app');

beforeEach(setupDefaults);

// =============================================================================
// GET /api/imagenes/:filename — serve image file
// =============================================================================

describe('GET /api/imagenes/:filename', () => {
  it('serves an existing image file', async () => {
    // Use real fs for sendFile (only existsSync is mocked)
    fs.existsSync.mockReturnValue(true);

    const res = await request(app).get('/api/imagenes/test-serve.webp');

    // Express sendFile uses real fs internally — file must exist on disk
    expect(res.statusCode).toBe(200);
  });

  it('returns 404 when file does not exist', async () => {
    fs.existsSync.mockReturnValue(false);

    const res = await request(app).get('/api/imagenes/nonexistent.webp');

    expect(res.statusCode).toBe(404);
    expect(res.body.error).toBe('File not found.');
  });

  it('sanitizes filename to prevent path traversal', async () => {
    fs.existsSync.mockReturnValue(true);

    const res = await request(app).get('/api/imagenes/../../../etc/passwd');

    // path.basename should strip traversal, resulting in 'passwd'
    // which doesn't exist, returning 404
    expect(res.statusCode).toBe(404);
  });
});

// =============================================================================
// PATCH /api/imagenes/:id — update alt text
// =============================================================================

describe('PATCH /api/imagenes/:id', () => {
  it('updates alt text of an owned image', async () => {
    const imagen = factories.createTestImagen({ id: 1, texto_alt: 'New alt' });
    db.queryWithAudit.mockResolvedValueOnce({ rows: [imagen], rowCount: 1 });

    const res = await request(app)
      .patch('/api/imagenes/1')
      .set('Authorization', 'Bearer fake-token')
      .send({ texto_alt: 'New alt' });

    expect(res.statusCode).toBe(200);
    expect(res.body.data.texto_alt).toBe('New alt');
  });

  it('returns 404 when image not found or not owned', async () => {
    db.queryWithAudit.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const res = await request(app)
      .patch('/api/imagenes/999')
      .set('Authorization', 'Bearer fake-token')
      .send({ texto_alt: 'Nope' });

    expect(res.statusCode).toBe(404);
  });

  it('returns 400 when texto_alt is missing', async () => {
    const res = await request(app)
      .patch('/api/imagenes/1')
      .set('Authorization', 'Bearer fake-token')
      .send({});

    expect(res.statusCode).toBe(400);
  });

  it('returns 401 without auth token', async () => {
    const res = await request(app)
      .patch('/api/imagenes/1')
      .send({ texto_alt: 'Test' });

    expect(res.statusCode).toBe(401);
  });
});

// =============================================================================
// DELETE /api/imagenes/:id — delete image
// =============================================================================

describe('DELETE /api/imagenes/:id', () => {
  it('deletes an owned image and removes file from storage', async () => {
    const imagen = factories.createTestImagen({
      id: 1,
      url: '/uploads/proyectos/1/test.webp',
    });
    db.queryWithAudit.mockResolvedValueOnce({ rows: [imagen], rowCount: 1 });

    const res = await request(app)
      .delete('/api/imagenes/1')
      .set('Authorization', 'Bearer fake-token');

    expect(res.statusCode).toBe(200);
    expect(res.body.message).toContain('deleted');
    expect(storageMock.delete).toHaveBeenCalledWith('proyectos/1/test.webp');
  });

  it('returns 404 when image not found or not owned', async () => {
    db.queryWithAudit.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const res = await request(app)
      .delete('/api/imagenes/999')
      .set('Authorization', 'Bearer fake-token');

    expect(res.statusCode).toBe(404);
  });

  it('returns 401 without auth token', async () => {
    const res = await request(app).delete('/api/imagenes/1');

    expect(res.statusCode).toBe(401);
  });
});

