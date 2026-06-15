# ADR-008: Centralized log redaction and log-level-by-error-class

- **Status:** Accepted — implemented (`74a8a48`)
- **Area:** Observability / secret hygiene
- **Date:** 2026-06-15
- **Decision ref:** D8 in HARDENING.md

## Context and Problem

This service uses `pino-http` for request logging. `pino-http` builds a log
record for every request and, by default, serializes the incoming request under
a `req` key — including `req.headers`. That means the **`Authorization` header is
written to the log stream in cleartext on every single request**.

In this API the `Authorization` header carries a live Bearer JWT with a 24-hour
expiry (see the auth/login flow and the per-account login throttle from D6). So
the concrete defect is: **a valid, replayable 24h credential is emitted in
plaintext to stdout/log files on every authenticated request**. Anyone with read
access to the logs (a log aggregator, a shared file, a misconfigured drain, a
shoulder-surf of a terminal) can lift a token and impersonate the user until it
expires. The same exposure applies to `Cookie` (session material) and to the
client-supplied `x-idempotency-key` / `x-api-key` headers.

The 7-dimension adversarial audit flagged this under the observability/secret-
hygiene dimension: secrets must never transit the log pipeline. HARDENING.md
states the mechanism plainly — *"pino-http logs the full `Authorization` (live
24h JWT) in cleartext on every request."*

There is a second, related observability defect handled in the same decision.
The error handler logged **every** error at `logger.error`
(`config -> middleware/errorHandler.js` originally did
`logger.error({ err, reqId: req.id }, 'Unhandled error')` unconditionally — see
the `-` side of the diff in `74a8a48`). That means routine, *expected*
operational 4xx errors (a 404 for a missing record, a 401 for a bad token, a 409
on a duplicate) land in the `error` stream right next to genuine 5xx incidents.
The signal-to-noise ratio collapses: on-call alerting and error dashboards key on
`error`-level volume, and an expected stream of 404s drowns out the one 500 that
actually matters. Wrong severity is itself an observability bug.

## Decision

Two coordinated changes, both landed in commit `74a8a48`:

1. **Redact secrets at the logger, centrally.** Configure pino's native
   `redact` option on the shared logger singleton with a fixed path list —
   `req.headers.authorization`, `req.headers.cookie`,
   `req.headers["x-idempotency-key"]`, `req.headers["x-api-key"]` — replacing the
   value with the censor marker `[REDACTED]`.

2. **Pick log level by error class in the error handler.** An error that is an
   `AppError`, is `isOperational`, and has a `4xx` status is logged at `warn`;
   everything else (5xx, non-`AppError`, non-operational) is logged at `error`.

## Rationale — why this path

**Redaction belongs at the logger, not at each call site.** pino's `redact` is
the correct primitive because it operates on the serialized record *as a built-in
fast-redaction pass*, so it is applied uniformly to **every** record the logger
emits, including the ones `pino-http` produces automatically. There is no call
site to forget. A developer who adds a new `logger.info({ req }, ...)` tomorrow is
covered for free. Centralizing the policy in one file (`config/logger.js`) also
makes the secret inventory auditable: the list of sensitive headers lives in
exactly one place.

The `req.` prefix on each path is **load-bearing**, and it is the easiest thing
to get wrong. `pino-http` nests headers under `req.headers`, so a path of
`headers.authorization` (or just `authorization`) would silently match nothing
and the token would still leak. The code comment at `config/logger.js:7-9` exists
precisely to capture this gotcha. The bracket syntax
(`req.headers["x-idempotency-key"]`) is required for header names containing a
hyphen, since dot notation cannot express `x-idempotency-key` as a single key.

