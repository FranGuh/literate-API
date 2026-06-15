# API Specification

> Source of truth for PortfolioAPI behavior. Established by the `professionalize-api` change (archived 2026-06-11).

## 1. Storage

### Requirement: Local File Storage with Swappable Backend
The system MUST store files to local disk via a `Store` interface. Sharp WebP processing SHALL remain intact. The abstraction MUST support swapping to S3 without controller changes.

| # | GIVEN | WHEN | THEN |
|---|-------|------|------|
| S1 | valid multipart file | POST `/api/imagenes/upload` | file saved to `uploads/`, returns `{ url, filename }` — 201 |
| S2 | file exists on disk | DELETE `/api/imagenes/:filename` | file removed — 200 |
| S3 | filename not on disk | GET `/api/imagenes/:filename` | 404 `{ error: "File not found" }` |
| S4 | `LocalStorage` active | factory switches to S3 implementation | same `Store` interface works unchanged |

**Acceptance**: `Store` interface: `store(buffer, path)`, `delete(path)`, `getUrl(path)`. `LocalStorage` uses `fs` + `sharp`. `uploads/` directory auto-created.

## 2. DB Access

### Requirement: Single-Pool, Parameterized Database Layer
The system MUST use a single `pg.Pool` from `DB_URL`. No per-query `pool.connect()`. Queries SHALL be parameterized. Transactions SHALL use `getClient()`.

| # | GIVEN | WHEN | THEN |
|---|-------|------|------|
| D1 | pool initialized from `DB_URL` | controller calls `queryWithAudit(sql, params)` | query runs on shared pool, audit metadata captured |
| D2 | `getClient()` called | multiple queries on returned client | all committed atomically; client released to pool |
| D3 | PostgreSQL unreachable | any query executes | 500 `{ error: "Internal server error" }`, no stack trace |

**Acceptance**: Zero `pool.connect()` outside `queryWithAudit`. `npm start` connects to `DB_URL`.

## 3. Validation

### Requirement: Zod Schema Validation on All Endpoints
The system MUST validate all inputs (body, params, query) via Zod schemas. Invalid requests SHALL return 400 with field-level errors.

| # | GIVEN | WHEN | THEN |
|---|-------|------|------|
| V1 | schema-compliant body | POST `/api/proyectos` | request processed normally |
| V2 | missing required `nombre` | POST `/api/proyectos` | 400 `{ errors: { nombre: "Required" } }` |
| V3 | string where number expected | PATCH `/api/tecnologias/:id` | 400, field-level message |
| V4 | no schema on route | any request | validation middleware MUST be present — absence is a bug |

**Acceptance**: Every route has `validate(schema)` middleware. Schemas in `src/validators/`. One schema file per route module.

## 4. Error Handling

### Requirement: Centralized Error Handler — No Internal Leaks
The system MUST catch all errors via `errorHandler` middleware. Stack traces and SQL SHALL NOT reach clients. Known error types SHALL map to correct HTTP status codes.

| # | GIVEN | WHEN | THEN |
|---|-------|------|------|
| E1 | controller throws `new NotFoundError("X")` | error propagates | 404 `{ error: "X" }` |
| E2 | unexpected DB failure | error reaches handler | 500 `{ error: "Internal server error" }`, stack logged only |
| E3 | Zod validation fails | caught by error handler | 400 with field details |
| E4 | invalid JWT | caught by error handler | 401 `{ error: "Unauthorized" }` |

**Acceptance**: `AppError` hierarchy: `AppError → ValidationError(400) | AuthError(401) | NotFoundError(404)`. `errorHandler` is the LAST middleware in `app.js`.

## 5. Idempotency

### Requirement: Idempotency Key for POST/PATCH
The system MUST support `Idempotency-Key` header on all POST/PATCH endpoints. Duplicate keys within 24h SHALL return cached result (200) or conflict (409), never creating duplicates.

| # | GIVEN | WHEN | THEN |
|---|-------|------|------|
| I1 | valid key, no prior record | POST with `Idempotency-Key: abc` | 201, result stored with key |
| I2 | key `abc` already processed | POST with same key | 200 with cached response body |
| I3 | key `abc` being processed | concurrent POST same key | 409 `{ error: "Request in progress" }` |
| I4 | key older than 24h | POST with same key | treated as new — 201 |
| I5 | GET request | `Idempotency-Key` present | key ignored, normal GET behavior |

