# ADR-003: Idempotency Caching Policy and Key Expiry (TTL)

- **Status:** Accepted — implemented (`4860519`)
- **Area:** Idempotency / TTL
- **Date:** 2026-06-15
- **Decision ref:** D3 in HARDENING.md

## Context and Problem

The idempotency middleware lets a client safely retry a `POST`/`PATCH` by attaching
an `X-Idempotency-Key` header: a repeat with the same key replays the original
response instead of re-executing the side effect. The data layer for this is the
`idempotency_keys` table, keyed by a derived `dbKey`. D2 fixed the *concurrency*
of that mechanism (atomic reserve-before-execute). D3 fixes its *caching policy* —
three independent defects in **what** gets cached, **how the key is scoped**, and
**when entries die**.

1. **Caching transient failures (5xx replay).** The original middleware persisted
   whatever response the handler produced, including `5xx`. Because a cached entry
   is replayed for the full 24h TTL, a single transient failure — a DB blip, a pool
   timeout, an upstream hiccup — would get frozen and **served back verbatim for 24
   hours** to every retry carrying that key. The client's retry, the exact action
   idempotency is supposed to make safe, would deterministically re-receive the
   stale error instead of succeeding. A transient fault was being promoted into a
   sticky, day-long one.

2. **Key collision across mounted routers (`req.path`).** The dedup key was built
   from the bare `req.path`. Under Express, when a router is mounted at a prefix
   (e.g. `app.use('/api/comentarios', router)`), `req.path` is router-relative — it
   does **not** include the mount prefix, which lives in `req.baseUrl`. So
   `POST /api/proyectos/5/like` and `POST /api/comentarios/5/like` both reduce to
   `req.path === '/5/like'`. With the same user and an identical body hash, they
   produce the **same** `dbKey` and collide: the second endpoint silently replays the
   first endpoint's cached response. This is a correctness bug (wrong response) and a
   latent cross-resource information-disclosure surface.

3. **Read-only TTL — entries never expire (unbounded growth).** A TTL is only real
   if rows actually age out. The earlier design refreshed `created_at` on read, so
   any key that kept being touched kept resetting its own clock and never crossed the
   24h boundary; nothing ever swept the table either. The result was a
   monotonically-growing table — a slow resource leak that degrades the very lookups
   the feature depends on.

## Decision

Three coordinated changes, all in the caching path:

1. **Persist only `2xx` responses.** On response settle, cache the result as
   `status='completed'` **only** when the status is in `[200, 300)`. For any non-2xx
   outcome, **delete** the placeholder row so the key is immediately free to retry.
2. **Route-scoped key.** Build the route component of the key from
   `(req.baseUrl || '') + req.path` so the mount prefix is part of the identity and
   sibling routers can no longer collide.
3. **Real expiry.** Stop refreshing `created_at` on read (and on the completion
   `UPDATE`) so a key ages out at exactly TTL relative to its original reservation,
   and add an hourly `setInterval(...).unref()` sweep in `index.js` that `DELETE`s
   rows older than 24h.

## Rationale — why this path

- **Cache only success because only success is safe to replay.** Idempotency's
  contract is "the same key yields the same *successful* effect exactly once." A 5xx
  is not an effect worth memoizing — it is precisely the condition the client is
  retrying to escape. Freeing the key on failure makes a retry able to *succeed*,
  which is the entire point. Caching failure inverts the contract.

- **`baseUrl + path` is the correct identity primitive.** The semantic identity of a
  request is the fully-resolved route, not a router-relative fragment. `req.baseUrl`
  holds the mount prefix Express strips off; concatenating it reconstructs the route
  as the client sees it, which is the granularity at which idempotency must be
  scoped. (Deliberately not `req.originalUrl` — see Alternatives.)

- **TTL must be enforced by both a frozen clock and an active sweep.** Two things are
  required for a TTL to be real: (a) the timestamp must not move, so the read path no
  longer touches `created_at`; and (b) something must reclaim expired rows, so the
  hourly sweep runs the `DELETE`. The read path still *checks* expiry
  (`created_at <= NOW() - INTERVAL '24 hours' AS expired`) so a stale key is treated
  as new even between sweeps; the sweep bounds table size. `unref()` keeps the timer
  from holding the event loop open during shutdown.

## Alternatives Considered and Rejected

- **Cache everything + rely on TTL self-heal** — rejected because a 24h replay window
  is far too long for a transient 5xx to "heal" on its own. The damage (every retry
  re-receives the frozen error for a day) happens entirely *inside* the TTL, so the
  TTL never protects against it. Deleting on non-2xx heals in milliseconds, not a day.

- **`req.originalUrl` for the route component** — rejected because `originalUrl`
  includes the query string. Folding the querystring into the key over-fragments
  identity: two retries of the same logical action that differ only in an incidental
  query param (e.g. a cache-buster) would compute different keys and both execute,
  defeating idempotency. `baseUrl + path` captures the route without the querystring.

- **`pg_cron`-only expiry (no application sweep)** — rejected because this deployment
  has no `pg_cron` extension available; relying on it would mean the TTL silently
  never runs here. The in-process `setInterval` is dependency-free and works in the
  local-first target. (The known multi-instance caveat is recorded below.)

## Consequences

