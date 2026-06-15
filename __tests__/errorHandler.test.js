// __tests__/errorHandler.test.js
// Unit tests for the centralized Express error handler.
// The handler is exercised directly with mock req/res/next — no HTTP layer.

// === HOISTED MOCKS ===
// Replace the real logger with spies so we can assert log level by error class
// and so test runs stay quiet.
jest.mock('../config/logger', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
  debug: jest.fn(),
}));

const logger = require('../config/logger');
const errorHandler = require('../middleware/errorHandler');
const {
  AppError,
  ValidationError,
  AuthError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
} = require('../src/errors/AppError');

// Builds a fresh mock response whose status/json/set calls are observable.
const makeRes = () => {
  const res = {};
  res.statusCode = undefined;
  res.body = undefined;
  res.headers = {};
  res.status = jest.fn((code) => {
    res.statusCode = code;
    return res;
  });
  res.json = jest.fn((payload) => {
    res.body = payload;
    return res;
  });
  res.set = jest.fn((name, value) => {
    res.headers[name] = value;
    return res;
  });
  return res;
};

const makeReq = () => ({ id: 'test-req-id' });

const ORIGINAL_NODE_ENV = process.env.NODE_ENV;

beforeEach(() => {
  jest.clearAllMocks();
  process.env.NODE_ENV = ORIGINAL_NODE_ENV;
});

afterEach(() => {
  process.env.NODE_ENV = ORIGINAL_NODE_ENV;
});

// =============================================================================
// AppError subclasses
// =============================================================================

describe('AppError subclasses', () => {
  const cases = [
    [new ValidationError('bad input'), 400, 'bad input'],
    [new AuthError('no token'), 401, 'no token'],
    [new ForbiddenError('not allowed'), 403, 'not allowed'],
    [new NotFoundError('missing'), 404, 'missing'],
    [new ConflictError('dup'), 409, 'dup'],
  ];

  it.each(cases)('maps %o to its status and message', (err, status, message) => {
    const req = makeReq();
    const res = makeRes();

    errorHandler(err, req, res, jest.fn());

    expect(res.status).toHaveBeenCalledWith(status);
    expect(res.json).toHaveBeenCalledWith({ error: message });
  });

  it('maps a base AppError with a custom 5xx status code', () => {
    const err = new AppError('boom', 503, false);
    const req = makeReq();
    const res = makeRes();

    errorHandler(err, req, res, jest.fn());

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith({ error: 'boom' });
  });
});

// =============================================================================
// ZodError
// =============================================================================

describe('ZodError', () => {
  it('maps to 400 with field errors', () => {
    const zodErr = {
      name: 'ZodError',
      issues: [
        { path: ['title'], message: 'Required' },
        { path: ['meta', 'count'], message: 'Expected number' },
      ],
    };
    const req = makeReq();
    const res = makeRes();

    errorHandler(zodErr, req, res, jest.fn());

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      errors: { title: 'Required', 'meta.count': 'Expected number' },
    });
  });
});

// =============================================================================
// PostgreSQL constraint violations
// =============================================================================

describe('PostgreSQL constraint violations', () => {
  it('maps 23505 (unique violation) to 409', () => {
    const req = makeReq();
    const res = makeRes();

    errorHandler({ code: '23505' }, req, res, jest.fn());

    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.json).toHaveBeenCalledWith({
      error: 'A record with that value already exists.',
    });
  });

  it('maps 23503 (foreign-key violation) to 400', () => {
    const req = makeReq();
    const res = makeRes();

    errorHandler({ code: '23503' }, req, res, jest.fn());

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({
      error: 'Referenced record does not exist.',
    });
  });
});

// =============================================================================
// DB-unreachable / connection errors -> 503 (D4)
// =============================================================================

