# ADR-004: Map DB-unreachable failures to a retriable 503

- **Status:** Accepted — implemented (`74a8a48`)
- **Area:** Error handling / availability
- **Date:** 2026-06-15
- **Decision ref:** D4 in HARDENING.md

## Context and Problem

The centralized Express error handler (`middleware/errorHandler.js`) is the single
place where unhandled errors are turned into HTTP responses. Before this change,
its tail was a generic fallback that mapped anything without a `statusCode` to
`500`:

```js
res.status(err.statusCode || 500).json({ ... });
```

The problem is mechanical and specific: **raw connection errors from `pg` and the
Node network stack do not carry an HTTP `statusCode`.** When Postgres is down,
when the pool cannot hand out a client, or when DNS/route resolution fails, `pg`
throws either:

- a Node `Error` with a `.code` like `ECONNREFUSED` / `ETIMEDOUT` /
  `EHOSTUNREACH` / `ENOTFOUND`, or
- a `pg` error with a SQLSTATE in the connection-failure class
  (`08006`, `08001`, `08004`), `57P03` (cannot connect now / server starting),
  or `53300` (too many connections), or
- on a **pool acquisition timeout**, a plain `Error` with *no* `.code` at all
  (e.g. `"Connection terminated unexpectedly"`, `"timeout exceeded when trying to
  connect"`).

None of these has a `statusCode`, so every one of them fell through to the
generic branch and surfaced as **`500 Internal Server Error`**.

Why that mattered: `500` is, by HTTP semantics, a **non-retriable** server fault
— it tells the caller "this request is broken, do not blindly retry." But a DB
that is briefly unreachable (restart, failover, transient saturation) is the
textbook **transient** condition: the *correct* signal is `503 Service
Unavailable` with a `Retry-After` header, which tells clients, load balancers,
and proxies to back off and retry. Returning `500` here misclassifies a
self-healing outage as a permanent application bug, defeats upstream retry/circuit
logic, and pollutes the error stream with false "internal error" alarms during
what is really a dependency blip.

## Decision

Add a dedicated **connection-error branch** to the error handler, placed
**before the generic `500` fallback**, that classifies DB-unreachable failures
via a fixed allowlist and maps them to **`503` with `Retry-After: 5`**.

Classification (`isConnectionError`, `middleware/errorHandler.js:32-43`) matches:

1. `err.code` in a frozen `Set` of Node network codes
   (`ECONNREFUSED`, `ETIMEDOUT`, `EHOSTUNREACH`, `ENOTFOUND`) and `pg` SQLSTATEs
   (`08006`, `08001`, `08004`, `57P03`, `53300`)
   — `CONNECTION_ERROR_CODES`, `middleware/errorHandler.js:13-25`.
2. As a **guarded last resort only**, a substring match against
   `POOL_TIMEOUT_HINTS` (`'connection terminated'`, `'timeout exceeded'`,
   `'pool'`) — but *only* when the error has **neither** a `statusCode` **nor**
   any `code` (`middleware/errorHandler.js:38-41`), so a codeless pool timeout is
   caught without ever reclassifying an already-typed error.

The branch itself (`middleware/errorHandler.js:104-107`) sets `Retry-After: 5`
and returns `503 { error: 'Service temporarily unavailable.' }`.

## Rationale — why this path

A `503 + Retry-After` is the HTTP-correct primitive for "the dependency is
transiently down, try again shortly." The decision is essentially a
**translation from the data layer's failure vocabulary (errno / SQLSTATE) into
the transport layer's availability vocabulary (HTTP status)** — and the error
handler is the only layer that already owns that translation for every other
error type, so it is the natural home for it.

The classification is deliberately an **allowlist, not a heuristic**:

- Matching on a **closed set of known connection codes/SQLSTATEs** means the
  branch is precise — it fires exactly when the DB is genuinely unreachable, and
  never speculatively. A real application bug that happens to bubble up keeps its
  `500`, which is what an operator needs to see.
- The pool-timeout message match is the one fuzzy case, because node-postgres
  throws a **codeless plain `Error`** on pool-acquisition timeout — there is no
  structured field to match on. It is fenced behind `!err.statusCode && !err.code`
  so it can only ever upgrade a *completely untyped* error; an error that already
  carries a code or an HTTP status is untouchable by the string match. This keeps
  the fuzziness from leaking into the rest of the pipeline.

