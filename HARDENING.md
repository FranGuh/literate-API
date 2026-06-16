# Hardening Plan — PortfolioAPI

Local-first Express 5 backend. This document records the architecture decisions
made during the security/robustness hardening pass, including the alternatives
that were considered and **rejected** (and why). Driven by an adversarial
7-dimension audit (56 confirmed findings: 15 high, 19 medium, 22 low).

Branch: `harden/local-first-robust`. Progress is committed as per-area snapshots.

## Decisions

### D1 — Audit context GUC leak (`config/db.js`)
**Chosen:** Make the audit GUC transaction-local — wrap `queryWithAudit` in
`BEGIN/COMMIT` and set `set_config(..., is_local=true)` so Postgres auto-discards
it at transaction end. Harden the DB trigger (`database/script.sql`) with
NULL-safe `::inet` casts so a bad `req.ip` can never abort a write.
**Why:** `is_local=false` on a pooled connection persists `audit.user_id` across
checkouts → silent audit misattribution. `is_local=true` is the declarative,
zero-leak primitive.
**Rejected:** `RESET`-after (racy, extra round-trip, needs guaranteed cleanup);
per-request client binding (over-engineered, re-introduces the leak risk).

### D2 — Idempotency concurrency (`middleware/idempotency.js`)
**Chosen:** Add a `status` column (`processing|completed`) and reserve atomically
with `INSERT ... ON CONFLICT DO NOTHING`. Owner runs the handler; concurrent
same-key requests get `409 Request in progress`; placeholder is deleted if the
handler fails so a transient error cannot block the key for 24h.
**Why:** Current SELECT-then-fire-and-forget-INSERT lets two concurrent POSTs
both execute, breaking exactly-once. The PK already serializes cross-instance.
**Rejected:** advisory locks (no response persistence, block instead of clean
409); accept-current (ships a broken guarantee); in-memory Set (single-process).

### D3 — Idempotency caching policy
**Chosen:** Persist only `2xx` responses; build the key from
`(req.baseUrl||'') + req.path` (route-scoped); stop refreshing `created_at` so
keys actually expire; add an hourly `setInterval(...).unref()` cleanup in
`index.js`.
**Why:** Caching a transient 5xx replays it for 24h; bare `req.path` collides
across mounted routers; read-only TTL grows the table unbounded.
**Rejected:** cache-all + TTL self-heal (5xx replay is harmful);
`req.originalUrl` (folds querystring into key); pg_cron-only (no extension here).

### D4 — DB-unreachable → 503 (`middleware/errorHandler.js`)
**Chosen:** A connection-error branch (before the generic fallback) mapping a
fixed allowlist — `ECONNREFUSED/ETIMEDOUT/EHOSTUNREACH/ENOTFOUND`, SQLSTATE
`08006/08001/08004/57P03/53300`, plus a guarded message match for pool timeouts
— to `503` with `Retry-After`.
**Why:** Raw pg connection errors carry no `statusCode` → currently 500
(non-retriable) instead of a transient 503.
**Rejected:** re-wrap in `db.js` (duplicates classification, leaks HTTP into the
data layer); map any unknown error → 503 (masks real bugs).

### D5 — Dependency remediation
**Chosen:** Plain `npm audit fix` (no `--force`) — verified by dry-run to patch
all 5 production advisories (qs, path-to-regexp, multer, jws, body-parser) within
existing caret ranges. Keep Express 5. Add CI gate
`npm audit --omit=dev --audit-level=high`. Add `engines`. Raise floors as docs.
**Why:** Lowest-risk route; no major upgrade, no override maintenance; mocked
tests unaffected.
**Rejected:** Express bump + `overrides` (unnecessary, maintenance liability);
`--force` (breaks dev toolchain for dev-only advisories); one-by-one manual.

### D6 — `trust proxy` + per-account brute-force
**Chosen:** `app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY))`
defaulting to `false`. Add a dedicated login limiter keyed on `(email + ip)` plus
a per-email failed-attempt lockout that resets on success (generic
`Invalid credentials` to avoid enumeration).
**Why:** `trust proxy: true` lets X-Forwarded-For spoofing reset the IP bucket
(proven: 20/20 requests bypassed). Login has no account-scoped defense today.
**Rejected:** `validate:{trustProxy:true}` (express-rate-limit v8 swallows the
warning, never enforces); hardcoding `trust proxy 1`; fixing only trust proxy.

