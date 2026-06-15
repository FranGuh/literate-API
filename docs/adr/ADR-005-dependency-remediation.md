# ADR-005: Dependency remediation via in-range `npm audit fix`

- **Status:** Accepted — implemented (`6278928`)
- **Area:** Supply chain / dependencies
- **Date:** 2026-06-15
- **Decision ref:** D5 in HARDENING.md

## Context and Problem

The adversarial 7-dimension audit flagged the supply-chain dimension: `npm audit`
reported **5 production advisories** against transitive and direct dependencies
that ship in the runtime tree. These are not dev-only noise — they are reachable
from the request path of a live Express 5 API:

- **`qs`** — prototype-pollution / resource-exhaustion class bugs in query-string
  parsing. `qs` sits under `body-parser`/Express and parses attacker-controlled
  query strings on every request, so a vulnerable parser is directly exposed.
- **`path-to-regexp`** — ReDoS in route-pattern compilation. Express 5 compiles
  routes through this library; a pathological pattern or input can pin a CPU.
- **`multer`** — advisories in the multipart upload parser. This project accepts
  file uploads (`upload.test.js` exercises that surface), so the parser runs on
  untrusted multipart bodies.
- **`jws`** — JSON Web Signature primitives pulled in under `jsonwebtoken`. This
  is the crypto path that verifies auth tokens; a flaw here weakens auth.
- **`body-parser`** — request-body parsing for every JSON/urlencoded request.

The concrete defect is simply this: the installed `package-lock.json` pinned
versions **below** the patched releases, even though every fix was available
**inside the existing caret (`^`) ranges** already declared in `package.json`.
In other words, the advisories were exploitable not because we had pinned to a
breaking major, but because the lockfile had drifted behind available patches.
A dry-run of `npm audit fix` (no `--force`) confirmed all 5 production advisories
resolve within range, with **no major version bump and no breaking change**.

Why it mattered: these libraries all sit on the hot path of an internet-facing
API (query parsing, routing, uploads, token verification, body parsing). Leaving
them unpatched is a standing, externally-reachable risk, and "it's only a
transitive dependency" is not mitigation — the vulnerable code still executes.

## Decision

Run **plain `npm audit fix` (no `--force`)**. The dry-run proved it patches all
5 production advisories (`qs`, `path-to-regexp`, `multer`, `jws`, `body-parser`)
within the existing caret ranges. **Keep Express 5** — no major upgrade. Then:

- Add a CI audit gate: `npm audit --omit=dev --audit-level=high`
  (`package.json:15`, script `audit:ci`).
- Add an `engines` floor (`package.json:5-8`: `node >= 20`, `npm >= 10`).
- Raise the relevant dependency floors in `package.json` so the patched versions
  are documented as the minimum, not just resolved by luck in the lockfile
  (e.g. `multer` `^2.0.2` → `^2.1.1` at `package.json:30`).

## Rationale — why this path

This is the **lowest-risk remediation that fully closes the findings**. The
correct primitive for "patched versions exist inside my declared ranges" is
exactly `npm audit fix` without `--force`: it advances the lockfile to the
highest in-range patched version and rewrites the resolved/integrity hashes,
which is precisely what landed (e.g. `body-parser` `2.2.0` → `2.3.0`,
`path-to-regexp` `8.3.0` → `8.4.2`, `jws` `3.2.2` → `3.2.3`, `multer` `2.1.1`).

Because nothing crossed a major boundary, there is **no behavioral migration to
absorb** and the test suite — which mocks the database and HTTP edges — is
unaffected by the bump. We get the security win with effectively zero blast
radius.

The CI gate (`npm audit --omit=dev --audit-level=high`) makes this durable: it
converts a one-time cleanup into a **standing invariant**. `--omit=dev` scopes
the gate to the production tree (dev-tool advisories must not fail prod
deploys), and `--audit-level=high` sets the failure threshold so the build
breaks only on genuinely serious findings, not low-severity churn. The `engines`
floor pins the runtime contract so the patched tree is only ever installed on a
supported Node/npm.

## Alternatives Considered and Rejected

