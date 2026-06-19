# ADR-000: System Overview and Rationale — PortfolioAPI

- **Status:** Accepted (living document)
- **Area:** System overview / architecture
- **Date:** 2026-06-15
- **Scope:** the whole service
- **Supersedes:** N/A — this is the capstone overview; the per-decision ADRs (001–010) stand on their own

## Executive summary

**PortfolioAPI is a professional, security-hardened RESTful backend** that serves
the data for a personal developer-portfolio website: projects (`proyectos`), the
technologies that tag them (`tecnologias`), threaded comments (`comentarios`),
likes, and uploaded images (`imagenes`) — all behind JWT authentication, with a
database-side, trigger-enforced audit trail recording who changed what and from
where. It runs **local-first** on Node.js 20+, Express 5, and a local PostgreSQL
instance, with images optimized to WebP and written to local disk. What makes it
*professional* rather than a basic CRUD is the posture baked into every layer:
**defense-in-depth security** (Helmet, CORS allowlist, per-account brute-force
throttling, fail-safe proxy trust, bounded inputs), **resilience** (timeout-bounded
pool, retriable `503` on DB outage, graceful shutdown, process-level safety nets),
an **enforced validation contract** (Zod schemas whose parsed output is actually
used), **idempotency** for retried mutations, **observability** (structured logging
with secret redaction), and the discipline that every one of these decisions is
**documented in an ADR and locked by a regression test**.

**Who this is for / purpose:** this document is the fast on-ramp for a new engineer
or a reviewer who needs the whole-system picture before diving into code. Read this
first; follow the links into [the per-decision ADRs](./README.md) and
[`../../HARDENING.md`](../../HARDENING.md) for the detailed reasoning behind each
hardening choice.

## What the API does

The domain is a small, well-bounded portfolio model. Five entities carry the
product surface — `usuarios` (account owners), `proyectos` (portfolio projects),
`tecnologias` (a shared, global technology catalog), `comentarios` (threaded
discussion on a project), and `imagenes` (project images) — plus two like tables
and an idempotency-keys table that support correctness rather than the product
itself.

Read paths are **public**; every mutation is **protected** (JWT + per-resource
ownership). Mutating `POST`/`PATCH` endpoints honor an optional `idempotency-key`
header so a retried request runs its side effect exactly once.

| Capability | Endpoint(s) | Access | Idempotent |
| --- | --- | --- | --- |
| Register / login | `POST /api/auth/register`, `POST /api/auth/login` | Public | register: yes · login: no (intentional) |
| Browse projects | `GET /api/proyectos`, `GET /api/proyectos/:id` | Public | — |
| Manage own projects | `POST` / `PATCH /:id` / `DELETE /:id` `/api/proyectos` | Protected | POST/PATCH: yes · DELETE: no |
| Like a project | `POST /api/proyectos/:proyectoId/like` | Protected | yes |
| Tag projects with tech | `POST /api/proyectos/:proyectoId/tecnologia`, `…/tecnologias` (bulk), `DELETE …/tecnologias/:tecnologiaId` | Protected | POST: yes · DELETE: no |
| Read comments | `GET /api/comentarios/proyecto/:id` | Public | — |
| Manage own comments | `POST` / `PATCH /:id` / `DELETE /:id` `/api/comentarios` | Protected | POST/PATCH: yes · DELETE: no |
| Like a comment | `POST /api/comentarios/:id/like` | Protected | yes |
| Technology catalog | `GET /api/tecnologias` (cached), `POST` / `PATCH /:id` / `DELETE /:id` | Public read · Protected write (no per-user ownership — shared global resource) | POST/PATCH: yes · DELETE: no |
| Serve / manage images | `GET /api/imagenes/:filename`, `PATCH /:id`, `DELETE /:id` | Public read · Protected write | PATCH: yes · DELETE: no |
| Upload an image | `POST /api/upload/image/:projectId` | Protected | yes |

