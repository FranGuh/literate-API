// routes/auth.routes.js
const express = require('express');
const router = express.Router();
const { register, login } = require('../controllers/auth.controller');
const { registerSchema, loginSchema } = require('../src/validators/auth.schema');
const validate = require('../middleware/validate');
const idempotency = require('../middleware/idempotency');

router.post('/register', idempotency, validate(registerSchema), register);

router.post('/login', idempotency, validate(loginSchema), login);

module.exports = router;
