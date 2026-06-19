# Hardening ADRs — PortfolioAPI

This directory records the architecture decisions made during the
security/robustness hardening pass on the local-first Express 5 backend
(`harden/local-first-robust`). The full decision-level narrative — including the
alternatives that were considered and rejected — lives in
[`../../HARDENING.md`](../../HARDENING.md); each decision is also captured as its
own standalone ADR here.

> Start here: **[ADR-000 — System Overview and Rationale](ADR-000-system-overview-and-rationale.md)**
> for the whole-system picture; the ADRs below cover the individual hardening
> decisions.

## What this pass was

The hardening pass was driven by an **adversarial 7-dimension audit** that
produced **56 confirmed findings — 15 high, 19 medium, 22 low**. Those findings
were distilled into **ten decisions (D1–D10)**, each landed as its own reviewable
commit alongside a **paired regression test** under strict TDD: every fix ships
with a test that fails before the change and passes after, so each decision
becomes an invariant the suite defends rather than a one-time event.

The full test suite is currently **160 tests across 14 suites, all green, with
zero real DB connections** (every boundary — `pg`, `jsonwebtoken`, HTTP — is
mocked).

## The ten ADRs

| # | Title | Area | Status | Commit |
| --- | --- | --- | --- | --- |
| 001 | [Make the Postgres audit context GUC transaction-local](ADR-001-audit-context-guc-leak.md) | Data integrity / Postgres audit | Accepted | `4860519` |
| 002 | [Atomic reserve-before-execute idempotency](ADR-002-idempotency-concurrency.md) | Idempotency / correctness | Accepted | `4860519` |
| 003 | [Idempotency caching policy and key expiry (TTL)](ADR-003-idempotency-caching-policy.md) | Idempotency / TTL | Accepted | `4860519` |
| 004 | [Map DB-unreachable failures to a retriable 503](ADR-004-db-unreachable-503.md) | Error handling / availability | Accepted | `74a8a48` |
| 005 | [Dependency remediation via in-range `npm audit fix`](ADR-005-dependency-remediation.md) | Supply chain / dependencies | Accepted | `6278928` |
| 006 | [Default `trust proxy` to false and add a per-account login throttle](ADR-006-trust-proxy-and-brute-force.md) | Auth / rate limiting | Accepted | `455535a` (CIDR follow-up `0f6a8b1`) |
| 007 | [Repair the Jest bootstrap and ratchet coverage to a truthful baseline](ADR-007-test-strategy.md) | Testing / TDD | Accepted | `6278928` |
| 008 | [Centralized log redaction and log-level-by-error-class](ADR-008-log-redaction-and-levels.md) | Observability / secret hygiene | Accepted | `74a8a48` |
| 009 | [Database pool resilience and process-level safety nets](ADR-009-pool-resilience-process-safety.md) | Resilience / process safety | Accepted | `4860519` |
| 010 | [Enforce the validation contract and bound the input/DoS surface](ADR-010-validation-contract.md) | Input validation / DoS surface | Accepted | `43c59a8` |

## How to study this

Read by theme, not by number — the ADRs cluster into five groups, and reading a
group together shows how the individual fixes reinforce one another.

### 1. Data integrity & idempotency — D1 / D2 / D3 / D9
[ADR-001](ADR-001-audit-context-guc-leak.md) · [ADR-002](ADR-002-idempotency-concurrency.md) · [ADR-003](ADR-003-idempotency-caching-policy.md) · [ADR-009](ADR-009-pool-resilience-process-safety.md)

Teaches how to make the **data store the single point of truth and serialization**:
a transaction-local GUC so audit identity cannot leak across pooled connections
(D1), an `INSERT ... ON CONFLICT` reservation so exactly-once survives concurrency
and multiple processes (D2), a caching/TTL policy so only successes are replayed
and the key table stays bounded (D3), and a pool hardened with timeouts and an
idle-error listener so a DB hiccup fails in bounded time instead of hanging or
crashing (D9). Read D9 last in this group: its timeouts are what *produce* the
classifiable errors D4 then maps.

### 2. Error handling & availability — D4 / D8
[ADR-004](ADR-004-db-unreachable-503.md) · [ADR-008](ADR-008-log-redaction-and-levels.md)

Teaches how the **centralized error handler is the one place transport-level
concerns belong**: translating the data layer's failure vocabulary
(errno / SQLSTATE) into the right HTTP status — a retriable `503 + Retry-After`
for a transient DB outage instead of a misleading non-retriable `500` (D4) — and
choosing log severity by error *class* so expected 4xx traffic sits at `warn` and
real failures stand out at `error` (D8). Together they restore a clean operator
signal: a `503` spike means "dependency down," a `500` spike means "our code
broke."

### 3. Auth & rate limiting — D6
[ADR-006](ADR-006-trust-proxy-and-brute-force.md)

Teaches **fail-safe defaults for trust**: why `trust proxy` must default to
`false` (an enabled blanket trust lets a direct client forge `req.ip` via
`X-Forwarded-For` and bypass every IP-keyed limiter — proven 20/20 in the audit),
why IP validation must be semantic (`net.isIP` + CIDR range-checks) not a shape
regex, and why a brute-force defense must be keyed per-account
(`email + ip`, reset-on-success) to actually stop password grinding.

### 4. Input validation — D10
[ADR-010](ADR-010-validation-contract.md)

Teaches the difference between **checking and validating**: Zod's coercion,
defaults, and key-stripping only exist on `schema.parse()`'s return value, so a
`validate()` that discards that value enforces nothing. The fix assigns the
parsed output back (working around Express 5's getter-only `req.query`/`req.params`
via writable `req.validatedQuery`/`req.validatedParams` mirrors), bounds every
schema, and caps the JSON body — closing the unbounded-pagination, unbounded-body,
and mistyped-string DoS vectors.

