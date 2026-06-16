// __tests__/idempotency.test.js
// Unit tests for the idempotency middleware (reserve-before-execute).
// db is mocked; req/res are lightweight fakes that emulate the bits the
// middleware relies on (status/json + the 'finish' lifecycle event).

jest.mock('../config/db');

const db = require('../config/db');
const idempotency = require('../middleware/idempotency');

const HEADER = 'x-idempotency-key';

const makeReq = (overrides = {}) => ({
  method: 'POST',
  baseUrl: '/api/proyectos',
  path: '/',
  headers: { [HEADER]: 'key-123' },
  usuario: { id: 7 },
  body: { titulo: 'x' },
  ...overrides,
});

// A fake res that records status/body and lets us fire the 'finish' event,
// the way the real HTTP server does after the response is flushed.
const makeRes = () => {
  const listeners = {};
  const res = {
    statusCode: 200,
    sent: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(data) {
      this.sent = data;
      return this;
    },
    on(event, cb) {
      listeners[event] = listeners[event] || [];
      listeners[event].push(cb);
      return this;
    },
    emit(event) {
      (listeners[event] || []).forEach((cb) => cb());
    },
  };
  return res;
};

beforeEach(() => {
  db.query.mockReset();
});

// Flush microtasks so fire-and-forget persistence promises settle.
const flush = () => new Promise((r) => setImmediate(r));

describe('idempotency middleware — gating', () => {
  it('skips non-POST/PATCH methods', async () => {
    const req = makeReq({ method: 'GET' });
    const next = jest.fn();
    await idempotency(req, makeRes(), next);
    expect(next).toHaveBeenCalled();
    expect(db.query).not.toHaveBeenCalled();
  });

  it('skips when the idempotency header is absent', async () => {
    const req = makeReq({ headers: {} });
    const next = jest.fn();
    await idempotency(req, makeRes(), next);
    expect(next).toHaveBeenCalled();
    expect(db.query).not.toHaveBeenCalled();
  });
});

describe('idempotency middleware — first use', () => {
  it('reserves the key, runs the handler, and persists a 2xx response', async () => {
    db.query
      .mockResolvedValueOnce({ rowCount: 1 }) // reservation wins
      .mockResolvedValueOnce({ rowCount: 1 }); // UPDATE -> completed

    const req = makeReq();
    const res = makeRes();
    const next = jest.fn();

    await idempotency(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);

    // Handler responds 201.
    res.status(201).json({ message: 'created' });
    res.emit('finish');
    await flush();

    // First call = reservation INSERT.
    expect(db.query.mock.calls[0][0]).toContain('INSERT INTO idempotency_keys');
    // Second call = completion UPDATE with the captured body.
    const updateCall = db.query.mock.calls[1];
    expect(updateCall[0]).toContain("status = 'completed'");
    expect(updateCall[1]).toEqual([expect.any(String), 201, { message: 'created' }]);
    // created_at must NOT be refreshed (keys age out at original reservation).
    expect(updateCall[0]).not.toContain('created_at = NOW()');
  });

  it('builds the dedup key from baseUrl + path (route-scoped)', async () => {
    db.query.mockResolvedValueOnce({ rowCount: 1 });

    const req = makeReq({ baseUrl: '/api/comentarios', path: '/5/like' });
    await idempotency(req, makeRes(), jest.fn());

    const reservedKey = db.query.mock.calls[0][1][0];
    expect(reservedKey).toContain('/api/comentarios/5/like');
    expect(reservedKey).not.toBe('7:POST:/5/like:'); // bare path would collide
  });
});

