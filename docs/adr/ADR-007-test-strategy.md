# ADR-007: Repair the Jest bootstrap and ratchet coverage to a truthful baseline

- **Status:** Accepted — implemented (`6278928`)
- **Area:** Testing / TDD
- **Date:** 2026-06-15
- **Decision ref:** D7 in HARDENING.md

## Context and Problem

The test harness was silently broken at the configuration layer, and the defect
was invisible because the suite was green for the wrong reason.

`jest.config.js` declared its bootstrap hook under the key
`setupFilesAfterSetup`. **That key does not exist in Jest.** The two real keys
are `setupFiles` (runs once per test file, *before* the test framework and
*before* any module under test is `require`d) and `setupFilesAfterEnv` (runs
*after* the framework is installed, with `expect`/`beforeEach` available, but
*after* import-time module evaluation has already happened). A misspelled key is
not an error in Jest — it is simply ignored. So `jest.setup.js`, whose entire job
is to load `.env.test` into `process.env`, **never ran**.

Why that matters concretely: several modules read environment variables at
**import time**, not at request time. `index.js:9` captures
`const JWT_SECRET = process.env.JWT_SECRET;` and `index.js:14` does
`if (!process.env.DB_URL)` — both evaluated the instant the module is `require`d.
`jest.setup.js:3` is the line that populates those variables:

```js
dotenv.config({ path: './.env.test', quiet: true });
```

With the hook disabled, that `dotenv.config(...)` call never fired, so any test
that imported the real app booted against an empty/host environment. The suite
stayed green only because the tests that exercise these paths mock the
boundaries (`jest.mock('../config/db')`, `jest.mock('jsonwebtoken')` — see
`__tests__/auth.test.js:6-9`) and import `../app` rather than `../index.js`,
sidestepping the fail-fast checks. The harness was therefore one refactor away
from either silently testing against the wrong configuration or hard-failing at
import — a latent, load-bearing bug sitting under a passing build.

Two secondary gaps compounded this. First, `collectCoverageFrom` did **not**
include `config/**`, so the connection pool, logger, and DB wiring — exactly the
modules the rest of the hardening pass (D1, D8, D9) was about to touch — were
excluded from the coverage signal. Second, there was a temptation to set coverage
thresholds aspirationally. Setting thresholds *above* current reality turns
coverage into a gate that fails CI before the very tests meant to satisfy it have
been written, which inverts the TDD loop and trains the team to disable the gate.

## Decision

Four coupled changes, landed together:

1. **Fix the bootstrap key:** `setupFilesAfterSetup` → `setupFiles`. The
   `.env.test` load must happen *before* any module under test is evaluated,
   because the reads are import-time. `setupFiles` is the only hook that runs
   early enough; `setupFilesAfterEnv` would be too late.
2. **Widen the coverage lens:** add `config/**/*.js` to `collectCoverageFrom` so
   the data/infra layer is measured.
3. **Ratchet, do not aspire:** set `coverageThreshold.global` to the current
   *passing* baseline (`lines: 70`, `statements: 70`), not above it.
4. **Pair every fix with its regression test (strict TDD):** each hardening
   decision (D1–D10) lands in its own commit alongside a test that fails before
   the fix and passes after.

## Rationale — why this path

A test configuration is itself code, and a misconfigured harness is worse than no
harness because it manufactures false confidence. The single-line key fix is the
whole ballgame: `setupFiles` is the *correct primitive* because the contract we
need — "environment is populated before the module graph is evaluated" — maps
exactly to Jest's "runs before the test framework is installed in the
environment" guarantee. `setupFilesAfterEnv` runs after the framework is wired up,
which is after `require('../app')` would already have read a still-empty
`process.env`. Choosing the wrong one of these two hooks reintroduces the exact
bug under a different spelling.

Ratcheting thresholds to the current baseline rather than an ambition is the
disciplined move. A threshold's job is to prevent **regression** — to ensure the
next commit does not lower coverage. It is not a planning document. If you set
`lines: 90` while sitting at 72, every honest commit goes red, and the team's
rational response is to delete the gate. Setting it *at* the baseline (70) makes
the gate a ratchet: it can only be raised deliberately as real tests land, and it
catches any backslide immediately. This is the same "land it as a floor, raise it
as documentation" reasoning applied to dependency versions in D5.

Strict TDD pairing (fix + regression test in the same commit) is what makes the
other nine decisions *durable* rather than *momentary*. Without a captured
regression test, a fix is a one-time event that the next refactor can silently
undo. With one, the fix becomes an invariant the suite defends forever.

## Alternatives Considered and Rejected

- **Set ambitious coverage thresholds now** — rejected because it breaks CI
  before the tests that would satisfy it exist. A red gate on honest commits
  trains the team to bypass the gate; coverage must ratchet up behind real tests,
  never lead them.
- **Use `setupFilesAfterEnv` instead of `setupFiles`** — rejected because it runs
  *after* import-time module evaluation. By the time it executes, `index.js:9`
  and `index.js:14` (and any other module-scope `process.env` read) have already
  observed an unpopulated environment. It is the right hook for code that needs
  `expect`/matchers during setup, the wrong hook for loading env that import-time
  code depends on.
