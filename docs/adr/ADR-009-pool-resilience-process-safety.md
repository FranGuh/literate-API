# ADR-009: Database pool resilience and process-level safety nets

- **Status:** Accepted — implemented (`4860519`)
- **Area:** Resilience / process safety
- **Date:** 2026-06-15
- **Decision ref:** D9 in HARDENING.md

## Context and Problem

The service ran on a `pg` connection pool constructed with **only** a
`connectionString` — no timeouts of any kind — and with **no listener on the
pool's `error` event**. Two independent defects fell out of that, both of which
turn a recoverable database hiccup into a process-wide outage.

**1. Unbounded waits (no timeouts).** The original pool was literally:

```js
const pool = new Pool({ connectionString: process.env.DB_URL });
```

`node-postgres` defaults `connectionTimeoutMillis` to `0` (wait forever) and
`idleTimeoutMillis` to `10000`, and sets no server-side `statement_timeout` or
client-side `query_timeout` at all. The consequence is mechanical: if the
database is reachable but slow (lock contention, a runaway query, a saturated
server), every `pool.query` / `pool.connect` call blocks **indefinitely**.
Express has no per-request timeout either, so requests pile up, the pool's
internal acquisition queue grows without bound, and the event loop fills with
pending callbacks. From the outside this looks like a total hang — the process
is alive and the health check may even pass, but no request ever completes.
A supervisor (systemd, Docker restart policy, k8s liveness) cannot see this:
the process is not crashed, it is *stuck*, and an internal queue stall is
invisible to an external liveness probe. As HARDENING.md states it: "No
timeouts → a saturated DB hangs every request forever."

**2. Unhandled pool errors crash the process.** `node-postgres` emits an
`error` event on the pool when an **idle** client in the pool encounters a
problem — most commonly the database server closing a connection that the pool
still believes is good (network blip, DB restart, idle TCP reaped by a
firewall). In Node.js, an `'error'` event on an `EventEmitter` that has **no
registered listener** is re-thrown as an uncaught exception, which terminates
the process. So a single backend dropping one *idle* connection — an event that
has nothing to do with any in-flight request — would take the whole API down.
HARDENING.md: "no pool error listener → an idle-client error crashes the
process."

**3. Silent misconfiguration and unsupervised failure modes.** Separately, the
boot path did no validation. A missing or weak `JWT_SECRET`, or a missing
`DB_URL`, would not fail at startup — the server would bind the port and accept
traffic, then fail per-request (auth would mint/verify against a bad secret;
the first DB call would throw). Bind-time failures (`EADDRINUSE`,
`EACCES`) and truly unexpected `uncaughtException` / `unhandledRejection`
events also had no handlers, so their behavior was Node's defaults: an
opaque stack trace and, for unhandled rejections on modern Node, eventual
termination with no structured log line to explain why.

## Decision

Harden the data layer and the process lifecycle together:

- Construct the pool with explicit bounds:
  `max`, `connectionTimeoutMillis`, `idleTimeoutMillis`, `statement_timeout`,
  `query_timeout`, plus a labelled `application_name`.
- Register `pool.on('error', ...)` so an idle-client error is **logged and
  swallowed** (the pool evicts the bad client) instead of crashing the process.
- **Fail fast at startup:** validate `JWT_SECRET` (present, ≥ 16 chars) and
  `DB_URL` (present) *before* binding the port; `process.exit(1)` if either is
  missing/weak.
- Add a `server.on('error', ...)` handler that classifies `EADDRINUSE` /
  `EACCES` / other bind errors and exits with a clear fatal log.
- Add process-level safety nets: `uncaughtException` and `unhandledRejection`
  handlers that log a fatal line and **exit hard** (`process.exit(1)`) rather
  than attempting a graceful drain from corrupt state.

## Rationale — why this path

**Timeouts are the only mechanism that bounds latency from inside the
process.** The failure mode (a slow-but-reachable DB) is invisible to any
external supervisor precisely because the process is healthy — it is *waiting*.
The fix must therefore live where the wait happens. The four timeout knobs are
chosen as a layered defense, each closing a different gap:

