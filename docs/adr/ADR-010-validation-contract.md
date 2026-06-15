# ADR-010: Enforce the validation contract and bound the input/DoS surface

- **Status:** Accepted — implemented (`43c59a8`)
- **Area:** Input validation / DoS surface
- **Date:** 2026-06-15
- **Decision ref:** D10 in HARDENING.md

## Context and Problem

The API had a Zod validation layer that looked correct but was inert. The
`validate()` middleware parsed the request, then **threw the parsed result
away**:

```js
// BEFORE — the parsed value was computed and discarded
const validate = (schema) => (req, res, next) => {
  schema.parse({ body: req.body, params: req.params, query: req.query });
  next(); // <-- downstream handlers still read the RAW req.body / req.query
};
```

`schema.parse()` is the only place where Zod's coercion, defaults, and
unknown-key stripping actually happen — but those transformations live on the
**return value**, not on the input object. Because the return value was never
assigned back, every one of those guarantees was a silent no-op:

- `z.coerce.number()` on `?page` / `?limit` never coerced — controllers still
  got the raw string and `parseInt()`-ed it themselves.
- `.max()` bounds parsed fine but, since the parsed object was discarded, an
  oversized string was validated and then **the original unbounded string was
  used anyway** on any path that didn't re-validate.
- `.default()` values never reached the handler.

This is the worst failure mode in security code: a control that *appears* to be
enforced but isn't. It gives false confidence while leaving the surface open.

Concretely, three DoS / robustness holes followed from it:

1. **Unbounded pagination.** `GET /api/proyectos?limit=99999` (and worse) flowed
   straight into `LIMIT $n OFFSET $m`. Controllers built the page size from
   `parseInt(req.query.limit) || 10` with no ceiling
   (`controllers/proyectos.controller.js`, pre-`43c59a8`), so a single request
   could ask Postgres for an arbitrarily large result set.
2. **Unbounded request bodies.** `app.use(express.json())` had **no `limit`**, so
   body-parser buffered the entire payload into memory before any handler ran —
   an attacker could push large JSON bodies to exhaust heap.
3. **Unbounded / mistyped strings.** Several schemas had no `.max()` length cap;
   the upload `fileFilter` rejected bad files by calling
   `cb(new Error("..."))` — a *raw* `Error`, which the centralized handler does
   not recognize, so a disallowed mimetype surfaced as an unhandled **500**
   instead of a client **400**.

A second, subtler defect was structural to Express 5: `req.query` and
`req.params` are **getter-only** there. The "obvious" fix — `req.query =
parsed.query` — throws at runtime, so the assign-back had to be designed around
that constraint rather than mirroring the Express 4 pattern.

## Decision

Make validation actually take effect, and bound the input surface:

1. **Assign parsed output back.** `validate()` writes `req.body = parsed.body`
   (still writable in Express 5) and exposes the coerced query/params on
   **writable mirror properties** `req.validatedQuery` / `req.validatedParams`,
   because `req.query` / `req.params` are getter-only. Each assignment is guarded
   by a `!== undefined` check so a schema that omits a section cannot wipe the
   corresponding request field.
2. **Bound every schema.** Pagination is coerced and bounded
   (`page >= 1`, `limit <= 100` with sane defaults); all free-text fields get
   `.max()` length caps and format validation across the six validators.
3. **Read the validated copy in controllers.** The list controllers consume
   `req.validatedQuery` instead of re-parsing `req.query`, so the bounds are the
   single source of truth.
4. **Cap the JSON body** at `express.json({ limit: '64kb' })`.
5. **Map size/upload failures to the right status:** body-parser
   `entity.too.large` → **413**; the upload `fileFilter` raises a typed
   `ValidationError` (→ **400**); oversized uploads raise `MulterError`
   `LIMIT_FILE_SIZE` (→ **413**, mapping already present from the earlier D10
   multer slice).

## Rationale — why this path

- **Parse, then assign back, is the canonical Zod contract.** Coercion, defaults,
  and key-stripping only exist on `schema.parse()`'s return value. Any design
  that doesn't propagate that value forward is, by construction, not validating —
  it is only *checking*. Assigning back makes the sanitized object the one the
  rest of the request lifecycle sees.
- **Writable mirrors respect Express 5's contract instead of fighting it.**
  `req.validatedQuery` / `req.validatedParams` sidestep the getter-only
  restriction without monkey-patching the prototype or wrapping the request. The
  cost is a naming convention controllers must follow; that's enforced by reading
  the mirror in the controllers and by the regression tests.
- **The `!== undefined` guard prevents a self-inflicted data-loss bug.** Schemas
  legitimately declare only a subset of sections — `getComentariosSchema` has
  `params` + `query` but no `body`. A naive `req.body = parsed.body` would set
  `req.body` to `undefined` for those routes. Guarding each assignment keeps the
  middleware composable with partial schemas.
- **Bounds belong in the schema, but the controller must read the bounded copy.**
  Putting `.max()` in the schema is necessary but not sufficient — it only
  protects the surface if the handler consumes the parsed result. Wiring the
  controllers to `req.validatedQuery` closes the loop so the ceiling is real, not
  decorative.
- **The body cap stops the attack before allocation.** `express.json({ limit })`
  makes body-parser reject oversized payloads *during* stream consumption and
  raise `entity.too.large` — memory is never fully allocated, which is exactly
  where a body-size DoS must be stopped.

## Alternatives Considered and Rejected

- **`req.query = parsed.query` (mirror the Express 4 pattern)** — rejected because
  `req.query` is a getter with no setter in Express 5; the assignment throws a
  `TypeError` at runtime. The writable-mirror approach
  (`req.validatedQuery`) is the only assign-back that survives Express 5.