Notes: `DELETE` endpoints are deliberately outside the idempotency middleware (it
skips non-`POST`/`PATCH`); `tecnologias` writes carry **no per-user ownership
check** by design — it is a shared catalog any authenticated user may edit.

## Architecture at a glance

### Stack (current, local-first)

The service was migrated off the cloud. **AWS S3 and Supabase are removed**;
storage and the database are now local. **Sharp was kept** — it still optimizes
images to WebP, but writes to local disk instead of S3 (see
[ADR section "What was done, and why"](#what-was-done-and-why)).

| Layer | Technology | Notes |
| --- | --- | --- |
| Runtime | Node.js `>=20` | enforced via `package.json` engines |
| HTTP framework | Express `^5.1` | getter-only `req.query`/`req.params` shaped the validation design |
| Database | PostgreSQL via `pg` `^8.16` | local, single `pg.Pool`; was Supabase, now removed |
| Bulk SQL | `pg-format` | only for the bulk technology-association `VALUES` list |
| Auth | `jsonwebtoken` `^9`, `bcryptjs` `^3` | 24h JWTs, hashed passwords |
| Validation | `zod` `^4` | one schema per route group in `src/validators/` |
| Logging | `pino` `^10` + `pino-http` `^11` | structured, request-scoped, secrets redacted |
| Security | `helmet` `^8`, `cors` `^2.8`, `express-rate-limit` `^8.5` | defaults + allowlist + throttles |
| Uploads | `multer` `^2.1` (memory storage) + `sharp` `^0.34` | optimize → WebP → local `uploads/` |
| **Removed** | `@aws-sdk/*`, `multer-s3`, `@supabase/*`, SendGrid | gone from `package.json` entirely |

### Shape — MVC with the database as the source of truth

The code is routes → controllers → PostgreSQL, with **inline parameterized SQL**
(no ORM, no query builder beyond `pg-format` for one bulk insert). The deliberate
architectural choice is that **the database is the single point of truth and
serialization**:

- **Ownership and integrity live in SQL.** Authorization is enforced by
  `WHERE id = $1 AND usuario_id = $2` filters, ownership `SELECT`s, JOIN-based
  ownership for child rows (images), and `EXISTS` subqueries for junction tables —
  so a 404 and a 403 are indistinguishable to a caller, preventing ownership
  enumeration.
- **Every write is audited.** `db.queryWithAudit` (`config/db.js`) wraps each
  mutation in an explicit transaction, sets the actor identity as
  transaction-local Postgres settings, and lets a database-side `AFTER` trigger
  record the change. See [ADR-001](./ADR-001-audit-context-guc-leak.md).
- **Exactly-once is a DB reservation.** Idempotency uses an
  `INSERT ... ON CONFLICT` reservation row, not application memory. See
  [ADR-002](./ADR-002-idempotency-concurrency.md) /
  [ADR-003](./ADR-003-idempotency-caching-policy.md).

### Request pipeline (ordered middleware, `app.js`)

```
incoming request
  │
  ├─ trust proxy        (default false; opt-in via TRUST_PROXY — fail-safe IP)
  ├─ helmet()           (CSP, HSTS, X-Frame-Options, … defaults)
  ├─ requestLogger      (pino-http; X-Request-ID or crypto.randomUUID → req.id)
  ├─ cors(corsOptions)  (ALLOWED_ORIGINS allowlist; credentials: true)
  ├─ express.json       (64kb hard body cap → 413 on overflow)
  ├─ express.static     (serves public/)
  ├─ authLimiter        (mounted at /api/auth: 15 req / 15 min, IP-keyed)
  │
  ├─ GET /              (serves public/api-docs.html)
  ├─ /api/{resource}    routes
  │     └─ [per-route] auth.middleware → idempotency → validate(schema) → controller
  │           · auth:        Bearer → jwt.verify → req.usuario = decoded.usuario
  │           · idempotency:  reserve-or-replay for POST/PATCH with idempotency-key
  │           · validate:    Zod parse; writes req.validatedQuery / req.validatedParams
  │
  └─ errorHandler       (4-arg; classification waterfall → correct HTTP status)
```

There is **no explicit 404 handler**: unmatched routes fall through to
`errorHandler`. The error handler is the single place transport concerns live —
it maps `AppError` subclasses, `ZodError` (400), `MulterError` (413/400),
oversized bodies (413), PG unique/FK violations (409/400), DB-unreachable
(`503 + Retry-After`), and a safe generic fallback (`500`, message hidden in
production). See [ADR-004](./ADR-004-db-unreachable-503.md) and
[ADR-008](./ADR-008-log-redaction-and-levels.md).

## Data & integrity model

The schema (`database/script.sql`) is relational and constraint-first — integrity
is enforced by the database, not hoped for in application code.

| Constraint kind | Where | Purpose |
| --- | --- | --- |
| `email UNIQUE` + CHECK regex | `usuarios` | one account per valid email |
| `citext UNIQUE` on `nombre` | `tecnologias` | case-insensitive unique tech names |
| `UNIQUE (proyecto_id, tecnologia_id)` | `proyectos_tecnologias` | no duplicate tag associations |
| `UNIQUE (…_id, usuario_id)` | `proyecto_likes`, `comentario_likes` | one like per user per target (drives `ON CONFLICT`) |
| `ON DELETE CASCADE` | projects, images, tech links, likes, comments | child rows clean up with their parent |
| `ON DELETE SET NULL` | `proyectos_comentarios.usuario_id` | comments survive a deleted author |
| self-referential FK | `proyectos_comentarios.parent_id` | threaded replies |
| `idempotency_key PRIMARY KEY` | `idempotency_keys` | the exactly-once reservation row |

**Audit trail (DB-side, trigger-enforced).** An `AFTER INSERT/UPDATE/DELETE` trigger
(`record_audit()`) fires on every product table (deliberately **not** `usuarios`,
to avoid a circular dependency) and writes the before/after row state plus actor
to `audit_log`. The actor identity arrives via two **transaction-local GUCs**
(`audit.user_id`, `audit.ip_address`) set with `is_local = TRUE` inside
`queryWithAudit` — so the identity cannot leak across pooled connections — and the
trigger reads them NULL-safely so a malformed IP can never abort the business
write. This is the keystone integrity decision:
[ADR-001](./ADR-001-audit-context-guc-leak.md). **Scope note:** the trail is
*trigger-enforced* and *identity-leak-proof*, but the `audit_log` table is **not
append-only** — the application's DB role can still `UPDATE`/`DELETE` audit rows,
so it is **not tamper-evident** in the cryptographic sense. Append-only enforcement
(a write-only role / `REVOKE`, or a hash chain) is deferred.

**Connection pool** (`config/db.js`): single `pg.Pool`, `max: 10`,
`connectionTimeoutMillis: 5000`, `idleTimeoutMillis: 30000`, and both
`statement_timeout` / `query_timeout` at `10000` — so a DB hiccup fails in bounded
time rather than hanging. See [ADR-009](./ADR-009-pool-resilience-process-safety.md).

**File storage (local disk).** Uploads land in memory via multer, are optimized by
Sharp (`resize 1200×1200 inside`, WebP q80), and written to
`<project-root>/uploads/proyectos/{projectId}/{timestamp}.webp` through a
`Store` interface (`storage/Store.js`), implemented by `storage/LocalStorage.js`
and obtained via a singleton factory (`storage/storageFactory.js`, re-exported by
`config/storage.js`). The `Store` abstraction is intentionally swappable — an S3
adapter could be reintroduced without touching controllers.

## What was done, and why

The journey has three parts. This is a **summary that links** to the detailed
ADRs — it does not re-explain them.

### (a) Professionalization & local-first migration

The project began as a cloud-dependent prototype: PostgreSQL on Supabase, files on
AWS S3, Sharp processing images before the S3 upload. Both cloud dependencies were
**deleted** upstream, forcing a migration. The archived `professionalize-api`
change (`openspec/changes/archive/2026-06-11-professionalize-api/`) codified the
new target: **local PostgreSQL via `DB_URL`** (single `pg.Pool`) and **local disk
storage via a `Store` interface** (`LocalStorage`). Sharp was kept — the migration
removed S3, not image optimization; `aws-sdk`, `multer-s3`, and the Supabase SDK
were removed from `package.json`.

### (b) The hardening pass (D1–D10) — PR #1

An adversarial 7-dimension audit produced 56 confirmed findings, distilled into ten
decisions, each landed as a reviewable commit with a paired regression test under
strict TDD. The threat model maps each high-level risk to the ADR that closes it:

| Risk | Closed by |
| --- | --- |
| Audit misattribution (actor identity leaking across pooled connections) | [ADR-001](./ADR-001-audit-context-guc-leak.md) — transaction-local GUC |
| Replay / double-execution of a retried mutation | [ADR-002](./ADR-002-idempotency-concurrency.md) + [ADR-003](./ADR-003-idempotency-caching-policy.md) — atomic reserve-before-execute + caching/TTL |
| Brute-force password grinding | [ADR-006](./ADR-006-trust-proxy-and-brute-force.md) — per-account `(email+ip)` login throttle |
| XFF spoofing to escape IP-keyed limits | [ADR-006](./ADR-006-trust-proxy-and-brute-force.md) — `trust proxy` defaults to `false` |
| Secret leakage in logs (live JWTs / cookies / keys) | [ADR-008](./ADR-008-log-redaction-and-levels.md) — centralized pino `redact` |
| DoS via unbounded input (pagination, bodies, strings) | [ADR-010](./ADR-010-validation-contract.md) — enforced validation + bounds + `64kb` cap |
| Crash-on-DB-loss (idle error / unhandled rejection) | [ADR-009](./ADR-009-pool-resilience-process-safety.md) — pool error listener + timeouts + safety nets |
| DB outage returning a misleading non-retriable `500` | [ADR-004](./ADR-004-db-unreachable-503.md) — retriable `503 + Retry-After` |
| Supply-chain advisories in production deps | [ADR-005](./ADR-005-dependency-remediation.md) — in-range `npm audit fix` behind a CI gate |
| Untrustworthy test harness | [ADR-007](./ADR-007-test-strategy.md) — repaired Jest bootstrap + truthful coverage baseline |

Full narrative and the alternatives considered: [`../../HARDENING.md`](../../HARDENING.md)
and the [ADR hub](./README.md).

### (c) Idempotency follow-ups — PR #2 (`358a2f6`)

A focused follow-up added a **Postgres advisory-lock expired-key sweep** so a
single instance reclaims stale `idempotency_keys` rows without multi-instance
duplicate execution, plus **contract regression tests** for the two trickiest
edges: the vanished-row self-heal (a reservation row deleted mid-flight) and
anonymous-key scoping (unauthenticated callers can't collide on each other's
keys). Merged to `main` at `358a2f6`; snapshot tag
`snapshot/idempotency-followups-20260615`.

## Quality & operational posture

- **Tests:** 160 tests across 14 suites, all green, **zero real DB connections** —
  every boundary (`pg`, `jsonwebtoken`, HTTP) is mocked. Fixes ship under
  strict-TDD as **paired regression tests** (fails before, passes after), so each
  decision is an invariant the suite defends. See
  [ADR-007](./ADR-007-test-strategy.md).
- **Review discipline:** conventional commits; a **fresh adversarial review** runs
  before merge — it caught the latent `parseTrustProxy` boot-crash and the
  power-loss-interrupted error-handler wiring before they shipped (see
  [README → Corrections](./README.md#corrections-found-by-adversarial-review)).
- **Resilience in operation:** graceful shutdown on `SIGTERM`/`SIGINT` (stop the
  sweep, drain in-flight requests, close the pool, with a 10s force-exit safety
  net), plus `uncaughtException` / `unhandledRejection` hard-exit handlers
  ([ADR-009](./ADR-009-pool-resilience-process-safety.md)).
- **Observability:** request-scoped structured logging with a correlation `req.id`,
  log level chosen by error class (expected 4xx at `warn`, real failures at
  `error`), and secrets (`authorization`, `cookie`, idempotency/api-key headers)
  redacted at the logger ([ADR-008](./ADR-008-log-redaction-and-levels.md)).
- **Supply chain:** `npm run audit:ci` (`npm audit --omit=dev --audit-level=high`)
  gates production dependencies ([ADR-005](./ADR-005-dependency-remediation.md)).
- **Operational tooling:** an internal hourly `setInterval` sweep
  (`.unref()`-ed, advisory-locked) plus an **optional external runner**
  (`npm run cleanup:idempotency` → `scripts/cleanup-idempotency-keys.js`) for
  cron-driven cleanup.
- **Fail-fast boot:** `index.js` exits non-zero if `JWT_SECRET` is missing/`<16`
  chars or `DB_URL` is missing, and on `EADDRINUSE`/`EACCES` bind errors.

## Current limitations & deferred work

| # | Item | Where | Status |
| --- | --- | --- | --- |
| #2 | Replace the log-redaction **denylist** with an **allowlist serializer** (only fields we explicitly permit are logged — fail-closed for new secrets) | `config/logger.js` ([ADR-008](./ADR-008-log-redaction-and-levels.md)) | Deferred |
| #5 | Make the idempotency **TTL (24h) configurable** instead of hardcoded | `middleware/idempotency.js` ([ADR-003](./ADR-003-idempotency-caching-policy.md)) | Deferred |
| — | **The root `README.md` is STALE** — it still documents the pre-migration cloud architecture (AWS S3, Supabase, Sharp-to-cloud, Cloudflare/"Denial of Wallet", SendGrid, Node 18). It contradicts the current local-first reality and needs a rewrite. | `README.md` | **Needs update** |

The `tecnologias` in-memory cache is a known constraint, not a bug: it is a
module-level singleton with no TTL (invalidated only on write), so it does not
survive a process restart and is **not safe for multi-process deployments** —
acceptable for the current single-process local-first target.

## Why this is a professional API

What separates this from a basic CRUD — each backed by a one-line reason and an ADR:

- **DB-side audit trail** — every mutation recorded by a database trigger with a
  leak-proof actor identity (trigger-enforced, not append-only — see the audit
  scope note) → [ADR-001](./ADR-001-audit-context-guc-leak.md).
- **Exactly-once mutations** — retried writes can't double-execute, even under
  concurrency and multiple processes → [ADR-002](./ADR-002-idempotency-concurrency.md) / [ADR-003](./ADR-003-idempotency-caching-policy.md).
- **Honest availability signals** — a DB outage is a retriable `503`, not a
  misleading `500` → [ADR-004](./ADR-004-db-unreachable-503.md).
- **Fail-safe trust & real brute-force defense** — proxy trust defaults off;
  login throttling is per-account → [ADR-006](./ADR-006-trust-proxy-and-brute-force.md).
- **Known secrets redacted in logs** — `Authorization` / `Cookie` / idempotency-key
  / api-key headers censored centrally at the logger; it is a denylist, so new
  secret-bearing fields are not fail-closed (limitation #2) →
  [ADR-008](./ADR-008-log-redaction-and-levels.md).
- **Crash-resistant** — bounded pool, drain-on-shutdown, process safety nets →
  [ADR-009](./ADR-009-pool-resilience-process-safety.md).
- **An enforced validation contract** — the parsed, bounded output is actually used;
  the input/DoS surface is capped → [ADR-010](./ADR-010-validation-contract.md).
- **A supply chain held at zero high advisories** by a CI gate →
  [ADR-005](./ADR-005-dependency-remediation.md).
- **A truthful, regression-locking test harness** that turns each of the above into
  a permanent invariant → [ADR-007](./ADR-007-test-strategy.md).

Every decision above is documented, reasoned, and defended by a test. That — not
the feature list — is what makes it a professional API.
