const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth.middleware');
const validate = require('../middleware/validate');
const idempotency = require('../middleware/idempotency');
const {
  getProyectosSchema,
  getProyectoSchema,
  createProyectoSchema,
  updateProyectoSchema,
  addTechSchema,
  associateTechsSchema,
  removeTechSchema,
  likeProyectoSchema,
  deleteProyectoSchema,
} = require('../src/validators/proyectos.schema');

const {
  obtenerProyectos,
  obtenerProyecto,
  crearProyecto,
  agregarTecnologiaAProyecto,
  asociarTecnologiasAProyecto,
  eliminarProyecto,
  eliminarTecnologiaDeProyecto,
  actualizarProyecto,
  toggleLikeAProyecto,
} = require('../controllers/proyectos.controller');

// --- RUTAS PÚBLICAS (GET) ---
router.get('/', validate(getProyectosSchema), obtenerProyectos);
router.get('/:id', validate(getProyectoSchema), obtenerProyecto);

// --- RUTAS PROTEGIDAS (POST, PATCH, DELETE) ---
router.post('/', authMiddleware, idempotency, validate(createProyectoSchema), crearProyecto);
router.patch('/:id', authMiddleware, idempotency, validate(updateProyectoSchema), actualizarProyecto);
router.delete('/:id', authMiddleware, validate(deleteProyectoSchema), eliminarProyecto);

// --- RUTAS DE LIKES (PROTEGIDAS) ---
router.post('/:proyectoId/like', authMiddleware, idempotency, validate(likeProyectoSchema), toggleLikeAProyecto);

// --- RUTAS DE TECNOLOGÍAS (PROTEGIDAS) ---
router.post('/:proyectoId/tecnologia', authMiddleware, idempotency, validate(addTechSchema), agregarTecnologiaAProyecto);
router.post('/:proyectoId/tecnologias', authMiddleware, idempotency, validate(associateTechsSchema), asociarTecnologiasAProyecto);
router.delete('/:proyectoId/tecnologias/:tecnologiaId', authMiddleware, validate(removeTechSchema), eliminarTecnologiaDeProyecto);

module.exports = router;
