// routes/auth.routes.js
const express = require('express');
const router = express.Router();
const { register, login } = require('../controllers/auth.controller');
const { registerSchema, loginSchema } = require('../src/validators/auth.schema');
const validate = require('../middleware/validate');
const idempotency = require('../middleware/idempotency');
const { loginLimiter } = require('../config/rateLimiters');

router.post('/register', idempotency, validate(registerSchema), register);

// Login is intentionally NOT idempotent: it is a session-creation action that
// must always issue a fresh token. Caching it via the idempotency middleware
// would replay a stale JWT for the whole TTL window. loginLimiter still runs
// first so account-scoped brute-force throttling happens before any DB work.
router.post('/login', loginLimiter, validate(loginSchema), login);

module.exports = router;