Ordering is load-bearing: the branch sits **after** the typed branches
(`AppError`, `ZodError`, `MulterError`, the `23505`/`23503` constraint mappings)
and **before** the generic fallback (`middleware/errorHandler.js:104` vs. the
`500` at `:111`). That ordering guarantees we never downgrade a
deliberately-typed error into a 503, and never let a connection error slip
through to a 500.

## Alternatives Considered and Rejected

- **Re-wrap connection errors in the data layer (`config/db.js`)** — rejected
  because it duplicates the error-classification logic that already lives in the
  centralized handler, and it **leaks HTTP concerns (status codes, `Retry-After`)
  into the data layer**, which should know nothing about transport. The data
  layer's job is to surface `errno`/SQLSTATE faithfully; mapping those to HTTP is
  the error handler's single responsibility. Splitting it across two layers
  invites drift between them.

- **Map *any* unknown / statusless error to 503** — rejected because it **masks
  real bugs**. A `503` tells the client "retry, this is transient." If a genuine
  programming fault (a `TypeError`, a logic bug) also returned `503`, clients
  would retry a permanently-broken request forever, and operators would lose the
  `500` signal that distinguishes "our code is broken" from "our dependency is
  briefly down." The allowlist preserves that distinction.

## Consequences

- **Positive:**
  - Transient DB outages now produce the HTTP-correct, retriable `503` with
    `Retry-After: 5`, so well-behaved clients, proxies, and load balancers back
    off and retry instead of treating the blip as a hard failure.
  - Operators get a clean signal split: a `503` spike means "dependency
    unreachable," a `500` spike means "our code broke." Combined with D8's
    log-level-by-class, connection blips no longer drown the error stream.
  - The mapping is centralized and table-driven (`CONNECTION_ERROR_CODES`), so
    extending it to a new code is a one-line allowlist edit with an obvious test.

- **Trade-offs / residual risk:**
  - `Retry-After: 5` is a **fixed, hardcoded** value, not adaptive — it does not
    back off further under sustained outage, and it is not jittered, so a
    thundering-herd retry at the 5-second mark is theoretically possible under
    heavy load. Acceptable for a local-first single-instance API; revisit if this
    ever fronts many aggressive clients.
  - The pool-timeout path relies on **substring matching of an error message**,
    which is inherently fragile to upstream wording changes in `pg`. The
    `!statusCode && !code` guard contains the blast radius (it can only ever
    *add* a 503 classification to an otherwise-untyped error, never steal one),
    and the regression suite pins the exact messages we match, so a `pg` change
    would surface as a failing test rather than a silent miss.

## Implementation

- **Files:**
  - `middleware/errorHandler.js:13-25` — `CONNECTION_ERROR_CODES` allowlist
    (Node codes + `pg` SQLSTATEs).
  - `middleware/errorHandler.js:30` — `POOL_TIMEOUT_HINTS` substrings for codeless
    pool timeouts.
  - `middleware/errorHandler.js:32-43` — `isConnectionError` helper (code match,
    then guarded message match).
  - `middleware/errorHandler.js:104-107` — the `503 + Retry-After: 5` branch,
    placed immediately before the generic `500` fallback at `:111`.
- **Commit:** `74a8a48` (`feat(errors): 503 on DB-unreachable, Multer mapping,
  log secret redaction` — the D4/D8/D10 work unit; suite was 119/119 green at that
  commit).
- **Tests:** `__tests__/errorHandler.test.js`, suite `DB connection errors -> 503`
  (`:154-219`):
  - parametrized over all four network codes (`:158-169`) and all five SQLSTATEs
    (`:171-182`), asserting `503`, `Retry-After: 5`, and the
    `'Service temporarily unavailable.'` body for each;
  - two codeless pool-timeout cases — `'Connection terminated unexpectedly'`
    (`:184-196`) and `'timeout exceeded when trying to connect'` (`:198-207`) —
    asserting they reach `503` via the guarded message match;
  - a **negative** case (`:209-218`): an arbitrary `Error('something unrelated
    broke')` must map to `500` and must **not** set `Retry-After`, proving the
    allowlist does not over-trigger and that unknown bugs keep their non-retriable
    `500`.

## Corrections During Review

None — landed as designed. The connection-error branch, the allowlist, and the
guarded codeless-timeout match shipped in `74a8a48` exactly as specified in D4,
with the negative-case test confirming it does not over-classify. (The
adversarial-review corrections recorded in HARDENING.md — the `parseTrustProxy`
boot crash and the out-of-range CIDR prefix follow-up — belong to D6, not to this
decision.)
