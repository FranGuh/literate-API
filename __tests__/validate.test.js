// __tests__/validate.test.js
// D10 — validation contract. Two layers:
//  1. Unit tests on the validate() middleware directly (parsed output is
//     assigned back; req.validatedQuery / req.validatedParams exposed; req.body
//     is NEVER wiped when the schema omits a body section).
//  2. Integration tests over real routes asserting bounds (oversized strings ->
//     400, over-limit pagination -> 400), the 64kb JSON limit (-> 413), and the
//     multer fileFilter / fileSize behavior (bad mimetype -> 400, too large ->
//     413). DB is mocked exactly like the other suites.

const { z } = require('zod');
const validate = require('../middleware/validate');

// =============================================================================
// UNIT: validate() middleware contract
// =============================================================================

describe('validate() middleware contract', () => {
  const run = (schema, req) =>
    new Promise((resolve) => {
      const next = jest.fn((err) => resolve({ err, req }));
      validate(schema)(req, {}, next);
    });

  it('assigns coerced body back onto req.body', async () => {
    const schema = z.object({
      body: z.object({ n: z.coerce.number().int() }),
    });
    const req = { body: { n: '42' }, params: {}, query: {} };

    const { err } = await run(schema, req);

    expect(err).toBeUndefined();
    expect(req.body.n).toBe(42); // coercion took effect, not the raw '42'
  });

  it('exposes coerced query on req.validatedQuery (req.query stays untouched)', async () => {
    const schema = z.object({
      query: z.object({ page: z.coerce.number().int().default(1) }),
    });
    const original = { page: '5' };
    const req = { body: {}, params: {}, query: original };

    const { err } = await run(schema, req);

    expect(err).toBeUndefined();
    expect(req.validatedQuery).toEqual({ page: 5 });
    // We must NOT mutate req.query — Express 5 makes it a getter-only.
    expect(req.query).toBe(original);
  });

  it('exposes coerced params on req.validatedParams', async () => {
    const schema = z.object({
      params: z.object({ id: z.coerce.number().int() }),
    });
    const req = { body: {}, params: { id: '7' }, query: {} };

    const { err } = await run(schema, req);

    expect(err).toBeUndefined();
    expect(req.validatedParams).toEqual({ id: 7 });
  });

  it('does NOT wipe req.body when the schema omits the body section', async () => {
    // getComentariosSchema-shaped: only params + query, no body key.
    const schema = z.object({
      params: z.object({ id: z.string() }),
      query: z.object({ page: z.coerce.number().int().default(1) }),
    });
    const req = { body: { keep: 'me' }, params: { id: '1' }, query: {} };

    const { err } = await run(schema, req);

    expect(err).toBeUndefined();
    // parsed.body is undefined here; a naive `req.body = parsed.body` would wipe it.
    expect(req.body).toEqual({ keep: 'me' });
  });

  it('forwards a ZodError to next() on invalid input', async () => {
    const schema = z.object({
      body: z.object({ n: z.coerce.number().int().max(10) }),
    });
    const req = { body: { n: '999' }, params: {}, query: {} };

    const { err } = await run(schema, req);

    expect(err).toBeDefined();
    expect(err.name).toBe('ZodError');
  });
});

// =============================================================================
// INTEGRATION: bounds + json limit + upload filter
// =============================================================================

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

describe('String length bounds (D10)', () => {
  it('rejects an oversized titulo with 400', async () => {
    const huge = 'a'.repeat(10_001); // > 10000 long-text bound
    const res = await request(app)
      .post('/api/proyectos')
      .set('Authorization', 'Bearer fake-token')
      .send({ titulo: huge, cuerpo: 'ok' });

    expect(res.statusCode).toBe(400);
    // Should never reach the DB.
    expect(db.queryWithAudit).not.toHaveBeenCalled();
  });

  it('accepts a titulo within bounds', async () => {
    const proyecto = { id: 1, titulo: 'fine', cuerpo: 'ok' };
    db.queryWithAudit.mockResolvedValueOnce({ rows: [proyecto], rowCount: 1 });

    const res = await request(app)
      .post('/api/proyectos')
      .set('Authorization', 'Bearer fake-token')
      .send({ titulo: 'fine', cuerpo: 'ok' });

    expect(res.statusCode).toBe(201);
  });
});

describe('Pagination bounds (D10)', () => {
  it('rejects an over-limit page size with 400', async () => {
    const res = await request(app).get('/api/proyectos?limit=99999');

    expect(res.statusCode).toBe(400);
    expect(db.query).not.toHaveBeenCalled();
  });

  it('rejects a non-positive page with 400', async () => {
    const res = await request(app).get('/api/proyectos?page=0');

    expect(res.statusCode).toBe(400);
  });

  it('coerces page/limit to numbers and uses them in the query', async () => {
    db.query
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [{ count: '0' }], rowCount: 1 });

    await request(app).get('/api/proyectos?page=2&limit=5');

    // limit=5, offset=(2-1)*5=5 — proves controller read coerced numbers.
    expect(db.query.mock.calls[0][1]).toEqual([5, 5]);
  });

  it('applies defaults when pagination is omitted', async () => {
    db.query
      .mockResolvedValueOnce({ rows: [], rowCount: 0 })
      .mockResolvedValueOnce({ rows: [{ count: '0' }], rowCount: 1 });

    const res = await request(app).get('/api/proyectos');

    expect(res.statusCode).toBe(200);
    expect(res.body.pagina).toBe(1);
  });
});

describe('JSON body size limit (D10)', () => {
  it('rejects a >64kb JSON body with 413', async () => {
    const huge = 'x'.repeat(70 * 1024); // 70kb > 64kb limit
    const res = await request(app)
      .post('/api/proyectos')
      .set('Authorization', 'Bearer fake-token')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ titulo: huge, cuerpo: 'ok' }));

    expect(res.statusCode).toBe(413);
  });
});

describe('Upload fileFilter / fileSize (D10)', () => {
  it('rejects a disallowed mimetype with 400 (ValidationError)', async () => {
    const res = await request(app)
      .post('/api/upload/image/1')
      .set('Authorization', 'Bearer fake-token')
      .attach('image', Buffer.from('not-an-image'), {
        filename: 'evil.txt',
        contentType: 'text/plain',
      });

    expect(res.statusCode).toBe(400);
  });

  it('rejects an oversized file with 413 (MulterError LIMIT_FILE_SIZE)', async () => {
    db.query.mockResolvedValueOnce({ rows: [{ id: 1 }], rowCount: 1 });
    const big = Buffer.alloc(11 * 1024 * 1024, 0); // > 10MB limit

    const res = await request(app)
      .post('/api/upload/image/1')
      .set('Authorization', 'Bearer fake-token')
      .attach('image', big, { filename: 'big.jpg', contentType: 'image/jpeg' });

    expect(res.statusCode).toBe(413);
  });
});