**Level-by-class is the right model because severity is a property of the error,
not of the fact that an error occurred.** The `AppError` hierarchy already encodes
the two facts we need: `statusCode` (is this the client's fault or ours?) and
`isOperational` (is this an expected, anticipated condition?). Reusing that
existing classification — rather than inventing a parallel severity map — keeps
one source of truth. A 4xx operational error is, by definition, an expected
outcome of a well-behaved system handling bad input; `warn` says "noted, not an
incident." A 5xx — or any error we did not model as operational — is a real
failure and stays at `error`. Crucially, the guard requires **all three**
conditions (`instanceof AppError && isOperational && 4xx`), so an `AppError`
deliberately constructed as a non-operational 5xx (e.g. `new AppError('...', 503,
false)`) correctly logs at `error`, not `warn`.

## Alternatives Considered and Rejected

- **Custom header-allowlist serializer** — rejected for now (recorded in
  HARDENING.md as an explicit *follow-up*, not as the chosen primitive). A
  serializer that emits only an allowlist of known-safe headers would be
  strictly more secure against *unknown future* sensitive headers (default-deny
  vs. the current default-allow-with-a-denylist). It was deferred because it is a
  larger behavioral change to the request log shape and risks dropping headers
  operators rely on; the denylist closes the known, proven exposure now. The
  residual risk this trade-off leaves is documented in Consequences.

- **Raise `LOG_LEVEL` (e.g. to `warn` or `error`)** — rejected because it
  "throws away observability" (HARDENING.md). Suppressing `info` would hide the
  per-request access log entirely, which is the opposite of what an
  observability fix should do, and it would not even redact the secret — the
  `Authorization` header still leaks the moment any request *does* log. It treats
  a redaction problem with a volume knob.

- **Redact at each `logger` call site / scrub in app code** — rejected
  (implicit, by choosing the central `redact`). It is unenforceable: the
  `pino-http` automatic request log is not a call site you control, and every new
  log statement becomes a place to leak. Defense that depends on remembering is
  not defense.

- **A separate severity map keyed off status code alone** — rejected (implicit,
  by reusing `AppError.isOperational`). Status code alone is insufficient: a
  programmer-error that happens to carry a 4xx, or an operational error
  deliberately marked 5xx, would be miscategorized. The existing operational flag
  already carries the intent.

## Consequences

- **Positive:**
  - Live JWTs, cookies, idempotency keys, and API keys never reach the log
    stream — the concrete 24h-credential leak is closed for every request path,
    automatic or manual.
  - The redaction policy and the sensitive-header inventory live in one file, so
    they are auditable and extend trivially (add a path, get coverage
    everywhere).
  - Error dashboards and alerting regain signal: expected 4xx traffic sits at
    `warn`, so `error`-level volume once again means "something is actually
    wrong." On-call noise drops.
  - Reuses the existing `AppError` classification, so there is no second source
    of truth to keep in sync.

- **Trade-offs / residual risk:**
  - The redaction is a **denylist**, not an allowlist. A *new* sensitive header
    introduced later (say `x-refresh-token`) would leak until its path is added.
    The allowlist serializer follow-up noted above is the planned mitigation.
  - The path list must be kept in sync if the logging library changes how it
    nests request data; the `req.` prefix dependency is exactly the kind of
    silent-no-op failure that a typo reintroduces. The unit test below is the
    guard against that regression.
  - Redaction operates on the structured `req.headers` object. Anything that
    bypasses that shape — e.g. someone manually concatenating a header value into
    a log *message string* — is not covered by path-based redaction. The team
    convention is to log structured fields, never to interpolate secrets into
    messages.

## Implementation

- **Files:**
  - `config/logger.js:10-21` — the pino singleton with the `redact` block
    (`paths` at `config/logger.js:13-18`, `censor: '[REDACTED]'` at
    `config/logger.js:19`). The `req.`-prefix rationale is documented at
    `config/logger.js:7-9`.
  - `middleware/errorHandler.js:47-59` — log-level-by-class: the
    `isOperational4xx` guard (`middleware/errorHandler.js:49-53`) and the
    `warn`/`error` branch (`middleware/errorHandler.js:55-59`).
  - `src/errors/AppError.js:11-16` — the `AppError` base constructor that
    supplies the `statusCode` and `isOperational` fields the guard reads.
- **Commit:** `74a8a48` (`feat(errors): 503 on DB-unreachable, Multer mapping,
  log secret redaction`). This commit bundles the D4 (503-on-DB-unreachable) and
  D10-multer work into the same hardening work unit; the D8 portions are the
  `config/logger.js` redact block and the `errorHandler` level branch.
- **Tests:**
  - `__tests__/logger.test.js` — the redaction suite. It builds a pino instance
    with the *same* redact paths, logs a record containing a real-looking
    `Bearer` token plus cookie/idempotency/api-key values, and asserts the raw
    secret substrings (`super-secret-jwt`, `session=abc123`, `idem-key-xyz`,
    `secret-api-key`) are **absent** from the serialized output, that
    `[REDACTED]` is **present**, and that each redacted header equals exactly
    `'[REDACTED]'` (`__tests__/logger.test.js:35-68`). A second `describe`
    (`__tests__/logger.test.js:71-92`) smoke-checks that the real
    `config/logger` module loads and exposes `info`/`warn`/`error`.
  - `__tests__/errorHandler.test.js` — the `Log level by error class (D8)` suite
    (`__tests__/errorHandler.test.js:287-324`). It asserts: an operational 4xx
    (`NotFoundError`) logs at `warn` and **not** `error`, with payload
    `{ err, reqId }`; an unknown 5xx (`new Error('boom')`) logs at `error` and
    not `warn`; and an `AppError` deliberately constructed with a 5xx status
    (`new AppError('downstream failure', 503)`) logs at `error`, not `warn`. The
    logger is replaced with `jest.fn()` spies at the top of the file
    (`__tests__/errorHandler.test.js:8-13`) so the level choice is directly
    observable.

## Corrections During Review

**None for the D8 code itself — it landed as designed.** The redaction block and
the level-by-class branch were implemented as described and verified by the paired
tests; no correction to this code was required during adversarial review.

One scope note for accuracy: the allowlist-serializer mentioned in the
Alternatives section was **not** a correction — it was recorded up front in
HARDENING.md as a deliberate *follow-up* (the chosen denylist intentionally closes
the proven, known exposure first). It is tracked as residual risk in Consequences,
not as a defect found after the fact.

(For completeness: the well-known boot-crash and CIDR-range corrections from the
adversarial review belong to **D6**'s `parseTrustProxy`, a different decision and
commit. They are documented in ADR-006 / the D6 "Corrections found during review"
section of HARDENING.md and are not in scope for this redaction/log-level ADR.)
