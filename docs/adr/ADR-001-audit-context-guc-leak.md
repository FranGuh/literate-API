# ADR-001: Make the Postgres audit context GUC transaction-local

- **Status:** Accepted — implemented (`4860519`)
- **Area:** Data integrity / Postgres audit
- **Date:** 2026-06-15
- **Decision ref:** D1 in HARDENING.md

## Context and Problem

Every audited write passes through `queryWithAudit` (`config/db.js:28`). Before
this change, the function exposed the actor identity to the database audit
trigger by setting two GUCs (Grand Unified Configuration runtime parameters)
named `audit.user_id` and `audit.ip_address`, and it set them with the
`is_local` flag **false**:

```sql
SELECT set_config('audit.user_id', $1, false), set_config('audit.ip_address', $2, false)
```

The third argument of `set_config(name, value, is_local)` controls the scope of
the assignment:

- `is_local = true` → the value lives only until the end of the **current
  transaction**, then Postgres discards it automatically.
- `is_local = false` → the value is **session-scoped**: it persists for the
  whole lifetime of the database connection, across any number of transactions.

That session scope is the defect. This service runs on a `pg` connection
**pool** (`config/db.js:6`). A pooled connection is checked out, used, and
returned to the pool still physically open — the OS-level session does not end.
So a value written with `is_local = false` survives the `client.release()` and
is still set on that exact backend the next time **any** request checks the same
connection out of the pool.

Concretely: request A (user 42) performs a write, setting `audit.user_id = 42`
session-wide. The connection returns to the pool. Request B (an unauthenticated
caller, or user 99) checks out that same connection. Before B runs its own
`set_config`, the trigger already sees `42` — and if B's path ever fired an
audited write before re-setting the GUC, or if B's `set_config` was skipped on
an error path, B's action gets attributed to user 42. The audit log — the one
artifact you trust precisely when you cannot trust anything else (incident
response, repudiation disputes) — silently records the wrong actor. There is no
exception, no log line, no failed request. It is a **silent correctness leak**
on the integrity control itself.

A second, independent failure mode lived in the trigger. `record_audit()` cast
the incoming IP GUC straight to `inet`. `req.ip` is attacker-influenceable input
(it can be shaped by proxy headers, and even legitimately be an unexpected
value). A malformed value reaching `'...'::inet` raises an exception **inside
the trigger**, and because the trigger runs in the same transaction as the
business write, that exception **aborts the user's INSERT/UPDATE/DELETE**. In
other words: bad audit metadata could take down the actual business write. The
audit mechanism, meant to be a passive observer, could become a denial vector.

## Decision

Make the audit GUC **transaction-local** and make the trigger **NULL-safe**:

1. In `queryWithAudit`, wrap the write in an explicit `BEGIN` / `COMMIT`
   transaction and set both GUCs with `is_local = true`, so Postgres discards
   them at transaction end. On any error, `ROLLBACK` and rethrow; always
   `release()` the client in `finally`.
2. In `record_audit()`, read each GUC defensively (`current_setting(..., true)`
   to tolerate a missing setting, `nullif(..., '')` to treat blank as absent)
   and wrap each `::bigint` / `::inet` cast in its own `BEGIN ... EXCEPTION WHEN
   others THEN ... := NULL; END` block, so a malformed value records `NULL`
   instead of aborting the write.

## Rationale — why this path

`is_local = true` is the **declarative, zero-leak primitive** the database
already provides for exactly this lifecycle. The scope of the audit identity is
"this one transaction" — so we should express that scope directly and let the
engine enforce it, rather than bolt on imperative cleanup that we have to get
right on every code path. Postgres guarantees the discard happens on **both**
`COMMIT` and `ROLLBACK`, with no extra round-trip and no window where a returned
connection still carries stale state. The leak window does not shrink; it
**closes** structurally.

The explicit `BEGIN`/`COMMIT` is required to make the scope meaningful. Outside
an explicit transaction, each statement is its own implicit transaction, so a
transaction-local GUC set in one statement would already be gone before the
write statement runs. Wrapping `set_config` + the write + `COMMIT` in one
transaction is what gives the GUC a body to live in — and, as a bonus, makes the
audit row and the business row atomic: they commit together or roll back
together.

For the trigger, the principle is **the audit path must never be able to break
the business path**. Audit is an observer. Degrading to a `NULL` actor/IP on bad
metadata is strictly better than aborting a valid write; you lose one field of
provenance instead of losing the operation. The nested exception blocks isolate
each cast so one bad field cannot poison the other.

## Alternatives Considered and Rejected