### D7 — Test strategy
**Chosen:** Fix `jest.config.js` `setupFilesAfterSetup` → `setupFiles` (it was
silently disabling `.env.test`); add `config/**` to coverage; ratchet
branch/function thresholds to the current passing baseline (not above it); pair
every fix with its regression test (strict TDD).
**Rejected:** ambitious thresholds now (breaks CI before tests land);
`setupFilesAfterEnv` (too late for import-time env reads); defer tests.

### D8 — Centralized log redaction
**Chosen:** pino `redact` for `req.headers.authorization`, `cookie`,
`x-idempotency-key`, `x-api-key`; errorHandler picks log level by class
(operational/4xx → `warn`, 5xx → `error`).
**Why:** pino-http logs the full `Authorization` (live 24h JWT) in cleartext on
every request.
**Rejected:** custom header allowlist serializer (recorded as follow-up); raise
LOG_LEVEL (throws away observability).

### D9 — Pool resilience + process safety
**Chosen:** Pool with `connectionTimeoutMillis/idleTimeoutMillis/statement_timeout/query_timeout/max`
+ `pool.on('error', ...)`; fail-fast startup validation (JWT_SECRET, DB_URL);
process-level `uncaughtException`/`unhandledRejection` handlers; `server.on('error')`.
**Why:** No timeouts → a saturated DB hangs every request forever; no pool error
listener → an idle-client error crashes the process.
**Rejected:** rely on a supervisor (cannot detect an internal queue stall);
route `uncaughtException` through full graceful drain (state is unreliable).

### D10 — Validation contract
**Chosen:** `validate()` assigns parsed output back — `req.body = parsed.body`
(writable) and exposes `req.validatedQuery`/`req.validatedParams` (Express 5
query/params are getter-only). Add `.max()` bounds + format validation to all
schemas. Upload: `fileFilter` throws `ValidationError` (400); errorHandler maps
`MulterError` (`LIMIT_FILE_SIZE` → 413, else 400). `express.json({limit:'64kb'})`.
**Why:** `validate()` discarded parsed output, so coercion/defaults/key-stripping
were no-ops; unbounded pagination/strings enable DoS and 500s.
**Rejected:** `req.query = parsed.query` (throws — getter-only in Express 5);
schema `.max()` alone without controller clamp (defense-in-depth); tighten the
multer regex only (the real boundary is sharp re-encode + server-generated name).

## Implementation Status

All ten decisions are implemented on `harden/local-first-robust`. Each area was
landed as its own reviewable commit with paired regression tests (strict TDD).

| Decision | Area | Commit | Status |
| --- | --- | --- | --- |
| D1 / D2 / D9 | audit GUC, atomic idempotency, pool resilience | `4860519` | Done |
| D3 | idempotency caching policy + cleanup sweep | `4860519` | Done |
| D5 | dependency remediation (prod advisories) | `6278928` | Done |
| D7 | jest bootstrap fix + per-fix regression tests | `6278928` + per-area | Done |
| D4 / D8 / D10 (multer) | 503 on DB-unreachable, log redaction, Multer mapping | `74a8a48` | Done |
| D6 | trust proxy default-false + per-account login throttle | `455535a` | Done |
| D10 | validation contract (assign-back, bounds, json limit, fileFilter) | `43c59a8` | Done |

**Test baseline:** 160 tests across 14 suites, all green, zero real DB connections (fully mocked).

### Corrections found during review

- **D6 — `parseTrustProxy` boot crash (caught by adversarial review, fixed pre-commit).**
  Express 5 compiles the `trust proxy` value via `proxy-addr` *eagerly* at
  `app.set()` time. The first implementation used a loose hex/dot/colon regex, so
  IP-shaped garbage (`abc`, `deadbeef`, an uppercase preset `LOOPBACK`) produced a
  non-empty list that threw synchronously and crashed the API at boot instead of
  failing safe. Replaced with real `net.isIP()` validation; any invalid token
  collapses to the secure `false` default.
- **D6 — out-of-range CIDR prefix (follow-up fix).** `net.isIP()` validates only
  the address part, so `10.0.0.0/999`, IPv4 `/33`, and IPv6 `/129` still reached
  `proxy-addr` and threw `invalid range` at boot. `isIpToken` now range-checks the
  prefix per family (IPv4 ≤ 32, IPv6 ≤ 128).
