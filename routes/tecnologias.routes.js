const express = require('express');
const router = express.Router();
const authMiddleware = require('../middleware/auth.middleware');
const validate = require('../middleware/validate');
const idempotency = require('../middleware/idempotency');
const {
  createTecnologiaSchema,
  updateTecnologiaSchema,
  deleteTecnologiaSchema,
} = require('../src/validators/tecnologias.schema');

const {
  obtenerTecnologias,
  crearTecnologia,
  actualizarTecnologia,
  eliminarTecnologia,
} = require('../controllers/tecnologias.controller');

router.get('/', obtenerTecnologias);

router.post('/', authMiddleware, idempotency, validate(createTecnologiaSchema), crearTecnologia);

router.patch('/:id', authMiddleware, idempotency, validate(updateTecnologiaSchema), actualizarTecnologia);

router.delete('/:id', authMiddleware, validate(deleteTecnologiaSchema), eliminarTecnologia);

module.exports = router;
