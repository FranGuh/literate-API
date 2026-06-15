const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth.middleware');
const validate = require('../middleware/validate');
const idempotency = require('../middleware/idempotency');
const {
  getComentariosSchema,
  createComentarioSchema,
  updateComentarioSchema,
  deleteComentarioSchema,
  likeComentarioSchema,
} = require('../src/validators/comentarios.schema');
const {
  obtenerComentariosPorProyecto,
  crearComentario,
  actualizarComentario,
  eliminarComentario,
  toggleLikeAComentario,
} = require('../controllers/comentarios.controller');

// --- RUTAS PÚBLICAS ---
router.get('/proyecto/:id', validate(getComentariosSchema), obtenerComentariosPorProyecto);

// --- RUTAS PROTEGIDAS ---
router.post('/', authMiddleware, idempotency, validate(createComentarioSchema), crearComentario);
router.patch('/:id', authMiddleware, idempotency, validate(updateComentarioSchema), actualizarComentario);
router.delete('/:id', authMiddleware, validate(deleteComentarioSchema), eliminarComentario);
router.post('/:id/like', authMiddleware, idempotency, validate(likeComentarioSchema), toggleLikeAComentario);

module.exports = router;
