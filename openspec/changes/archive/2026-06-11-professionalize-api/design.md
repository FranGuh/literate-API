# Design: Professionalize Portfolio API

## Technical Approach

Phase-driven refactor of a cloud-dependent Express 5.1 prototype into a local-first, production-grade API. The core strategy: establish foundation (linting, env sanitization), then layer-by-layer: storage abstraction → DB pool fix → error handling → validation/security/observability → mock-based test suite. CommonJS throughout; no TypeScript; controllers retain direct DB access per existing pattern.

## Architecture Decisions

| Decision | Choice | Tradeoff | Rationale |
|----------|--------|----------|-----------|
| Storage interface | `Store` interface → `LocalStorage` class | One abstraction for one backend (S3 not built) | Enables swap without controller changes; S3 is out of scope |
| Idempotency store | DB table `idempotency_keys` (not Redis) | No Redis dep; slower but simpler | Proposal scopes Redis out; DB table is zero-ops |
| Logger | `pino` (not Winston) | Smaller API surface; no config for file transports | Pino is faster, Express integration via `pino-http` is one-liner |
| Test strategy | Full mock (jest.mock db + storage) | No integration coverage; fast CI | Proposal explicitly requires zero real DB; integration suite is opt-in |
| Cache | `CacheInterface` replacing global `let cache` | One extra module for simple in-memory cache | Architecting for Redis without Redis dependency |

## Directory Structure

```
Before:                         After:
├── config/                     ├── config/
│   ├── db.js                   │   ├── db.js (refactored pool)
│   └── upload.js               │   ├── storage.js (factory)
├── controllers/                │   └── logger.js (pino singleton)
│   └── *.controller.js         ├── controllers/
├── middleware/                  │   └── *.controller.js (modified)
│   └── auth.middleware.js      ├── middleware/
├── routes/                     │   ├── auth.middleware.js
│   └── *.routes.js             │   ├── errorHandler.js (NEW)
├── app.js                      │   ├── idempotency.js (NEW)
├── index.js                    │   ├── validate.js (NEW)
├── .env.test (CREDENTIALS!)    │   ├── correlationId.js (NEW)
├── __tests__/                  │   └── rateLimit.js (NEW)
│   └── proyectos.test.js       ├── routes/ (modified)
                                ├── storage/ (NEW)
                                │   ├── Store.js (interface)
                                │   ├── LocalStorage.js
                                │   └── storageFactory.js
                                ├── src/
                                │   ├── errors/
                                │   │   └── AppError.js (NEW)
                                │   ├── validators/ (NEW)
                                │   │   └── *.schema.js
                                │   └── cache/
                                │       └── CacheInterface.js (NEW)
                                ├── __tests__/ (rewritten)
                                │   ├── fixtures/
                                │   ├── mocks/
                                │   │   ├── db.js
                                │   │   └── storage.js
                                │   └── *.test.js (6 route modules)
                                ├── app.js (modified)
                                ├── index.js (modified, +shutdown)
                                ├── .env.example (NEW, template only)
                                └── .env.test (sanitized)
```

## Middleware Stack (Request Flow)

```
Request
  → correlationId    (attach X-Request-ID to req + res header)
  → pino-http        (log req/res, use correlation ID)
  → helmet           (security headers)
  → cors             (env-configured origins)
  → rateLimit        (auth routes only)
  → express.json()   (body parser)
  → idempotency      (check/store key for POST/PATCH only)
  → routes           (auth → validate → controller)
  → errorHandler     (catch all — never leaks stack)
```

## Key Interfaces

**Store (storage/Store.js)**:
```js
// Abstract: store(buffer, path) → url | delete(path) → void | getUrl(path) → string
```

**CacheInterface (src/cache/CacheInterface.js)**:
```js
// get(key) → value|null | set(key, value, ttlMs) → void | invalidate(key) → void
```

**AppError (src/errors/AppError.js)**:
```js
// new AppError(message, statusCode, code) — subclasses: ValidationError(400),
// AuthError(401), NotFoundError(404), ConflictError(409)
```

## DB Layer Refactor

`queryWithAudit` currently does `pool.connect()` → 3 queries → release (3 round-trips). Refactor: use pool's native `query` (acquires/releases internally). Audit config via single `SET_CONFIG` call with both vars. Add `getClient()` for explicit transactions (replaces manual `pool.connect()` in `asociarTecnologiasAProyecto`). Drop `ssl` and `family: 4` — local PostgreSQL needs neither.

## Idempotency Design

- **Middleware**: `POST|PATCH` only. Skips GET/DELETE.
- **Key format**: `SHA256({method}:{path}:{userId}:{bodyHash})` from `X-Idempotency-Key` header
- **Store**: `idempotency_keys` table: `key TEXT PK, response JSONB, status_code INT, created_at TIMESTAMPTZ DEFAULT now()`
- **TTL**: 24h, enforced by cleanup query (or `created_at < now() - interval '24h'`)
- **Flow**: check DB → if hit return cached 409 → if miss execute handler → store result → respond

## Testing Architecture

```js
// __tests__/mocks/db.js — jest.mock('../config/db', ...)
// Returns: query (jest.fn), queryWithAudit (jest.fn), getClient (jest.fn)
// Each test calls mockQuery.mockResolvedValueOnce({ rows: [...], rowCount: N })

// __tests__/mocks/storage.js — jest.mock('../storage/storageFactory', ...)
// Returns: store, delete, getUrl as jest.fn()

// __tests__/fixtures/ — factory functions: buildProject(), buildUser(), buildComment()
```

Test files mirror routes: `__tests__/auth.test.js`, `__tests__/proyectos.test.js`, etc. Supertest with `app.js`. Zero `db.pool.end()` calls. **Integration tests** (`npm run test:integration`) are separate and require `DB_URL`.

## Migration Plan (7 Phases)

1. **Foundation**: ESLint + Prettier, sanitize `.env.test` (archive as `.bak`), `.env.example` template, remove `aws-sdk`/`multer-s3` deps → `npm ci`
2. **Storage**: `storage/` module, `LocalStorage`, update `config/upload.js` to disk, update `upload.controller.js` + `imagenes.controller.js`
3. **DB Layer**: Refactor `queryWithAudit`, add `getClient()`, update `asociarTecnologiasAProyecto`
4. **Error Handling**: `AppError` hierarchy, `errorHandler` middleware, update all controllers (replace `res.status(500).json({ error: error.message })` → `throw new AppError(...)`)
5. **Validation + Idempotency + Security**: Zod schemas, `validate` middleware, idempotency table + middleware, helmet, rate limiting, env CORS
6. **Logging + Shutdown**: Replace `console.log` with pino, correlation ID middleware, SIGTERM/SIGINT drain in `index.js`
7. **Tests**: Mock infrastructure, 6 test files, 100+ cases

**Dependencies**: Phase 2-3 parallelizable. Phase 4 blocks 5. Phase 6 independent of 4-5. Phase 7 requires 1-6 complete.
