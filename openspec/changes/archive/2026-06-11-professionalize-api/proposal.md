# Proposal: Professionalize Portfolio API

## Intent

Rewrite a cloud-dependent prototype into a production-grade, local-first REST API. Supabase DB and AWS S3 are deleted. Every endpoint must work against local PostgreSQL and disk storage. Eliminate: missing input validation, leaked `error.message`, console.log debugging, 3-round-trip `queryWithAudit`, broken tests, Spanish/English naming chaos, and committed cloud credentials.

## Scope

### In Scope
- Local PostgreSQL via `DB_URL` env var (no Supabase)
- Local file upload (multer disk storage) replacing S3
- Storage abstraction (`storage/` interface → `LocalStorage`, swappable to S3)
- Zod input validation on all endpoints
- Centralized `AppError` + `errorHandler` middleware (safe client messages)
- Single-pool DB access: refactor `queryWithAudit` to reuse pool, no `pool.connect()` per query
- Idempotency middleware for all POST/PATCH (DB-backed key store, 24h TTL)
- Rate limiting on auth routes (`express-rate-limit`)
- Security headers (`helmet`), env-configured CORS
- Correlation IDs + structured logging (`pino`)
- Graceful shutdown (SIGTERM — drain connections)
- Full mock-based test suite: all 6 route modules, zero real DB dependency, 100+ cases
- ESLint + Prettier
- Remove dead deps (`aws-sdk`, `multer-s3`), sanitize `.env.test`
- Replace in-memory tecnologias cache with `CacheInterface` (Redis-ready)
- Consistent English identifiers and comments

### Out of Scope
- Redis implementation (architect for it only)
- Database migration tooling (Prisma/Knex)
- TypeScript migration
- Rate limiting beyond auth endpoints

## Capabilities

### New Capabilities
- `storage`: File storage abstraction (local disk + S3-ready, sharp processing)
- `db-access`: Efficient DB layer (single pool, transaction-scoped audit, `getClient`)
- `validation`: Zod schemas + `validate(schema)` middleware per route
- `error-handling`: `AppError` hierarchy → centralized `errorHandler` middleware
- `idempotency`: Key dedup middleware → DB table + cached replay for POST/PATCH
- `security`: Helmet, rate limiting, env CORS origins
- `observability`: Correlation IDs, pino logger, graceful shutdown

### Modified Capabilities
None (no existing specs in `openspec/specs/`)

## Approach

**Phase 1 — Foundation**: ESLint + Prettier config, `.env.example` template, sanitize `.env.test` (delete committed AWS/Supabase keys, archive as `.bak`). Pin exact dependency versions.

**Phase 2 — Storage abstraction**: Create `storage/` module with `Store` interface. `LocalStorage` implements `store(buffer, path)`, `delete(path)`, `getUrl(path)`. Replace `config/upload.js` with multer disk storage. Remove `aws-sdk`, `multer-s3` from `package.json`.

**Phase 3 — DB layer**: Refactor `config/db.js`: `queryWithAudit` runs `SET_CONFIG` on the shared pool connection. Add `getClient()` for explicit transactions. No per-query `pool.connect()`.

**Phase 4 — Error handling**: `src/errors/AppError.js` → `errorHandler` middleware catches known types (ValidationError, AuthError, NotFoundError), returns safe messages. Unknown errors → generic "Internal server error".

**Phase 5 — Validation + Idempotency + Security**: Zod schemas in `src/validators/`. Idempotency middleware checks/stores key → `idempotency_keys` table. Add helmet, rate limiting, env-configured CORS.

**Phase 6 — Logging + Shutdown**: Replace console.log with pino. Correlation ID middleware. SIGTERM handler drains pool + active connections.

**Phase 7 — Tests**: Mock `config/db` via `jest.mock`. Each controller tested in isolation with supertest. Cover all CRUD + edge cases per route module.

## Affected Areas

| Area | Impact | Description |
|------|--------|-------------|
| `config/db.js` | Refactored | Single-pool `queryWithAudit`, remove `pool.connect()` per query |
| `config/upload.js` | Rewritten | Multer disk storage, local uploads dir |
| `controllers/*.js` | Modified | Zod validation, AppError throws, English naming, no console.log |
| `middleware/` | Expanded | +validate, +idempotency, +correlationId, +errorHandler, +rateLimit |
| `app.js` | Modified | Helmet, env CORS, correlation IDs, error handler, shutdown signal |
| `package.json` | Modified | -aws-sdk, -multer-s3, +zod, +helmet, +express-rate-limit, +pino, +eslint, +prettier |
| `__tests__/` | Rewritten | Mock-based, 6 modules, 100+ cases |
| `.env` / `.env.test` | Sanitized | Local DB URL only, zero cloud keys |
| New: `storage/` | Created | `Store` interface + `LocalStorage` + `storageFactory` |
| New: `src/errors/` | Created | `AppError` class hierarchy |
| New: `src/validators/` | Created | Zod schemas per module |

## Risks

| Risk | Likelihood | Mitigation |
|------|-----------|------------|
| Existing Supabase data lost | High | Export script before migration; idempotency table is new DDL only, no data migration |
| Mock coverage gaps miss integration bugs | Medium | Keep integration test suite as separate opt-in `npm run test:integration` |
| ESLint noise blocks velocity | Medium | Auto-fix pass first, manual fixes in dedicated commit |
| `npm ci` breakage on dep changes | Low | Pin exact versions, verify lockfile before first commit |

## Rollback Plan

- All work on feature branch `professionalize-api`. Revert = delete branch.
- `.env.test` archived as `.env.test.bak` before sanitization.
- Original `config/db.js` and `config/upload.js` kept as `.bak` files for reference.
- `package.json` original state recoverable via `git checkout main -- package.json`.

## Dependencies

- Local PostgreSQL 15+ running
- `uploads/` directory with write permissions
- Node.js 20 LTS

## Success Criteria

- [ ] All endpoints respond correctly against local PostgreSQL
- [ ] Image upload → local disk with sharp WebP processing intact
- [ ] Duplicate POST/PATCH with same idempotency key returns 409 or cached result
- [ ] Zero `error.message` leaks to clients
- [ ] `npm test` passes with 0 real DB connections (mock-based, 100+ cases)
- [ ] ESLint 0 errors, Prettier check passes
- [ ] `npm start` drains connections on SIGTERM, no hanging processes
- [ ] `aws-sdk` and `multer-s3` fully removed from `node_modules`
- [ ] `.env.test` contains zero Supabase/AWS credentials
- [ ] All code identifiers and comments in English
