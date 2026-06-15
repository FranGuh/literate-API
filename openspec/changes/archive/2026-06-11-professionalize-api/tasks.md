# Tasks: Professionalize Portfolio API

Decision needed before apply: Yes
Chained PRs recommended: Yes
Chain strategy: pending
400-line budget risk: High

## Review Workload Forecast

| Field | Value |
|-------|-------|
| Estimated changed lines | ~1,100 (adds + deletes) |
| 400-line budget risk | High |
| Chained PRs recommended | Yes |
| Delivery strategy | single-pr-default |
| Suggested split | PR 1 (230) → PR 2 (362) → PR 3 (535 size-exception) |

### Suggested Work Units

| Unit | Goal | Likely PR | Base |
|------|------|-----------|------|
| 1 | Foundation + Storage + DB Layer | PR 1 | main |
| 2 | Error Handling + Validation + Idempotency + Security | PR 2 | PR 1 branch |
| 3 | Logging + Shutdown + Full Test Suite | PR 3 | PR 2 branch |

## Phase 1: Foundation (~40 lines)

- [x] 1.1 Sanitize `.env.test`: archive as `.env.test.bak`, keep only `PORT`, `JWT_SECRET`, `DB_URL` with localhost placeholders
- [x] 1.2 Create `.env.example` with all required vars, no real credentials
- [x] 1.3 Remove `aws-sdk`, `multer-s3` from `package.json` dependencies; add `zod`, `pino`, `pino-http`, `helmet`, `express-rate-limit`, `uuid` *(aws-sdk + multer-s3 removed; new deps deferred to phases 5-6)*
- [x] 1.4 Run `npm install`; verify `npm start` still works (may need local DB)

## Phase 2: Storage (~155 lines)

- [x] 2.1 Create `storage/Store.js` — interface contract: `store(buffer, path)`, `delete(path)`, `getUrl(path)`
- [x] 2.2 Create `storage/LocalStorage.js` — `fs` write/delete + Sharp WebP, auto-create `uploads/` dir
- [x] 2.3 Create `storage/storageFactory.js` + `config/storage.js` — singleton `getStorage()`
- [x] 2.4 Update `config/upload.js`: keep `fileFilter`, keep `multer.memoryStorage()`, remove S3 references *(no S3 references existed; file unchanged)*
- [x] 2.5 Update `controllers/upload.controller.js`: replace `s3.upload()` with `storage.store()`, remove `aws-sdk` imports
- [x] 2.6 Update `controllers/imagenes.controller.js` (`eliminarImagen`): replace `s3.deleteObject()` with `storage.delete()`, remove `aws-sdk` imports
- [x] 2.7 Add `GET /api/imagenes/:filename` route serving from `uploads/` — static or controller

## Phase 3: DB Layer (~35 lines)

- [x] 3.1 Refactor `config/db.js`: remove `ssl` + `family: 4`; `queryWithAudit` uses pool's `query()` directly (no `pool.connect()`); single `SET_CONFIG` call with both audit vars; add `getClient()` export for transactions *(note: queryWithAudit uses getClient() internally — pg SET_CONFIG requires a dedicated connection)*
- [x] 3.2 Update `controllers/proyectos.controller.js` (`asociarTecnologiasAProyecto`): replace `db.pool.connect()` with `db.getClient()`

## Phase 4: Error Handling (~155 lines)

- [x] 4.1 Create `src/errors/AppError.js`: `AppError(msg, statusCode)` + `ValidationError(400)`, `AuthError(401)`, `NotFoundError(404)`, `ConflictError(409)`
- [x] 4.2 Create `middleware/errorHandler.js`: catch-all, maps AppError→status, Zod→400, unknown→500; never leaks stack in prod
- [x] 4.3 Add `errorHandler` as LAST middleware in `app.js`; remove `const { Credentials } = require('aws-sdk')` dead import
- [x] 4.4 Update `middleware/auth.middleware.js`: throw `AuthError` instead of `res.status(401).json(...)`
- [x] 4.5 Update all 6 controllers: replace `res.status(N).json({ error: ... })` with `throw new XxxError(...)`; remove manual try/catch where errorHandler covers it
- [x] 4.6 Create `utils/asyncHandler.js`: wrapper to catch async errors and forward to errorHandler