- `connectionTimeoutMillis: 5000` bounds **how long we wait to acquire a
  connection** from the pool. This converts "infinite hang while the pool is
  exhausted" into a fast, classifiable error.
- `statement_timeout: 10000` is enforced **by Postgres**: the server itself
  aborts a query that runs too long, releasing server-side locks and resources.
- `query_timeout: 10000` is enforced **client-side** by `pg`: it protects
  against the case where the *connection* stalls (so the server-side
  `statement_timeout` never even gets a chance to fire because no bytes flow).
- `idleTimeoutMillis: 30000` recycles idle connections so stale sockets are
  retired proactively, and `max: 10` caps concurrency so the pool cannot itself
  become an unbounded resource sink.

Together these guarantee a request **fails in bounded time** instead of hanging,
and — critically — the resulting error (a pool-acquisition or connect timeout)
is exactly the class that the error handler from D4 maps to a retriable
`503 + Retry-After`. Resilience here is what makes the D4 contract meaningful:
without timeouts there would be no timeout error to classify.

**The pool error listener is the canonical `node-postgres` idiom**, and the
reasoning is structural, not stylistic: an idle-client error is *asynchronous
and request-independent*. There is no call stack to catch it on and no request
to return it to. The pool's `'error'` event is the only place the runtime
surfaces it, and an unlistened `'error'` event is fatal in Node by design.
Registering the listener is the minimal correct primitive — log it, let the
pool discard the dead client, keep serving.

**Fail-fast startup encodes a simple invariant:** a process that cannot
possibly serve correct responses should never accept traffic. Validating the
secret and DB URL *before* `app.listen` means a misconfiguration is a loud boot
crash (caught in CI / on first deploy) instead of a silent per-request
correctness bug discovered in production.

**Hard-exit on `uncaughtException` / `unhandledRejection` is deliberate.** Once
an exception escapes all handlers, the process is in an undefined state —
half-mutated objects, leaked connections, partially-written responses. HARDENING.md
explicitly rejected routing these through the graceful drain because "state is
unreliable." The honest move is to log a fatal line and exit so a supervisor
restarts a clean process; pretending we can cleanly drain from corrupt state is
worse than crashing.

## Alternatives Considered and Rejected

- **Rely on an external supervisor (systemd / Docker / k8s liveness) instead of
  in-process timeouts** — rejected because a supervisor *cannot detect an
  internal queue stall*. When the DB is slow-but-reachable the process is alive
  and the event loop is running; a liveness probe sees a healthy process while
  every real request hangs forever. The stall is only visible from inside, at
  the pool/query boundary, which is exactly where the timeouts live.

- **Route `uncaughtException` through the full graceful-drain path** (the same
  `server.close` + pool drain used for SIGTERM) — rejected because after an
  uncaught exception the process state is unreliable; attempting an orderly
  drain from corrupt state can hang, double-free connections, or emit
  half-formed responses. A hard `process.exit(1)` with a fatal log is the
  correct, predictable behavior; graceful drain is reserved for *intentional*
  shutdown signals where state is known-good.

- **Catch DB errors and convert to HTTP inside `config/db.js`** (an adjacent
  D4-style temptation) — rejected at the data layer because it duplicates error
  classification and leaks HTTP concerns into the data layer; the data layer
  surfaces native errors and the centralized error handler owns the HTTP
  mapping. (Recorded under D4; reinforced here.)

## Consequences

- **Positive:**
  - A slow or unreachable database now fails **in bounded time** (≤ 5 s to
    acquire, ≤ 10 s per query) instead of hanging the request indefinitely; the
    resulting timeout error is classifiable and maps cleanly to a retriable 503.
  - An idle-client / dropped-connection error is logged and absorbed — the pool
    evicts the bad client and keeps serving. It can no longer crash the process.
  - Misconfiguration (missing/weak `JWT_SECRET`, missing `DB_URL`) is a loud
    boot-time crash, not a silent per-request correctness bug.
  - Bind failures and last-resort process errors produce a single structured
    fatal log line, so a supervisor restart is explainable rather than opaque.

