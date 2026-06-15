// config/rateLimiters.js
//
// Centralized rate limiters for the API.
//
// - authLimiter:  broad IP-keyed throttle for the whole /api/auth surface.
// - loginLimiter: a DEDICATED, account-scoped brute-force defense applied to
//                 POST /api/auth/login ONLY. It is keyed on (normalized email +
//                 client ip) so an attacker cannot grind a single account's
//                 password, and it skips successful requests so a legitimate
//                 user's correct login never erodes their own budget.

const rateLimit = require('express-rate-limit');
const { ipKeyGenerator, MemoryStore } = rateLimit;

const WINDOW_MS = 15 * 60 * 1000; // 15 minutes

// Explicit stores so tests can deterministically clear accumulated counts
// between cases (see resetLimiters below).
const authStore = new MemoryStore();
const loginStore = new MemoryStore();

// --- Broad auth-surface limiter (unchanged behavior) -----------------------
const authLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  store: authStore,
  message: { error: 'Too many requests. Please try again later.' },
});

// --- Per-account login brute-force limiter ---------------------------------
//
// keyGenerator: combine the normalized email with the (IPv6-safe) client IP.
//
// express-rate-limit v7+ REQUIRES that the IP portion of any custom key go
// through the exported `ipKeyGenerator` helper. Using raw `req.ip` skips IPv6
// normalization (a /128 host would be treated as distinct from its /64),
// letting an IPv6 client trivially rotate keys — and the library now throws a
// validation error to stop exactly that mistake.
const loginKeyGenerator = (req) => {
  const ipKey = ipKeyGenerator(req.ip);
  const rawEmail = req.body && req.body.email;

  if (typeof rawEmail !== 'string' || rawEmail.trim() === '') {
    // No email on the request body -> fall back to IP-only keying.
    return ipKey;
  }

  const email = rawEmail.trim().toLowerCase();
  return `${email}|${ipKey}`;
};

const loginLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: 5,
  standardHeaders: true,
  legacyHeaders: false,
  store: loginStore,
  // A successful login MUST NOT consume the budget — this is the "reset on
  // success" behavior so a valid user is never locked out by their own
  // successful sign-ins, while failed attempts still accumulate.
  skipSuccessfulRequests: true,
  keyGenerator: loginKeyGenerator,
  message: { error: 'Too many login attempts. Please try again later.' },
});

// Test-only convenience: clear all accumulated counts so suites that exercise
// the limiters stay isolated from one another. No-op in normal operation.
const resetLimiters = async () => {
  if (typeof authStore.resetAll === 'function') await authStore.resetAll();
  if (typeof loginStore.resetAll === 'function') await loginStore.resetAll();
};

module.exports = {
  authLimiter,
  loginLimiter,
  loginKeyGenerator,
  resetLimiters,
  WINDOW_MS,
};