**Acceptance**: `idempotency_keys` table: `key TEXT PK`, `response JSONB`, `status_code INT`, `created_at TIMESTAMPTZ DEFAULT NOW()`. 24h TTL via `created_at < NOW() - INTERVAL '24 hours'`. Middleware applies to POST/PATCH only.

## 6. Security

### Requirement: Helmet, Rate Limiting, Env-CORS
The system MUST apply Helmet security headers globally. Auth endpoints SHALL be rate-limited (15 req / 15 min). CORS origins SHALL come from `ALLOWED_ORIGINS` env var.

| # | GIVEN | WHEN | THEN |
|---|-------|------|------|
| R1 | any request | response sent | includes `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, CSP |
| R2 | 16th request in 15 min window | POST `/api/auth/login` | 429 `{ error: "Too many requests" }` |
| R3 | origin in `ALLOWED_ORIGINS` | CORS preflight | `Access-Control-Allow-Origin` matches |
| R4 | origin not in list | CORS preflight | no CORS header — browser blocks |

**Acceptance**: `helmet()` before routes. `rateLimit({ windowMs: 15min, max: 15 })` on `/api/auth/*` only. CORS configured from `process.env.ALLOWED_ORIGINS`.

## 7. Observability

### Requirement: Structured Logging, Correlation IDs, Graceful Shutdown
The system MUST use pino for JSON logging. Every request SHALL carry `X-Request-ID`. On SIGTERM, the server SHALL drain connections and close the DB pool within 10 seconds.

| # | GIVEN | WHEN | THEN |
|---|-------|------|------|
| O1 | HTTP request arrives | processed by middleware | log: `{ method, url, statusCode, responseTime, correlationId }` |
| O2 | `X-Request-ID: abc` header sent | request processed | same ID in all log entries + response header |
| O3 | no `X-Request-ID` header | request processed | UUID v4 generated, attached to req/res |
| O4 | SIGTERM received | shutdown initiated | active connections complete (≤10s), pool closed, exit 0 |

**Acceptance**: Zero `console.log` in production code. `process.on('SIGTERM', async () => { server.close(); await pool.end(); process.exit(0); })`.

## 8. Testing

### Requirement: Full Mock-Based Test Suite
The system MUST have a test suite covering all endpoints with mocked DB and storage. Zero real DB connections SHALL be required. Coverage SHALL span all 6 route modules.

| # | GIVEN | WHEN | THEN |
|---|-------|------|------|
| T1 | `config/db` mocked via `jest.mock` | any controller test runs | no real `pool.query()` called |
| T2 | mocked DB returns user row | POST `/api/auth/login` valid credentials | 200 + JWT token |
| T3 | mocked DB returns rows | GET `/api/proyectos` | 200 + array |
| T4 | mocked storage | POST multipart `/api/imagenes/upload` | 201 + file metadata |
| T5 | mocked DB throws | any controller test | error handler returns correct status + safe message |
| T6 | empty result, invalid ID, missing field | controller tests | correct HTTP codes, no uncaught exceptions |

**Acceptance**: `npm test` passes without PostgreSQL. 75 test cases across 6 suites: `auth`, `proyectos`, `tecnologias`, `imagenes`, `comentarios`, `upload`. Command: `cross-env NODE_ENV=test jest --testTimeout=10000 --detectOpenHandles`. Test files in `__tests__/` mirror route structure.

---

## Non-Functional Cross-Cutting Requirements

| Concern | Requirement |
|---------|------------|
| Language | All identifiers, comments, and error messages MUST be in English |
| Dependencies | `aws-sdk`, `multer-s3` MUST be removed from `package.json` |
| Credentials | `.env.test` MUST contain zero Supabase/AWS keys |
| Code quality | ESLint MUST pass with 0 errors; Prettier MUST pass |
| Idempotency TTL | 24 hours; expired keys treated as new requests |
| Shutdown timeout | 10 seconds max for draining active connections |
| Coverage threshold | 70% statements and lines minimum |
| Logging | JSON structured logs via pino; LOG_LEVEL env var (default: info) |

## Implementation Notes

- **Rate limit**: 15 req / 15 min (implementation) — original spec proposed 5 req but tasks and implementation settled on 15.
- **DB unreachable → 500**: Generic error handler maps unknown errors to 500 (no explicit 503 for DB failures in current mock-based test suite).
- **Idempotency concurrency**: Middleware checks completed keys only — concurrent in-flight detection not implemented (requires distributed locking infrastructure).
- **GET /api/tecnologias**: No Zod validation middleware wired — query params are currently unvalidated.
- **Middleware order**: requestLogger (pino-http) placed after helmet per design revision.
