// __tests__/upload.test.js
// Mock-based tests for image upload endpoint.

// === HOISTED MOCKS ===
jest.mock('../config/db');
jest.mock('../config/storage');
jest.mock('jsonwebtoken');
jest.mock('bcryptjs');

const db = require('../config/db');
const { getStorage } = require('../config/storage');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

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
};

setupDefaults();

const request = require('supertest');
const app = require('../app');

beforeEach(setupDefaults);

// =============================================================================
// POST /api/upload/image/:projectId
// =============================================================================

describe('POST /api/upload/image/:projectId', () => {
  it('uploads an image and stores it', async () => {
    // Mock proyecto ownership check
    db.query.mockResolvedValueOnce({ rows: [{ id: 1 }], rowCount: 1 });
    // Mock storage
    storageMock.store.mockResolvedValueOnce('/uploads/proyectos/1/test.webp');
    // Mock DB insert
    const imagen = factories.createTestImagen();
    db.queryWithAudit.mockResolvedValueOnce({ rows: [imagen], rowCount: 1 });

    const res = await request(app)
      .post('/api/upload/image/1')
      .set('Authorization', 'Bearer fake-token')
      .attach('image', Buffer.from('fake-image-data'), 'test.jpg');

    expect(res.statusCode).toBe(201);
    expect(res.body.message).toContain('uploaded');
    expect(storageMock.store).toHaveBeenCalled();
    // Verify buffer was passed to storage.store
    expect(storageMock.store.mock.calls[0][0]).toBeInstanceOf(Buffer);
  });

  it('returns 400 when no file is attached', async () => {
    const res = await request(app)
      .post('/api/upload/image/1')
      .set('Authorization', 'Bearer fake-token');

    // Multer returns 400 or controller catches missing file
    expect(res.statusCode).toBe(400);
  });

  it('returns 404 when project not found or access denied', async () => {
    db.query.mockResolvedValueOnce({ rows: [], rowCount: 0 });

    const res = await request(app)
      .post('/api/upload/image/999')
      .set('Authorization', 'Bearer fake-token')
      .attach('image', Buffer.from('data'), 'test.jpg');

    expect(res.statusCode).toBe(404);
  });

  it('returns 401 without auth token', async () => {
    const res = await request(app)
      .post('/api/upload/image/1')
      .attach('image', Buffer.from('data'), 'test.jpg');

    expect(res.statusCode).toBe(401);
  });
});