## Phase 5: Validation + Idempotency + Security (~207 lines)

- [x] 5.1 Create `middleware/validate.js`: `validate(schema)` middleware using Zod, returns 400 with field-level errors
- [x] 5.2 Create `src/validators/auth.schema.js`, `proyectos.schema.js`, `tecnologias.schema.js`, `comentarios.schema.js`, `imagenes.schema.js`, `upload.schema.js`
- [x] 5.3 Add `validate(schema)` to every route in all 6 route files (POST/PATCH routes)
- [x] 5.4 Create `middleware/idempotency.js`: checks/stores `Idempotency-Key` header, 24h TTL, POST/PATCH only
- [x] 5.5 Run DDL migration: create `idempotency_keys` table (`key TEXT PK, response JSONB, status_code INT, created_at TIMESTAMPTZ`)
- [x] 5.6 Add `helmet()` before routes in `app.js`
- [x] 5.7 Add `rateLimit({ windowMs: 900000, max: 15 })` on `/api/auth/*` routes
- [x] 5.8 Refactor CORS in `app.js`: origin list from `process.env.ALLOWED_ORIGINS` (comma-separated), remove hardcoded array

## Phase 6: Logging + Graceful Shutdown (~113 lines)

- [x] 6.1 Create `config/logger.js`: pino singleton
- [x] 6.2 Create `middleware/requestLogger.js`: pino-http + correlation IDs (combined per user instruction)
- [x] 6.3 Add `pino-http`/`requestLogger` to `app.js` middleware stack (after helmet per user instruction)
- [x] 6.4 Replace all `console.log`/`console.error` with pino logger (0 console.log remaining)
- [x] 6.5 Create `src/cache/CacheInterface.js`: skipped — out of scope per user instructions
- [x] 6.6 Update `controllers/tecnologias.controller.js`: cache interface skipped per instructions
- [x] 6.7 Update `index.js`: graceful shutdown on SIGTERM/SIGINT (server.close → pool.end → exit, 10s timeout)

## Phase 7: Mock-Based Test Suite (~422 lines)

- [x] 7.1 Create `test-helpers/mockDb.js`: jest.fn() exports for query, queryWithAudit, getClient, pool
- [x] 7.2 Create `test-helpers/mockStorage.js`: jest.fn() exports for store, delete, getUrl
- [x] 7.3 Create `test-helpers/factories.js`: createTestUser, createTestProyecto, createTestTecnologia, createTestComentario, createTestImagen
- [x] 7.4 Update `jest.config.js`: coverage thresholds (70%), testPathIgnorePatterns for test-helpers
- [x] 7.5 Rewrite `__tests__/proyectos.test.js`: full mock, covers all 8 endpoints (23 test cases)
- [x] 7.6 Create `__tests__/auth.test.js`: register, login, validation errors, duplicate, idempotency (10 cases)
- [x] 7.7 Create `__tests__/tecnologias.test.js`: CRUD, validation, auth, duplicate, FK constraint (12 cases)
- [x] 7.8 Create `__tests__/comentarios.test.js`: CRUD, pagination, likes toggle, parent replies (14 cases)
- [x] 7.9 Create `__tests__/imagenes.test.js`: serve, update alt, delete, 404, auth, path traversal (10 cases)
- [x] 7.10 Create `__tests__/upload.test.js`: upload, no file, project 404, auth (6 cases)
- [x] 7.11 Verify `npm test`: 75 tests passing, 6 suites, 0 real DB connections

## Verification Commands

| Phase | Verify |
|-------|--------|
| 1 | `npm start` (no crash), `.env.test` has no real credentials |
| 2 | `node -e "require('./storage/LocalStorage')"` no errors, upload test manually |
| 3 | `node -e "const d=require('./config/db');console.log(typeof d.getClient)"` |
| 4 | `node -e "new (require('./src/errors/AppError'))('test',400)"` |
| 5 | `node -e "require('./middleware/validate')"` loads, `require('./middleware/idempotency')` loads |
| 6 | `npm start` → check logs are JSON, `curl -I` shows `X-Request-ID`, SIGTERM shuts down cleanly |
| 7 | `npm test` — all green, zero `pool.query()` called |