- **Trade-offs / residual risk:**
  - The timeout values (`5s` / `10s` / `30s`) are static and workload-tuned by
    judgment, not measured under load; a legitimately long-running query would
    be aborted at 10 s. The mitigation if such a query exists is a scoped
    override on that specific call, not raising the global ceiling.
  - The process-level handlers `process.exit(1)` on the *first* unhandled error.
    This is intentional (clean restart) but means there is no in-process retry —
    correct restart behavior depends on a supervisor existing in production.
  - The hourly idempotency-cleanup `setInterval` added in this commit
    (`index.js:43`) runs **per instance**; in a multi-instance deployment the
    `DELETE` would run on every node. The code comments this as a known
    follow-up: move it to a single external scheduled job (pg_cron / dedicated
    worker). Not a correctness bug (the `DELETE` is idempotent), but wasteful.

## Implementation

- **Files:**
  - `config/db.js:6-14` — pool constructed with `max: 10`,
    `connectionTimeoutMillis: 5000`, `idleTimeoutMillis: 30000`,
    `statement_timeout: 10000`, `query_timeout: 10000`, `application_name`.
  - `config/db.js:18` — `pool.on('error', (err) => logger.error({ err }, 'Idle pg client error'))`.
  - `index.js:9-17` — fail-fast startup validation of `JWT_SECRET` (≥ 16 chars)
    and `DB_URL`, each `process.exit(1)` on failure, before `app.listen`.
  - `index.js:26-35` — `server.on('error', ...)` classifying `EADDRINUSE` /
    `EACCES` / other, fatal log + `process.exit(1)`.
  - `index.js:92-100` — `process.on('uncaughtException', ...)` and
    `process.on('unhandledRejection', ...)`, each fatal log + `process.exit(1)`.
  - (Adjacent in the same commit: graceful SIGTERM/SIGINT drain at
    `index.js:56-87`, and the per-instance idempotency cleanup interval at
    `index.js:43-48`.)
- **Commit:** `4860519`
- **Tests:**
  - `__tests__/db.test.js` — exercises the resilience-hardened
    `queryWithAudit` control flow against a fully mocked `pg` (no real DB). It
    asserts the `BEGIN → set_config → query → COMMIT` ordering
    (`db.test.js:33-57`), that a failing query triggers `ROLLBACK` and still
    releases the client (`db.test.js:68-83`), and that the client is released
    even when `BEGIN` itself rejects, i.e. a connection lost mid-transaction
    (`db.test.js:85-92`) — the release-on-failure guarantee that prevents a
    pool leak under DB instability. The test harness registers the mocked
    `pool.on` (`db.test.js:14`), confirming the error-listener wiring is part
    of module construction.
  - `__tests__/errorHandler.test.js:184-207` — the **runtime consequence** of
    the D9 timeouts: a pool-acquisition / connect timeout error (no `code`,
    matched on message — `'Connection terminated unexpectedly'` and
    `'timeout exceeded when trying to connect'`) is mapped to
    `503` with `Retry-After: 5`. This is the D4 mapping that only becomes
    reachable *because* D9 introduced bounded timeouts that produce such errors
    instead of hanging.

  Note: the process-level handlers in `index.js`
  (`uncaughtException` / `unhandledRejection` / `server.on('error')`) call
  `process.exit`, which is intentionally not unit-tested in-process (it would
  tear down the Jest worker). Their correctness is established by review and by
  the structured fatal-log contract, not by a unit assertion.

## Corrections During Review

None — landed as designed.

(For completeness of the hardening-pass record: the adversarial review *did*
catch two corrections, but they belong to **D6** (`trust proxy` parsing), not
D9, and are documented in that decision's record:
(a) the first `parseTrustProxy` used a loose regex that let IP-shaped garbage
through and crashed Express 5's eager `proxy-addr` compile at boot — fixed
pre-commit with `net.isIP()` validation; and
(b) a follow-up fix (`0f6a8b1`) added CIDR prefix range-checking — IPv4 ≤ 32,
IPv6 ≤ 128 — because `net.isIP()` validates only the address part, so
out-of-range prefixes like `/33` and `/129` still reached `proxy-addr` and
threw `invalid range` at boot. These are recorded here only to prevent
misattribution; D9 itself required no correction.)