- **Defer tests / fix code first, test later** — rejected because it abandons the
  strict-TDD contract the whole hardening pass relies on. An untested fix has no
  guard against regression; the next change can silently reopen the hole the audit
  found.

## Consequences

- **Positive:** `.env.test` now actually loads before the module graph evaluates,
  so import-time env reads behave deterministically across machines and CI. The
  coverage signal now includes the `config/**` layer that D1/D8/D9 modified.
  Thresholds are a true ratchet — CI fails on regression, not on honest
  in-progress work. Every hardening fix ships with a regression test, so the
  full suite (160 tests across 14 suites) is the durable contract that defends
  all ten decisions. The harness no longer manufactures false confidence.
- **Trade-offs / residual risk:** `.env.test` is intentionally gitignored
  (`.gitignore`: `.env.*` with `!.env.example`), so the harness depends on a file
  that is not in version control; a fresh clone must materialize it from
  `.env.example` or tests that rely on real env values can drift. The
  `70/lines` / `70/statements` floor is honest but modest, and **no
  branch/function thresholds are enforced yet** — branch coverage can regress
  silently until those are added. The ratchet only protects against going below
  70; raising the floor as new tests land remains a manual follow-up.

## Implementation

- **Files:**
  - `jest.config.js:4` — `setupFiles: ['./jest.setup.js']` (was the no-op
    `setupFilesAfterSetup`).
  - `jest.config.js:12` — `'config/**/*.js'` added to `collectCoverageFrom`.
  - `jest.config.js:14-19` — `coverageThreshold.global` pinned at `lines: 70`,
    `statements: 70`.
  - `jest.setup.js:2-3` — `dotenv.config({ path: './.env.test', quiet: true })`,
    the load that the key fix re-enables.
  - `package.json` — `engines` (`node>=20`), and `audit:ci`/`lint`/`format`
    scripts added in the same commit (CI plumbing that accompanies the test fix).
- **Commit:** `6278928` (`build(deps): fix all prod vulns via npm audit fix; fix
  jest setup bug`). The strict-TDD pairing for the remaining decisions landed as
  per-area commits (`4860519`, `74a8a48`, `455535a`, `43c59a8`).
- **Tests:** The decision is validated by the suite as a whole rather than a
  single assertion, since D7 *is* the harness. The per-decision regression tests
  under `__tests__/` are the concrete payload of the strict-TDD contract:
  `errorHandler.test.js` (D4/D8 — 503 mapping and log-level-by-class),
  `parseTrustProxy.test.js` (D6 — invalid tokens collapse to `false`),
  `loginLimiter.test.js` (D6 — per-account lockout), `idempotency.test.js`
  (D2/D3 — atomic reserve, 2xx-only caching), `validate.test.js` (D10 —
  assign-back and bounds), `db.test.js` (D1/D9 — pool, transaction-local GUC),
  and `logger.test.js` (D8 — redaction). Full run:
  **160 passed, 14 suites, 0 real DB connections** (all boundaries mocked).

## Corrections During Review

The D7 changes themselves landed as designed. The strict-TDD harness that D7
established is, however, what *caught and proved* two later corrections in
**D6 (`parseTrustProxy`)** — included here because D7 is the mechanism that made
adversarial review and regression-locking possible:

1. **Loose-regex boot crash (caught by adversarial review, fixed pre-commit).**
   The first `parseTrustProxy` implementation classified proxy tokens with a
   loose hex/dot/colon regex. Express 5 compiles the `trust proxy` value through
   `proxy-addr` **eagerly at `app.set()` time**, so IP-shaped garbage (`abc`,
   `deadbeef`, an uppercase preset like `LOOPBACK`) produced a non-empty list that
   threw **synchronously and crashed the API at boot** — the opposite of failing
   safe. The fix replaced the regex with real `net.isIP()` validation, so any
   invalid token collapses to the secure `false` default. This was caught before
   the commit landed and locked in by `__tests__/parseTrustProxy.test.js`.

2. **Out-of-range CIDR prefix (follow-up fix, commit `0f6a8b1`).** `net.isIP()`
   validates only the **address** part of a token, so CIDR notations with an
   out-of-range prefix — `10.0.0.0/999`, IPv4 `/33`, IPv6 `/129` — still passed
   the address check, reached `proxy-addr`, and threw `invalid range` at boot.
   The follow-up made `isIpToken` **range-check the prefix per family** (IPv4 ≤ 32,
   IPv6 ≤ 128) so malformed CIDRs also collapse to `false`. Commit `0f6a8b1`
   (`fix(security): reject out-of-range CIDR prefixes in parseTrustProxy`).

Both corrections are correct because they move classification from a *shape*
heuristic (a regex that approximates "looks like an IP") to *semantic* validation
(`net.isIP` for the address, explicit family-aware bounds for the prefix), which
is the only input `proxy-addr` will accept without throwing. The deeper lesson,
and the reason this sits in the D7 ADR: the repaired harness is what turned each
of these from a latent boot crash into a captured, permanent regression test.
