# ADR-002: Atomic reserve-before-execute idempotency

- **Status:** Accepted — implemented (`4860519`)
- **Area:** Idempotency / correctness
- **Date:** 2026-06-15
- **Decision ref:** D2 in HARDENING.md

## Context and Problem

`middleware/idempotency.js` is meant to give POST/PATCH endpoints an
exactly-once guarantee: a client sends an `X-Idempotency-Key`, and a retried
request must never run the side effect twice. The pre-hardening implementation
broke that guarantee under concurrency.

The old control flow was **check-then-act** (read-modify-write with a gap):

1. `SELECT` the row for the derived key.
2. If absent, run the handler.
3. Fire-and-forget `INSERT` of the result *after* the handler finished.

That sequence has a textbook time-of-check-to-time-of-use (TOCTOU) race. Two
concurrent requests carrying the same key both reach step 1 before either has
written anything, both observe "no row", and both proceed to step 2. The side
effect — create a project, insert a like, post a comment — executes **twice**.
The persistence in step 3 only mattered *after* the damage was done, so it could
not prevent the double-execution; it could only cache whichever response won the
final write. The very property the middleware advertised (idempotency) was the
property it failed to deliver precisely when it was needed: on the retry storm
that idempotency keys exist to tame.

A second, subtler defect lived in the failure path. Because a row was written
regardless of outcome and aged out only on a 24h TTL, a single transient handler
error could "poison" a key: the failed attempt left a record behind, and every
honest retry for the next 24 hours would be deflected by that stale row instead
of being allowed to actually succeed.

The mechanism mattered because this middleware sits in front of every mutating,
authenticated route. A broken exactly-once guarantee is not a cosmetic bug — it
is duplicated writes in the system of record, which is exactly the class of
corruption idempotency is purchased to prevent.

## Decision

Replace check-then-act with **atomic reserve-before-execute**, using the
database as the single point of serialization:

1. Add a `status` column to `idempotency_keys` with two states,
   `processing` and `completed`.
2. Reserve the key in one atomic statement:
   `INSERT INTO idempotency_keys (idempotency_key, status) VALUES ($1, 'processing') ON CONFLICT DO NOTHING`.
3. Branch on `rowCount`:
   - `rowCount === 1` → this request **owns** the key; run the handler.
   - `rowCount === 0` → a row already exists; inspect it:
     - `completed` and within TTL → replay the cached 2xx response.
     - `processing` → return `409 Request in progress.` (a sibling request is
       in flight).
     - expired (> 24h) → treat as new and re-reserve.
4. On response settle: persist only 2xx results (`status = 'completed'`);
   on any non-2xx, **delete** the placeholder so a transient error cannot block
   the key for 24h.

The single-instance fast path and the cross-instance / cross-process path are
the *same* code path: correctness rides on the table's `PRIMARY KEY`, not on any
in-process coordination.

## Rationale — why this path

The race exists because the read and the write were two separate operations with
a window between them. The fix is to collapse the check and the reservation into
**one atomic operation that the database arbitrates**. `INSERT ... ON CONFLICT
DO NOTHING` against a `PRIMARY KEY` is exactly that primitive: of N concurrent
inserts of the same key, the storage engine guarantees that exactly one wins
(`rowCount === 1`) and every other observes the conflict (`rowCount === 0`).
There is no gap for a second request to slip through, because the uniqueness
check and the row creation are the same indivisible statement.

Three properties make this the correct primitive for the problem:

- **The winner is unambiguous.** `rowCount` is a definitive ownership signal
  produced by the same statement that performed the mutation — there is nothing
  to re-read and no second decision to get wrong.
- **It is correct across processes for free.** The arbiter is the shared
  `PRIMARY KEY` index, so two Node processes (or two pods) behind the same
  Postgres serialize identically to two requests in one process. No distributed
  lock, no Redis, no leader election.
- **The `status` column turns the in-flight window into a first-class state.**
  A reserved-but-not-yet-completed key is `processing`, which lets a concurrent
  sibling return a clean, semantically honest `409 Request in progress.` instead
  of either blocking on a lock or — worse — being told "no row, go ahead and run
  it again."

The non-2xx delete is the deliberate counterpart to "persist only 2xx": a key
should be *reserved* for the duration of an attempt but only *owned* by a
successful result. Deleting the placeholder on failure keeps a transient error
from masquerading as a completed-but-failed idempotent result for 24 hours.

## Alternatives Considered and Rejected

- **PostgreSQL advisory locks** (`pg_advisory_lock` on a hash of the key) —
  rejected because advisory locks serialize execution but carry **no response
  persistence**: a retry after the original response was sent has nothing to
  replay, so the work runs again. They also **block** the second request on a
  lock instead of returning a clean, immediate `409`, turning a fast rejection
  into a held connection and a latency tail. Locking solves mutual exclusion;
  it does not solve exactly-once result delivery, which is the actual
  requirement.

- **Accept the current behavior** — rejected because it ships a guarantee the
  code does not honor. The endpoint advertises idempotency; under the retry
  conditions that idempotency exists for, it double-executes. Documenting a
  broken invariant is worse than having none, because callers build on the
  promise.

- **In-memory `Set` / Map of in-flight keys** — rejected because it is
  **single-process only**. It would paper over the race within one Node instance
  while doing nothing for a second process, a restart that drops the set, or any
  horizontally scaled deployment. The audit treats the data store as the only
  trustworthy serialization point, and the `PRIMARY KEY` already provides it
  without a second, weaker coordination mechanism that lies under load.

## Consequences

