// routes/upload.routes.js
const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth.middleware');
const upload = require('../config/upload');
const { subirImagen } = require('../controllers/upload.controller');
const idempotency = require('../middleware/idempotency');
const validate = require('../middleware/validate');
const { uploadImageSchema } = require('../src/validators/upload.schema');

router.post(
  '/image/:projectId',
  authMiddleware,
  idempotency,
  validate(uploadImageSchema),
  upload.single('image'),
  subirImagen
);

module.exports = router;