describe('idempotency middleware — concurrency', () => {
  it('returns 409 when an in-flight (processing) row exists', async () => {
    db.query
      .mockResolvedValueOnce({ rowCount: 0 }) // reservation lost
      .mockResolvedValueOnce({ rows: [{ status: 'processing', expired: false }] });

    const req = makeReq();
    const res = makeRes();
    const next = jest.fn();

    await idempotency(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(409);
    expect(res.sent).toEqual({ error: 'Request in progress.' });
  });

  it('replays the cached response when a completed row exists within TTL', async () => {
    db.query
      .mockResolvedValueOnce({ rowCount: 0 }) // reservation lost
      .mockResolvedValueOnce({
        rows: [
          {
            status: 'completed',
            response_status: 201,
            response_body: { message: 'created' },
            expired: false,
          },
        ],
      });

    const req = makeReq();
    const res = makeRes();
    const next = jest.fn();

    await idempotency(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(201);
    expect(res.sent).toEqual({ message: 'created' });
  });

  it('treats an expired row as new (re-reserves and runs the handler)', async () => {
    db.query
      .mockResolvedValueOnce({ rowCount: 0 }) // reservation lost
      .mockResolvedValueOnce({ rows: [{ status: 'completed', expired: true }] })
      .mockResolvedValueOnce({ rowCount: 1 }); // UPDATE back to processing

    const req = makeReq();
    const res = makeRes();
    const next = jest.fn();

    await idempotency(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    // Third call re-reserves the stale key.
    expect(db.query.mock.calls[2][0]).toContain("status = 'processing'");
  });

  it('re-reserves via ON CONFLICT DO UPDATE when the row vanishes between INSERT and SELECT', async () => {
    // Simulates the cleanup window: INSERT conflicts (rowCount 0), but by the
    // time the follow-up SELECT runs the row is gone (rows: []). The middleware
    // must upsert a new placeholder and still hand off to the handler.
    db.query
      .mockResolvedValueOnce({ rowCount: 0 }) // reservation conflicts
      .mockResolvedValueOnce({ rows: [] })    // SELECT finds nothing — row vanished
      .mockResolvedValueOnce({ rowCount: 1 }); // re-reserve INSERT ... ON CONFLICT DO UPDATE

    const req = makeReq();
    const res = makeRes();
    const next = jest.fn();

    await idempotency(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);

    const reReserveCall = db.query.mock.calls[2];
    expect(reReserveCall[0]).toContain('ON CONFLICT (idempotency_key) DO UPDATE');
    expect(reReserveCall[0]).toContain("status = 'processing'");
    expect(reReserveCall[1]).toEqual([expect.any(String)]);
  });
});

describe('idempotency middleware — premature disconnect (close without finish)', () => {
  it('frees the key (DELETE) instead of caching a bogus 200 when the response closes early', async () => {
    db.query
      .mockResolvedValueOnce({ rowCount: 1 }) // reservation wins
      .mockResolvedValueOnce({ rowCount: 1 }); // DELETE on abort

    const req = makeReq();
    const res = makeRes();
    const next = jest.fn();

    await idempotency(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);

    // Client disconnects before the handler ever responds: 'close' fires while
    // res.statusCode is still the default 200 and no body was captured.
    res.emit('close');
    await flush();

    const abortCall = db.query.mock.calls[1];
    expect(abortCall[0]).toContain('DELETE FROM idempotency_keys');
    // It must NOT persist a completed row from a never-delivered response.
    const persisted = db.query.mock.calls.find(
      (c) => typeof c[0] === 'string' && c[0].includes("status = 'completed'")
    );
    expect(persisted).toBeUndefined();
  });

  it('settles only once when finish fires before close (no double cleanup)', async () => {
    db.query
      .mockResolvedValueOnce({ rowCount: 1 }) // reservation wins
      .mockResolvedValueOnce({ rowCount: 1 }); // UPDATE -> completed (on finish)

    const req = makeReq();
    const res = makeRes();
    const next = jest.fn();

    await idempotency(req, res, next);

    res.status(201).json({ message: 'created' });
    res.emit('finish');
    res.emit('close'); // must be a no-op — already settled by 'finish'
    await flush();

    // Exactly two queries: reservation + completion. No extra DELETE from close.
    expect(db.query).toHaveBeenCalledTimes(2);
    expect(db.query.mock.calls[1][0]).toContain("status = 'completed'");
  });
});

describe('idempotency middleware — non-2xx cleanup', () => {
  it('deletes the placeholder (does not cache) on a non-2xx response', async () => {
    db.query
      .mockResolvedValueOnce({ rowCount: 1 }) // reservation wins
      .mockResolvedValueOnce({ rowCount: 1 }); // DELETE placeholder

    const req = makeReq();
    const res = makeRes();
    const next = jest.fn();

    await idempotency(req, res, next);
    expect(next).toHaveBeenCalledTimes(1);

    // Handler fails with 500.
    res.status(500).json({ error: 'boom' });
    res.emit('finish');
    await flush();

    const cleanupCall = db.query.mock.calls[1];
    expect(cleanupCall[0]).toContain('DELETE FROM idempotency_keys');
    // No 'completed' persistence happened.
    const persisted = db.query.mock.calls.find(
      (c) => typeof c[0] === 'string' && c[0].includes("status = 'completed'")
    );
    expect(persisted).toBeUndefined();
  });
});

// Unauthenticated routes (e.g. POST /api/auth/register, which runs the
// idempotency middleware BEFORE any auth) have no req.usuario, so the key falls
// back to the shared 'anonymous' user scope. These tests lock that contract: the
// scope is intentional and load-bearing for /register, and distinct payloads
// must never collide across anonymous callers (the body hash keeps them apart).
describe('idempotency middleware — anonymous (unauthenticated) scoping', () => {
  it('scopes the key to "anonymous" + route + body hash when req.usuario is absent', async () => {
    db.query.mockResolvedValueOnce({ rowCount: 1 }); // reservation wins

    const req = makeReq({
      usuario: undefined,
      baseUrl: '/api/auth',
      path: '/register',
      body: { email: 'a@example.com', password: 'secret-1' },
    });
    const next = jest.fn();

    await idempotency(req, makeRes(), next);

    expect(next).toHaveBeenCalledTimes(1);
    const reservedKey = db.query.mock.calls[0][1][0];
    expect(reservedKey).toMatch(/^anonymous:POST:\/api\/auth\/register:[a-f0-9]{64}$/);
  });

  it('gives two anonymous requests with different bodies different keys (distinct registrations never collide)', async () => {
    db.query.mockResolvedValue({ rowCount: 1 }); // every reservation wins

    const base = { usuario: undefined, baseUrl: '/api/auth', path: '/register' };
    await idempotency(makeReq({ ...base, body: { email: 'a@example.com' } }), makeRes(), jest.fn());
    await idempotency(makeReq({ ...base, body: { email: 'b@example.com' } }), makeRes(), jest.fn());

    const keyA = db.query.mock.calls[0][1][0];
    const keyB = db.query.mock.calls[1][1][0];
    expect(keyA).not.toBe(keyB);
    expect(keyA.startsWith('anonymous:')).toBe(true);
    expect(keyB.startsWith('anonymous:')).toBe(true);
  });
});