- **Positive:**
  - A transient `5xx` no longer poisons a key — the next retry runs cleanly because
    the placeholder was deleted on failure.
  - Sibling routers (`/api/proyectos/...` vs `/api/comentarios/...`) can no longer
    collide on identical sub-paths; the cached response always matches the route.
  - The `idempotency_keys` table is bounded: keys actually expire at 24h and the
    hourly sweep reclaims them, so lookups stay fast.

- **Trade-offs / residual risk:**
  - **Multi-instance double-sweep — resolved.** Every process runs its own
    `setInterval`, so in a horizontally-scaled deployment the `DELETE` would fire N
    times per hour. **Resolution (follow-up #1):** the sweep now runs behind a
    transaction-scoped Postgres advisory lock (`pg_try_advisory_xact_lock`) in
    `utils/idempotencyCleanup.js`. The lock is acquired inside a `WITH` CTE that
    gates the `DELETE`; only the instance that wins the lock executes the delete —
    on the others the non-blocking try returns `false`, so they skip the delete
    harmlessly. The
    xact-scoped lock auto-releases at statement end, making it pool-safe (no explicit
    `pg_advisory_unlock` required). Operators who prefer an external scheduler
    (cron, pg_cron wrapper, dedicated worker) can call
    `npm run cleanup:idempotency` (`scripts/cleanup-idempotency-keys.js`) instead;
    the in-process `setInterval` can be left running alongside it without risk of
    double-deletion (the advisory lock still guards it).
  - **Persistence is best-effort.** The completion `UPDATE` and the failure `DELETE`
    both run after the response is already flushed (`res.on('finish'|'close')`) and
    swallow their errors. A storage failure at settle time cannot corrupt the
    already-sent response, but it can leave a `processing` placeholder behind; that
    row still ages out at TTL, so it self-corrects within 24h.
  - **24h window for a genuine 2xx is fixed**, not configurable per route. Acceptable
    for the current endpoints; revisit if a route needs a different replay horizon.

## Implementation

- **Files:**
  - `middleware/idempotency.js:39` — route scope: `const route = (req.baseUrl || '') + req.path;`
  - `middleware/idempotency.js:40` — derived key: `${userId}:${req.method}:${route}:${bodyHash}`.
  - `middleware/idempotency.js:55` — expiry check on read:
    `created_at <= NOW() - ${IDEMPOTENCY_TTL} AS expired` (with
    `IDEMPOTENCY_TTL = INTERVAL '24 hours'`, `middleware/idempotency.js:18-19`).
  - `middleware/idempotency.js:108-127` — settle logic: persist only when
    `status >= 200 && status < 300` (the completion `UPDATE` at lines 115-119 does
    **not** touch `created_at`); otherwise `DELETE` the placeholder (lines 124-125).
  - `index.js:42-48` — hourly cleanup: `setInterval` running
    `DELETE FROM idempotency_keys WHERE created_at < now() - interval '24 hours'`,
    followed by `cleanupInterval.unref()`. Cleared on graceful shutdown at
    `index.js:59`.

- **Commit:** `4860519` (`feat(data): transaction-local audit GUC, atomic idempotency, pool resilience`).

- **Tests:** `__tests__/idempotency.test.js` (db mocked; a fake `res` emulates the
  `status`/`json` calls and the `finish` lifecycle event):
  - *"reserves the key, runs the handler, and persists a 2xx response"*
    (lines 76-101) — asserts a `201` is persisted as `status='completed'` with the
    captured body, and explicitly asserts the completion `UPDATE`
    **does not contain `created_at = NOW()`** (line 100), locking in real expiry.
  - *"builds the dedup key from baseUrl + path (route-scoped)"* (lines 103-112) —
    asserts the reserved key contains `/api/comentarios/5/like` and is **not** the
    bare-path key `7:POST:/5/like:` that would collide.
  - *"deletes the placeholder (does not cache) on a non-2xx response"*
    (lines 175-200) — drives a `500`, asserts a `DELETE FROM idempotency_keys` ran and
    that **no** `status='completed'` persistence happened.
  - Supporting concurrency cases (lines 115-173) confirm `409` on an in-flight
    `processing` row, replay of a cached `completed` row within TTL, and re-reservation
    of an `expired` row.

## Corrections During Review

None — landed as designed. D3's caching policy, route-scoped key, frozen `created_at`,
and hourly sweep shipped in `4860519` exactly as proposed in HARDENING.md, with the
three regression tests above passing on first landing.

> Note: the review corrections recorded in HARDENING.md ("Corrections found during
> review") belong to **D6** (`trust proxy` / `parseTrustProxy`), not to D3, and are
> documented in the D6 ADR. For cross-reference: (a) the first `parseTrustProxy` used a
> loose hex/dot/colon regex that let IP-shaped garbage through and threw at Express 5's
> *eager* `proxy-addr` compile at boot — caught by adversarial review and fixed
> pre-commit with `net.isIP()` validation that collapses any invalid token to the
> secure `false` default; and (b) a follow-up (`0f6a8b1`,
> `fix(security): reject out-of-range CIDR prefixes in parseTrustProxy`) added CIDR
> prefix range-checking (IPv4 ≤ 32, IPv6 ≤ 128) because `net.isIP()` validates only the
> address part, so `10.0.0.0/999`, IPv4 `/33`, and IPv6 `/129` still reached
> `proxy-addr` and threw `invalid range` at boot. Neither correction affects D3.