describe('DB connection errors -> 503', () => {
  const networkCodes = ['ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENOTFOUND'];
  const sqlStates = ['08006', '08001', '08004', '57P03', '53300'];

  it.each(networkCodes)('maps network code %s to 503 with Retry-After', (code) => {
    const req = makeReq();
    const res = makeRes();

    errorHandler({ code }, req, res, jest.fn());

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.set).toHaveBeenCalledWith('Retry-After', '5');
    expect(res.json).toHaveBeenCalledWith({
      error: 'Service temporarily unavailable.',
    });
  });

  it.each(sqlStates)('maps pg SQLSTATE %s to 503 with Retry-After', (code) => {
    const req = makeReq();
    const res = makeRes();

    errorHandler({ code }, req, res, jest.fn());

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.set).toHaveBeenCalledWith('Retry-After', '5');
    expect(res.json).toHaveBeenCalledWith({
      error: 'Service temporarily unavailable.',
    });
  });

  it('maps a pool-acquisition timeout (no code) to 503 via message match', () => {
    const err = new Error('Connection terminated unexpectedly');
    const req = makeReq();
    const res = makeRes();

    errorHandler(err, req, res, jest.fn());

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.set).toHaveBeenCalledWith('Retry-After', '5');
    expect(res.json).toHaveBeenCalledWith({
      error: 'Service temporarily unavailable.',
    });
  });

  it('maps a "timeout exceeded" pool error (no code) to 503', () => {
    const err = new Error('timeout exceeded when trying to connect');
    const req = makeReq();
    const res = makeRes();

    errorHandler(err, req, res, jest.fn());

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.set).toHaveBeenCalledWith('Retry-After', '5');
  });

  it('does NOT treat an arbitrary unknown error as 503', () => {
    const err = new Error('something unrelated broke');
    const req = makeReq();
    const res = makeRes();

    errorHandler(err, req, res, jest.fn());

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.set).not.toHaveBeenCalled();
  });
});

// =============================================================================
// Multer upload errors (D10 — error-mapping half)
// =============================================================================

describe('Multer upload errors', () => {
  it('maps LIMIT_FILE_SIZE to 413', () => {
    const err = new Error('File too large');
    err.name = 'MulterError';
    err.code = 'LIMIT_FILE_SIZE';
    const req = makeReq();
    const res = makeRes();

    errorHandler(err, req, res, jest.fn());

    expect(res.status).toHaveBeenCalledWith(413);
    expect(res.json).toHaveBeenCalledWith({ error: 'File too large.' });
  });

  it('maps any other MulterError to 400', () => {
    const err = new Error('Unexpected field');
    err.name = 'MulterError';
    err.code = 'LIMIT_UNEXPECTED_FILE';
    const req = makeReq();
    const res = makeRes();

    errorHandler(err, req, res, jest.fn());

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith({ error: 'Invalid file upload.' });
  });
});

// =============================================================================
// Unknown errors
// =============================================================================

describe('Unknown errors', () => {
  it('hides the real message in production', () => {
    process.env.NODE_ENV = 'production';
    const err = new Error('secret internal detail');
    const req = makeReq();
    const res = makeRes();

    errorHandler(err, req, res, jest.fn());

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: 'Internal server error' });
  });

  it('exposes the real message outside production', () => {
    process.env.NODE_ENV = 'development';
    const err = new Error('useful debug detail');
    const req = makeReq();
    const res = makeRes();

    errorHandler(err, req, res, jest.fn());

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: 'useful debug detail' });
  });
});

// =============================================================================
// Log level by error class (D8)
// =============================================================================

describe('Log level by error class', () => {
  it('logs operational 4xx AppError at warn', () => {
    const err = new NotFoundError('missing');
    const req = makeReq();
    const res = makeRes();

    errorHandler(err, req, res, jest.fn());

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      { err, reqId: 'test-req-id' },
      expect.any(String)
    );
  });

  it('logs an unknown 5xx error at error', () => {
    const err = new Error('boom');
    const req = makeReq();
    const res = makeRes();

    errorHandler(err, req, res, jest.fn());

    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('logs an operational AppError with 5xx status at error, not warn', () => {
    const err = new AppError('downstream failure', 503);
    const req = makeReq();
    const res = makeRes();

    errorHandler(err, req, res, jest.fn());

    expect(logger.error).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