- **Schema `.max()` bounds alone, without the controller reading the validated
  copy** — rejected as insufficient. Without assign-back wired into the
  controllers, the bound is enforced at parse time but the *unbounded* raw value
  is still what the handler uses on any path that re-reads `req.query`. Defense
  must be end-to-end: bound in the schema **and** consume the bounded copy.
- **Tighten only the multer mimetype regex** — rejected as solving the wrong
  problem. The real upload boundary is a sharp re-encode plus a
  server-generated filename; tightening the client-supplied regex is cosmetic and
  doesn't address body/pagination DoS at all. The decision instead fixes the
  *error typing* (raw `Error` → typed `ValidationError` → clean 400) and the size
  mapping (→ 413), which are the parts that were actually leaking 500s.

## Consequences

- **Positive:**
  - Validation is now real: coercion, defaults, and key-stripping reach the
    handlers. The layer enforces what it claims to enforce.
  - Pagination, body size, and string length are bounded — the three concrete
    DoS vectors are closed.
  - Size/format failures return semantically correct status codes
    (400 vs 413) instead of leaking an unhandled 500 with body-parser internals.
  - The `!== undefined` guard makes `validate()` safe to use with partial schemas
    across every route.
- **Trade-offs / residual risk:**
  - Controllers must read `req.validatedQuery` / `req.validatedParams`, not
    `req.query` / `req.params`. This is a convention a future contributor can
    forget; it is currently protected only by code review and the integration
    tests, not by a type system. A lint rule or a typed request wrapper would
    harden it further (follow-up).
  - The `64kb` JSON limit and per-field `.max()` values are policy numbers chosen
    for this app's payloads; new endpoints with larger legitimate bodies will
    need an explicit per-route limit.
  - Bounds are defense-in-depth, not a substitute for downstream guards
    (e.g. the DB-level constraints and the re-encode on upload remain the
    authoritative limits for their respective concerns).

## Implementation

- **Files:**
  - `middleware/validate.js:30-40` — guarded assign-back: `req.body = parsed.body`
    plus the `req.validatedQuery` / `req.validatedParams` mirrors, each behind a
    `!== undefined` check.
  - `app.js:54` — `app.use(express.json({ limit: '64kb' }));`
  - `middleware/errorHandler.js:87-89` — `entity.too.large` → 413. (The
    `MulterError` → 413/400 mapping at `middleware/errorHandler.js:77-82`
    predates this commit, from the earlier D10 multer slice.)
  - `config/upload.js:13-24` — `fileFilter` now raises a typed `ValidationError`
    (→ 400) instead of a raw `Error` (→ 500).
  - `src/validators/proyectos.schema.js:7-8,17-18` — coerced/bounded
    `pageSchema` / `limitSchema` and `.max()` caps on `titulo` / `cuerpo`.
  - `src/validators/comentarios.schema.js:5-6,23` — same bounded pagination and
    `mensaje` length cap.
  - `controllers/proyectos.controller.js` and
    `controllers/comentarios.controller.js` — list handlers now destructure
    `{ page, limit }` from `req.validatedQuery` instead of `parseInt(req.query…)`.
  - Additional `.max()` / format limits applied across
    `src/validators/auth.schema.js`, `imagenes.schema.js`, `tecnologias.schema.js`.
- **Commit:** `43c59a8` — *feat(validation): enforce parsed output, bound
  schemas, cap request body*.
- **Tests:** `__tests__/validate.test.js` (14 cases, two layers):
  - **Unit (middleware contract):** coerced body is assigned onto `req.body`;
    coerced query is exposed on `req.validatedQuery` while `req.query` stays the
    same object reference (proving Express 5's getter is never mutated);
    `req.validatedParams` is populated; `req.body` is **not** wiped when the
    schema omits a body section; invalid input forwards a `ZodError` to `next()`.
  - **Integration (real routes, DB mocked):** an oversized `titulo`
    (10,001 chars) → 400 and never reaches the DB; `?limit=99999` → 400 and never
    queries; `?page=0` → 400; `?page=2&limit=5` proves the controller read the
    coerced numbers (`db.query` called with `[5, 5]` = limit 5, offset 5); omitted
    pagination applies defaults; a >64kb JSON body → 413; a disallowed mimetype →
    400; an oversized file (>10MB) → 413.

  Full suite at commit time: 154/154 green (156/13 on the current branch tip).

## Corrections During Review

None — landed as designed. The validation-contract slice was implemented and
verified in a single commit with its paired regression suite.

> Note for the reader: the two-stage adversarial correction the audit is most
> often associated with belongs to **D6** (`trust proxy`), not D10, and is
> recorded in HARDENING.md and ADR-006:
> (a) the first `parseTrustProxy` used a loose hex/dot/colon regex that let
> IP-shaped garbage (e.g. `abc`, `deadbeef`, the uppercase preset `LOOPBACK`)
> through; because Express 5 compiles the `trust proxy` value via `proxy-addr`
> **eagerly** at `app.set()` time, that produced a non-empty list which threw
> synchronously and crashed the API at boot instead of failing safe — caught by
> adversarial review and fixed pre-commit by switching to `net.isIP()` validation
> that collapses any invalid token to the secure `false` default; and
> (b) a follow-up fix (commit `0f6a8b1`) added CIDR prefix range-checking
> (IPv4 `<= 32`, IPv6 `<= 128`) because `net.isIP()` validates only the address
> part, so tokens like `10.0.0.0/999`, IPv4 `/33`, and IPv6 `/129` still reached
> `proxy-addr` and threw `invalid range` at boot. D10 itself required no such
> correction.