- **Positive:**
  - Exactly-once is now enforced by the database, not by an unguarded
    read-write window. Concurrent same-key requests deterministically resolve to
    one winner plus `409`s.
  - The same code is correct across processes and pods with no extra
    infrastructure — the `PRIMARY KEY` is the coordinator.
  - Transient failures no longer poison a key for 24h: the placeholder is
    deleted on any non-2xx, so honest retries can succeed.
  - Only successful (2xx) responses are cached and replayed, so a one-off 5xx is
    never replayed as if it were a durable result.

- **Trade-offs / residual risk:**
  - Reservation and inspection cost an extra round trip to Postgres on the
    contended path (the `INSERT`, then a `SELECT` when `rowCount === 0`). This is
    the price of using the database as the arbiter; it is paid only when a key
    already exists.
  - The result persistence and the placeholder delete run **after** the response
    is flushed (`res.on('finish'|'close')`, fire-and-forget). If that write
    fails the client already has its correct response, but the key may not be
    cached (a later identical retry would re-run rather than replay). This is an
    accepted, logged-as-non-fatal trade-off, not a correctness hole in the
    exactly-once-per-success path.
  - There is a documented self-heal branch for the rare case where the row
    vanishes between the reserving `INSERT` and the follow-up `SELECT` (e.g. the
    hourly cleanup sweep deletes it in the gap): the middleware re-reserves via
    `INSERT ... ON CONFLICT (idempotency_key) DO UPDATE`. This keeps the race
    closed even against the TTL janitor.
  - Follow-up (D3, same commit): keys age out at the TTL relative to their
    original reservation, and an hourly `setInterval(...).unref()` sweep in
    `index.js` reaps expired rows so the table cannot grow unbounded.

## Implementation

- **Files:**
  - `middleware/idempotency.js:44-49` — the atomic reservation
    (`INSERT ... ON CONFLICT DO NOTHING`).
  - `middleware/idempotency.js:51-93` — the `rowCount === 0` branch: TTL/expiry
    check, `completed` replay, `processing` → `409`, and the
    vanished-row re-reserve (`ON CONFLICT (idempotency_key) DO UPDATE`).
  - `middleware/idempotency.js:78-81` — the `409 Request in progress.` response
    for an in-flight sibling.
  - `middleware/idempotency.js:103-130` — the once-only `settle()`: persist 2xx
    as `completed`, delete the placeholder on non-2xx; bound to
    `res.on('finish')` and `res.on('close')`.
  - `middleware/idempotency.js:37-40` — route-scoped derived key
    `(req.baseUrl || '') + req.path` to avoid cross-router collisions.
  - `database/script.sql:260-266` (as landed in `4860519`) — table DDL:
    `idempotency_key TEXT PRIMARY KEY` (the cross-instance serializer) and
    `status TEXT NOT NULL DEFAULT 'processing'`.
  - `index.js:42-48` — hourly expired-key cleanup `setInterval(...).unref()`.

- **Commit:** `4860519`

- **Tests:** `__tests__/idempotency.test.js` (added in the same commit; `db` is
  mocked, `req`/`res` are fakes that emulate the `status`/`json` API and the
  `finish` lifecycle event). It asserts:
  - **Gating** — skips non-POST/PATCH and skips when the header is absent, with
    zero DB calls (lines 57-73).
  - **First use** — reservation wins (`rowCount: 1`), handler runs, a 201 is
    persisted as `status = 'completed'` with the captured body
    `[<key>, 201, { message: 'created' }]`, and `created_at` is **not** refreshed
    on completion (lines 75-101).
  - **Route scoping** — the dedup key contains `/api/comentarios/5/like` and is
    not the bare-path form that would collide across routers (lines 103-112).
  - **Concurrency / in-flight** — reservation lost (`rowCount: 0`) and an
    existing `processing` row → `409 { error: 'Request in progress.' }`,
    `next` not called (lines 116-130).
  - **Replay** — a `completed` row within TTL replays its cached status/body
    without calling `next` (lines 132-155).
  - **Expiry** — an expired row is re-reserved back to `processing` and the
    handler runs (lines 157-172).
  - **Non-2xx cleanup** — a 500 response triggers
    `DELETE FROM idempotency_keys` and never writes a `completed` row
    (lines 175-200).

## Corrections During Review

None — landed as designed.

The atomic reserve-before-execute design for D2 went in clean in `4860519` with
its paired regression suite. The two review corrections recorded in HARDENING.md
("Corrections found during review") belong to **D6** (`trust proxy` /
`parseTrustProxy`), a different decision, and are documented in that ADR:

1. A loose `parseTrustProxy` regex let IP-shaped garbage (`abc`, `deadbeef`, the
   uppercase preset `LOOPBACK`) through; because Express 5 compiles the
   `trust proxy` value via `proxy-addr` **eagerly** at `app.set()` time, that
   garbage threw synchronously and crashed the API at boot. Caught by adversarial
   review and fixed pre-commit with real `net.isIP()` validation, collapsing any
   invalid token to the secure `false` default.
2. A follow-up fix (`0f6a8b1`) added CIDR prefix range-checking — `net.isIP()`
   validates only the address part, so `10.0.0.0/999`, IPv4 `/33`, and IPv6
   `/129` still reached `proxy-addr` and threw `invalid range` at boot. The token
   validator now range-checks the prefix per family (IPv4 ≤ 32, IPv6 ≤ 128).

Neither touched `middleware/idempotency.js`; they are noted here only to draw the
boundary cleanly and point study to the correct ADR.