- **`RESET`-after (set session-scoped GUCs, then explicitly reset them after the
  query)** — rejected because it is racy and fragile. It needs a guaranteed
  cleanup step that must run on *every* exit path including thrown errors and
  client errors; a single missed `RESET` re-opens the exact leak. It also costs
  an extra round-trip per write, and it still leaves a window between the write
  and the reset where the stale value is observable. `is_local = true` makes the
  cleanup the database's invariant, not ours.

- **Per-request client binding (pin a dedicated client to each request and
  manage its lifecycle)** — rejected as over-engineered for this service and
  because it *re-introduces* the leak risk: a long-lived per-request client that
  is reused or returned to a pool brings back exactly the session-persistence
  problem we are removing, plus connection-exhaustion and lifecycle-bug surface.
  It solves with infrastructure what a one-flag scope change solves declaratively.

## Consequences

- **Positive:**
  - Cross-request audit misattribution is **structurally impossible** for the
    GUC mechanism — the value cannot outlive its transaction, regardless of pool
    behavior or which connection gets reused.
  - Audit row and business row are now **atomic** (same transaction): no orphan
    business write without its audit entry, and vice versa.
  - Malformed `req.ip` (or any bad audit metadata) can **no longer abort a
    business write**; it degrades to a `NULL` field. The audit observer can no
    longer become a denial vector.

- **Trade-offs / residual risk:**
  - Every audited write now pays for an explicit `BEGIN`/`COMMIT` round-trip
    (the `set_config` is folded into the existing statement budget). This is a
    deliberate, cheap cost for a correctness guarantee on the integrity control.
  - `record_audit()` will now silently store `NULL` for a user/IP it could not
    parse. That is the intended trade (availability of the write over
    completeness of one provenance field), but it means a flood of `NULL` actor
    rows is a signal worth alerting on operationally — it would indicate
    upstream sends a malformed identity/IP. That alerting is a known follow-up,
    not part of this change.
  - The atomicity coupling means a failure to write the audit row now also rolls
    back the business write. That is the correct posture for an audit-required
    system (no un-audited mutations), and is consistent with the failure
    semantics the tests assert.

## Implementation

- **Files:**
  - `config/db.js:28` — `queryWithAudit`: `BEGIN` (`config/db.js:34`),
    transaction-local `set_config(..., true)` (`config/db.js:35-38`), the write
    (`config/db.js:40`), `COMMIT` (`config/db.js:42`), and
    `ROLLBACK`-then-rethrow on error with `release()` in `finally`
    (`config/db.js:44-49`). The pre-change line used `..., false` (session-scoped);
    see the commit diff.
  - `database/script.sql:177` — `record_audit()`: NULL-safe reads via
    `nullif(current_setting('audit.user_id', true), '')::bigint`
    (`database/script.sql:188`) and
    `nullif(current_setting('audit.ip_address', true), '')::inet`
    (`database/script.sql:194`), each wrapped in its own
    `EXCEPTION WHEN others THEN ... := NULL` block
    (`database/script.sql:187-197`).

- **Commit:** `4860519`

- **Tests:** `__tests__/db.test.js` (`describe('queryWithAudit')`) covers the
  decision against a mocked `pg` client (no real DB):
  - *"runs BEGIN, transaction-local set_config, the query, then COMMIT in
    order"* (`__tests__/db.test.js:33`) asserts the exact call sequence
    (`BEGIN` → `set_config` → write → `COMMIT`), and — critically — that the
    `set_config` statement **contains `'true'` and does not contain `'false'`**
    (`__tests__/db.test.js:46-49`). That assertion is the regression lock for
    this ADR: it fails the build if anyone reverts the GUC scope to
    session-level.
  - *"passes null user_id when req.usuario is absent"* (`__tests__/db.test.js:59`)
    asserts the `[null, ip]` binding for unauthenticated writes.
  - *"ROLLBACKs and releases the client when the user query fails"*
    (`__tests__/db.test.js:68`) asserts `ROLLBACK` runs, `COMMIT` does not, and
    the client is released exactly once.
  - *"releases the client even if BEGIN itself rejects"*
    (`__tests__/db.test.js:85`) asserts the `finally` cleanup holds even on the
    earliest failure.

## Corrections During Review

None — landed as designed. The transaction-local GUC scope, the explicit
`BEGIN`/`COMMIT`/`ROLLBACK` control flow, and the NULL-safe trigger casts shipped
in `4860519` exactly as proposed in D1, and the paired regression test in
`__tests__/db.test.js` (the `'true'` / not-`'false'` assertion) was written
alongside the fix under strict TDD. The corrections recorded in HARDENING.md
during adversarial review belong to D6 (`parseTrustProxy`), not to this decision.
