// routes/auth.routes.js
const express = require('express');
const router = express.Router();
const { register, login } = require('../controllers/auth.controller');
const { registerSchema, loginSchema } = require('../src/validators/auth.schema');
const validate = require('../middleware/validate');
const idempotency = require('../middleware/idempotency');
const { loginLimiter } = require('../config/rateLimiters');

router.post('/register', idempotency, validate(registerSchema), register);

// loginLimiter runs first so account-scoped brute-force throttling happens
// before any DB work (idempotency reservation / user lookup).
router.post('/login', loginLimiter, idempotency, validate(loginSchema), login);

module.exports = router;
