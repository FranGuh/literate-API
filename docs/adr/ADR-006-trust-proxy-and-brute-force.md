# ADR-006: Default `trust proxy` to false and add a per-account login throttle

- **Status:** Accepted — implemented (`455535a`)
- **Area:** Auth / rate limiting
- **Date:** 2026-06-15
- **Decision ref:** D6 in HARDENING.md

## Context and Problem

The API ran with a blanket proxy-trust posture and had no account-scoped
brute-force defense. Two distinct defects combined into one exploitable surface.

**1. `trust proxy` enabled lets a direct client forge its own `req.ip`.**
When Express is told to trust a proxy, it stops using the real TCP peer address
and instead derives `req.ip` from the client-supplied `X-Forwarded-For` (XFF)
header. The rate limiters in this app are IP-keyed (`config/rateLimiters.js`),
so the *key* an attacker is bucketed under becomes attacker-controlled. A direct
client (no proxy in front) can send a fresh `X-Forwarded-For: <random-ip>` on
every request, land in a brand-new bucket each time, and never hit the limit.

The audit proved this empirically: **20/20 requests bypassed** the auth limiter
by rotating XFF. This is recorded in HARDENING.md (D6, "proven: 20/20 requests
bypassed") and in the module header at `utils/parseTrustProxy.js:6-12`. The
mechanism matters because the limiter *looks* like it works in tests (it counts
correctly), but its security property — "an attacker cannot get more than N
attempts" — is fully defeated the moment `trust proxy` is on without a real,
constrained proxy in front of the app.

**2. The login endpoint had no per-account defense.**
The only throttle on `/api/auth` was the broad `authLimiter` (IP-keyed, 15 req /
15 min over the whole auth surface). HARDENING.md (D6) records "Login has no
account-scoped defense today." An attacker with even a handful of source IPs
could grind a *single* target account's password far past what any per-account
budget would allow, because nothing keyed on the email being attacked. Password
grinding against one account is the exact threat a login throttle exists to stop,
and it was unaddressed.

## Decision

Two coordinated changes, landed together in `455535a`:

1. **Trust no proxy by default.** Drive Express's setting from a parser:
   `app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY))`
   (`app.js:23`). With `TRUST_PROXY` unset, empty, or invalid, the parser returns
   `false` — the secure default — so `req.ip` is the real TCP peer and XFF is
   ignored. An operator opts in *explicitly* by naming a hop count (`1`) or the
   exact upstream proxy IPs/subnets/presets (e.g. `loopback, 10.0.0.0/8`).

2. **Add a dedicated per-account login limiter.** `loginLimiter`
   (`config/rateLimiters.js:54-66`) is keyed on
   `(normalized email + IPv6-safe ip)` (`loginKeyGenerator`,
   `config/rateLimiters.js:41-52`), with `max: 5` per 15-minute window,
   `skipSuccessfulRequests: true`, and a generic message. It is applied to
   `POST /api/auth/login` only, before idempotency and validation
   (`routes/auth.routes.js:14`). A wrong-credentials response stays generic
   (`Invalid credentials.`) so the throttle does not become an account-enumeration
   oracle.

## Rationale — why this path

**Fail-safe default over fail-open default.** The cost of wrongly trusting a
proxy is a silent, total bypass of IP rate limiting; the cost of wrongly *not*
trusting one is merely that `req.ip` reflects the proxy instead of the end client
(limiter still works, just coarser). Given that asymmetry, the default must be
"trust nothing" and trust must be an explicit, narrow opt-in. This is why the
parser collapses every ambiguous input to `false` rather than guessing.

**`net.isIP` is the correct validation primitive, not a regex.** The parsed value
is handed to Express, which compiles it through `proxy-addr` *eagerly at
`app.set()` time* (Express 5 behavior). `proxy-addr` throws synchronously on an
invalid trust value, so any garbage that survives parsing crashes the process at
boot instead of failing safe. A character-class regex ("hex, dots, colons") can
only check *shape*, not validity — `abc`, `deadbeef`, `1.5`, `a/8` all pass a
shape check but are not addresses. `net.isIP` answers the real question ("is this
a valid IPv4/IPv6 address?") and returns the family (4 or 6), which we also use
for CIDR range-checking. See `utils/parseTrustProxy.js:32-49`.

**Per-account keying is what actually stops password grinding.** Keying the login
limiter on `email + ip` (not IP alone) means an attacker hammering one account is
bucketed under that account and locked out at 5 failures, regardless of how the
broad IP limiter behaves. `skipSuccessfulRequests: true` is the "reset on success"
property: a legitimate user's correct logins never erode their own budget, so the
defense targets attackers without locking out real users. The IP half of the key
goes through `ipKeyGenerator` (`config/rateLimiters.js:42`) because
`express-rate-limit` v7+ requires it — raw `req.ip` skips IPv6 normalization, so a
`/128` host would read as distinct from its `/64` and an IPv6 client could rotate
keys trivially; the library now throws to stop exactly that mistake.

**Ordering matters:** `loginLimiter` runs *before* idempotency and validation
(`routes/auth.routes.js:14`) so a throttled attacker is rejected before any DB
work (idempotency reservation, user lookup) happens.

## Alternatives Considered and Rejected

- **`validate: { trustProxy: true }` (express-rate-limit's own trust check)** —
  rejected because in express-rate-limit v8 this validation only *warns*; it
  swallows the warning and never enforces, so it provides no actual protection
  against the XFF-spoofing bypass.
- **Hardcoding `trust proxy 1`** — rejected because it bakes a deployment
  assumption ("exactly one proxy, always") into the code. It is wrong in local
  dev (no proxy → trusts a hop that does not exist) and wrong behind two proxies,
  and it removes the operator's ability to declare the real topology safely.
- **Fixing only `trust proxy` (leaving login undefended)** — rejected because the
  two defects are complementary. Securing `req.ip` restores the *broad* IP limiter
  but still leaves single-account password grinding (from a few IPs) unaddressed.
  Both had to land together.
- **A shape-only regex for IP validation** — rejected because it cannot
  distinguish a valid address from IP-shaped garbage, and the garbage reaches
  `proxy-addr`'s eager compile and crashes the app at boot (see Corrections).

## Consequences

- **Positive:**
  - IP-keyed rate limiting is now sound by default: a direct client can no longer
    forge `req.ip` via XFF, so the broad auth limiter's budget is enforceable.
  - Single-account password grinding is bounded to 5 failed attempts per
    15-minute window per `(email, ip)`, with no collateral lockout of legitimate
    users (successes are skipped).
  - Misconfiguration is fail-safe: a typo in `TRUST_PROXY` degrades to "trust
    nothing," never to "trust everything" and never to a boot crash.
  - The login response stays generic, so the throttle is not an enumeration
    oracle.

- **Trade-offs / residual risk:**
  - When the app *is* genuinely behind a proxy, the operator MUST set
    `TRUST_PROXY` correctly (hop count or upstream IPs). Forget it, and every
    request's `req.ip` becomes the proxy's IP — so IP-keyed limiting collapses all
    clients into one bucket (over-blocking), the opposite failure but still a
    failure. This is a documented operational requirement, not a silent default.
  - The login limiter uses an in-process `MemoryStore`
    (`config/rateLimiters.js:19-20`), so counts are per-instance and reset on
    restart. For this local-first single-instance deployment that is acceptable; a
    multi-instance deployment would need a shared store (e.g. Redis) as a
    follow-up.
  - Because the IP is part of the login key, an attacker with many source IPs can
    still get 5 attempts *per IP* against one account. The per-account ceiling is
    relative to the attacker's IP diversity; defeating large botnets would require
    an additional pure-email lockout layer.

## Implementation

- **Files:**
  - `utils/parseTrustProxy.js:32-49` — `isIpToken`: `net.isIP` validation plus
    per-family CIDR prefix range-check.
  - `utils/parseTrustProxy.js:62-90` — `parseTrustProxy`: bool / hop-count / list
    parsing, with every ambiguous input collapsing to `false`.
  - `app.js:23` — `app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY))`.
  - `config/rateLimiters.js:41-52` — `loginKeyGenerator` (email + IPv6-safe ip).
  - `config/rateLimiters.js:54-66` — `loginLimiter` (max 5, skipSuccessfulRequests).
  - `routes/auth.routes.js:14` — `loginLimiter` mounted on `POST /login`, before
    idempotency and validation.
- **Commit:** `455535a` (CIDR range-check follow-up: `0f6a8b1`).
- **Tests:**
  - `__tests__/parseTrustProxy.test.js` (18 cases) asserts: `true`/`false`/
    hop-count/list parsing; named-preset normalization to lowercase; IPv6 and CIDR
    acceptance at family boundaries (`/0`, `/32`, `/128`); rejection of
    out-of-range prefixes (`/999`, `/33`, `/129`) to `false`; secure-default
    `false` for unset/null/empty/non-string/garbage; rejection of IP-shaped
    garbage (`abc`, `1.5`, `1e3`, `a/8`, `deadbeef`, `ff`, `cafe`); and a
    belt-and-suspenders test (`__tests__/parseTrustProxy.test.js:136-163`) that
    feeds every parsed result through `proxyaddr.compile` and asserts it never
    throws — the direct regression guard against the boot crash.
  - `__tests__/loginLimiter.test.js` (DB mocked) asserts: 429 after 5 failed
    attempts for the same `email+ip`; per-account isolation (account B is not
    blocked by account A's burned budget on the same IP); and that 10 *successful*
    logins are never throttled (`skipSuccessfulRequests` reset-on-success).

## Corrections During Review

Two corrections were applied; both stem from the same root cause — Express 5
compiles the `trust proxy` value through `proxy-addr` **eagerly at `app.set()`
time**, and `proxy-addr` throws synchronously on a bad value, so any flaw that
lets an invalid token survive parsing crashes the app at boot instead of failing
safe.

1. **Loose regex let IP-shaped garbage through and crashed boot — caught by
   adversarial review, fixed pre-commit.**
   The first `parseTrustProxy` validated list tokens with a loose hex/dot/colon
   regex. Inputs that are merely IP-*shaped* — `abc`, `deadbeef`, `1.5`, `a/8`,
   an uppercase preset like `LOOPBACK` — passed the shape check and produced a
   non-empty list. That list was handed to `proxy-addr`, whose eager compile threw
   synchronously (e.g. `invalid IP address: abc`), crashing the API at startup
   rather than falling back to the secure `false` default. The fix replaces the
   regex with real `net.isIP()` validation (`utils/parseTrustProxy.js:35`), so any
   token that is not a valid address (or a known preset) collapses the whole list
   to `false`. This is correct because `net.isIP` answers the actual question
   `proxy-addr` cares about — validity, not shape — making the parser's output
   guaranteed-compilable. The regression guard is
   `__tests__/parseTrustProxy.test.js:136-163`, which compiles every parsed result
   through `proxy-addr` and asserts no throw.

2. **Out-of-range CIDR prefix still crashed boot — follow-up fix (`0f6a8b1`).**
   `net.isIP` validates only the *address* part of a token, ignoring any `/prefix`
   suffix. So `10.0.0.0/999`, IPv4 `/33`, and IPv6 `/129` passed the new
   validation (their address parts are valid) but still reached `proxy-addr`,
   which threw `invalid range` at boot. The fix range-checks the prefix per family
   inside `isIpToken` (`utils/parseTrustProxy.js:43-46`): the suffix must be 1-3
   digits AND `<= 32` for IPv4 or `<= 128` for IPv6 — using the family value
   `net.isIP` already returned. An out-of-range prefix now rejects the token,
   collapsing the list to the secure `false` default. This is correct because it
   closes the exact gap `net.isIP` leaves (the prefix), restoring the invariant
   that anything `parseTrustProxy` returns is safe for `proxy-addr` to compile.
   Covered by `__tests__/parseTrustProxy.test.js:76-85` (out-of-range rejections)
   and `:69-74` (in-range boundary acceptance).