- **Express 5 bump + `overrides`** — rejected because it is **unnecessary and a
  maintenance liability**. The patches were all in-range, so forcing transitive
  resolutions via `overrides` would pin versions by hand that we'd then have to
  babysit forever (every future patch fights the override). Solving an in-range
  problem with an out-of-band override mechanism is the wrong tool.
- **`npm audit fix --force`** — rejected because `--force` is allowed to install
  **breaking major upgrades**, and here it would have **broken the dev toolchain
  to "fix" dev-only advisories** — i.e. it would touch packages outside the 5
  production findings and drag in majors we never validated. The cost (a broken
  toolchain / unvalidated majors) vastly exceeds the benefit for advisories that
  aren't even in the production tree.
- **One-by-one manual upgrades** — rejected as needless toil. When the resolver
  can correctly compute the in-range patched set in a single deterministic
  operation, hand-bumping each package is slower, more error-prone, and produces
  the same lockfile.

## Consequences

- **Positive:**
  - All 5 production advisories closed; `npm audit --omit=dev --audit-level=high`
    now reports **0 vulnerabilities** (verified post-implementation).
  - No major upgrade, no `overrides` to maintain, no behavioral migration.
  - The CI gate (`audit:ci`) makes "production tree is clean of high+ advisories"
    a build-breaking invariant going forward, not a memory.
  - `engines` documents and enforces the supported runtime floor.
- **Trade-offs / residual risk:**
  - `--audit-level=high` deliberately **does not fail the build on `moderate`/
    `low`** findings. That is the right default for signal-to-noise, but it means
    moderate advisories can accumulate silently; they need a periodic manual
    `npm audit` review.
  - `audit:ci` depends on the npm advisory feed; it is reactive (catches what's
    *known* at build time) and an audit can fail transiently if the registry is
    unreachable. It is a gate, not a guarantee of zero unknown vulns.
  - In-range patching means a future advisory whose fix is **only** in a new
    major will not be auto-resolved by `npm audit fix`; that case will require a
    deliberate upgrade decision (and likely its own ADR).

## Implementation

- **Files:**
  - `package.json:5-8` — `engines` floor (`node >= 20.0.0`, `npm >= 10.0.0`).
  - `package.json:15` — `audit:ci` script: `npm audit --omit=dev --audit-level=high`.
  - `package.json:30` — `multer` floor raised `^2.0.2` → `^2.1.1`.
  - `package-lock.json` — patched resolutions + integrity hashes:
    `body-parser` `2.2.0` → `2.3.0`, `path-to-regexp` `8.3.0` → `8.4.2`,
    `jws` `3.2.2` → `3.2.3`, `qs` bumped via `body-parser` (`^6.14.0` → `^6.15.2`),
    `multer` resolved at `2.1.1`.
  - `jest.config.js:4` — `setupFilesAfterSetup` → `setupFiles` (paired D7 fix that
    rode in this same commit; it had been silently disabling `.env.test`).
  - `jest.config.js:12` — added `config/**/*.js` to coverage collection.
- **Commit:** `6278928`
- **Tests:** D5 has **no dedicated unit test** — by design. A dependency-remediation
  decision is verified by the toolchain, not by an assertion: the regression test
  *is* the CI gate `npm audit --omit=dev --audit-level=high` (`package.json:15`),
  which exits non-zero on any high+ production advisory and currently reports
  `found 0 vulnerabilities`. The same commit also fixed the Jest bootstrap (D7);
  with `setupFiles` correctly loading `jest.setup.js`/`.env.test`, the full suite
  runs green (75/75 at the time of this commit; **156 tests / 13 suites** green at
  the current branch tip after later decisions landed). That green suite is the
  proof that the in-range bump introduced no behavioral regression.

## Corrections During Review

None — landed as designed. The in-range `npm audit fix` dry-run accurately
predicted the result (all 5 production advisories resolved, Express 5 retained),
and the post-implementation `npm audit --omit=dev` confirmed 0 vulnerabilities.

(Note: the two adversarial-review corrections recorded in HARDENING.md —
the `parseTrustProxy` boot crash from a loose regex, fixed with `net.isIP()`
validation, and the follow-up CIDR prefix range-check in commit `0f6a8b1` —
belong to **D6** (trust proxy), not to this decision. They are documented in
ADR-006.)