### 5. Supply chain & testing — D5 / D7
[ADR-005](ADR-005-dependency-remediation.md) · [ADR-007](ADR-007-test-strategy.md)

Teaches **durability over momentary fixes**: closing all five production
advisories with an in-range `npm audit fix` (no major bump, no `overrides`) and
locking it behind a CI audit gate (D5), and repairing a silently-broken Jest
bootstrap (`setupFilesAfterSetup` → `setupFiles`) plus ratcheting coverage to the
*current* baseline rather than an aspiration (D7). D7 is the meta-decision: the
strict-TDD harness it establishes is what turns the other nine fixes into
permanent regression-locked invariants — and is what made the adversarial review
below possible.

## Corrections found by adversarial review

Most decisions landed exactly as designed. The exceptions are what the review and
recovery process caught — and they are the most instructive part of the pass,
because they show defects that a passing build would have hidden.

### D6 — boot-crash from a shape-only regex (caught by adversarial review, fixed pre-commit)
Express 5 compiles the `trust proxy` value through `proxy-addr` **eagerly at
`app.set()` time**, and `proxy-addr` throws *synchronously* on an invalid value.
The first `parseTrustProxy` validated tokens with a loose hex/dot/colon regex, so
IP-*shaped* garbage (`abc`, `deadbeef`, the uppercase preset `LOOPBACK`) passed
the shape check, produced a non-empty list, and **crashed the API at boot** — the
exact opposite of failing safe. Adversarial review caught this before the commit
landed; the fix replaces the regex with real `net.isIP()` validation so any
invalid token collapses to the secure `false` default. See
[ADR-006 → Corrections](ADR-006-trust-proxy-and-brute-force.md#corrections-during-review).

### D6 — out-of-range CIDR prefix (follow-up fix `0f6a8b1`)
`net.isIP()` validates only the **address** part of a token, so CIDR notations
with an out-of-range prefix — `10.0.0.0/999`, IPv4 `/33`, IPv6 `/129` — still
passed the new validation and *still* reached `proxy-addr`, which threw
`invalid range` at boot. The follow-up made `isIpToken` range-check the prefix per
family (IPv4 ≤ 32, IPv6 ≤ 128), restoring the invariant that anything
`parseTrustProxy` returns is safe to compile.

**Why it matters:** both were latent boot crashes — the process would not even
start under a misconfigured or hostile `TRUST_PROXY`. A shape heuristic that
"looks like an IP" is not the same as the semantic validity `proxy-addr` demands;
the lesson is to validate against the *actual consumer's* contract, and the
repaired D7 harness is what turned each crash into a captured permanent regression
test (`__tests__/parseTrustProxy.test.js` compiles every parsed result through
`proxy-addr` and asserts it never throws).

### D4 / D10-multer — recovery of power-loss-interrupted wiring
The D4 (503-on-DB-unreachable), D8 (log redaction / level-by-class), and
D10-multer (`MulterError` → 413/400 mapping) work shared a single hardening work
unit (`74a8a48`) in `middleware/errorHandler.js`. A power loss interrupted that
session mid-edit, leaving the error-handler branches and the multer mapping in a
partially-wired state. Recovery re-established the full chain — the
connection-error allowlist branch placed correctly *before* the generic `500`
fallback, the level-by-class guard, and the multer/size-error mapping — and the
paired regression suites (`__tests__/errorHandler.test.js`) confirm the ordering
and classification hold end-to-end. **Why it matters:** an interrupted edit can
leave a control half-present and silently inert (e.g. a 503 branch that never
fires because the generic fallback shadows it); only re-running the full suite,
not eyeballing the diff, proves the wiring is actually live.

## Threat model recap

Each high-level risk the audit surfaced is closed by a specific decision:

| Risk | Closed by |
| --- | --- |
| **Audit misattribution** — actor identity leaking across pooled connections into the audit trail | [ADR-001 (D1)](ADR-001-audit-context-guc-leak.md) — transaction-local GUC |
| **Replay / double-execution** — a retried mutation running its side effect twice | [ADR-002 (D2)](ADR-002-idempotency-concurrency.md) — atomic reserve-before-execute (with [ADR-003 (D3)](ADR-003-idempotency-caching-policy.md) caching policy) |
| **Brute-force** — unbounded password grinding against a single account | [ADR-006 (D6)](ADR-006-trust-proxy-and-brute-force.md) — per-account `(email+ip)` login throttle |
| **XFF spoofing** — forging `req.ip` to escape IP-keyed rate limits | [ADR-006 (D6)](ADR-006-trust-proxy-and-brute-force.md) — `trust proxy` defaults to `false` |
| **Secret leakage in logs** — live 24h JWTs / cookies / keys written in cleartext on every request | [ADR-008 (D8)](ADR-008-log-redaction-and-levels.md) — centralized pino `redact` |
| **DoS via unbounded input** — oversized pagination, bodies, and strings exhausting CPU/heap | [ADR-010 (D10)](ADR-010-validation-contract.md) — enforced validation + bounds + `64kb` body cap |
| **Crash-on-DB-loss** — an idle-client error or unhandled rejection taking down the process | [ADR-009 (D9)](ADR-009-pool-resilience-process-safety.md) — pool error listener + timeouts + process safety nets |

Supporting decisions harden the pass itself: [ADR-004 (D4)](ADR-004-db-unreachable-503.md)
makes a transient DB outage a retriable `503` rather than a misleading `500`,
[ADR-005 (D5)](ADR-005-dependency-remediation.md) closes the five production
supply-chain advisories behind a CI gate, and [ADR-007 (D7)](ADR-007-test-strategy.md)
repairs the test harness so all of the above are regression-locked.
