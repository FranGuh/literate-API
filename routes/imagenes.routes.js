// routes/imagenes.routes.js
const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth.middleware');
const validate = require('../middleware/validate');
const idempotency = require('../middleware/idempotency');
const {
  updateImagenSchema,
  deleteImagenSchema,
  getImagenSchema,
} = require('../src/validators/imagenes.schema');
const {
  actualizarImagen,
  eliminarImagen,
  servirImagen,
} = require('../controllers/imagenes.controller');

// Serve image file (public, no auth)
router.get('/:filename', validate(getImagenSchema), servirImagen);

// Protected routes
router.patch('/:id', authMiddleware, idempotency, validate(updateImagenSchema), actualizarImagen);
router.delete('/:id', authMiddleware, validate(deleteImagenSchema), eliminarImagen);

module.exports = router;
