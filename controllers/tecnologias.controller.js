const db = require('../config/db');
const asyncHandler = require('../utils/asyncHandler');
const { ValidationError, NotFoundError, ConflictError } = require('../src/errors/AppError');

let cache = {
  tecnologias: null,
  timestamp: null,
};

const OBTENER_TECNOLOGIAS_QUERY = 'SELECT * FROM tecnologias ORDER BY id DESC';

const obtenerTecnologias = asyncHandler(async (req, res) => {
  if (cache.tecnologias) {
    return res.json(cache.tecnologias);
  }

  const { rows } = await db.query(OBTENER_TECNOLOGIAS_QUERY);

  cache.tecnologias = rows;

  res.json(rows);
});

const crearTecnologia = asyncHandler(async (req, res) => {
  const { nombre } = req.body;

  if (!nombre) {
    throw new ValidationError('The name field is required.');
  }

  const { rows } = await db.queryWithAudit(
    'INSERT INTO tecnologias (nombre) VALUES ($1) RETURNING *',
    [nombre],
    req
  );

  cache.tecnologias = null;

  res.status(201).json({ message: 'Technology created successfully.', data: rows[0] });
});

const actualizarTecnologia = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { nombre } = req.body;

  if (!nombre) {
    throw new ValidationError('The name field is required.');
  }

  const { rows, rowCount } = await db.queryWithAudit(
    'UPDATE tecnologias SET nombre = $1 WHERE id = $2 RETURNING *',
    [nombre, id],
    req
  );

  if (rowCount === 0) {
    throw new NotFoundError('Technology not found.');
  }

  cache.tecnologias = null;

  res.json({ message: 'Technology updated successfully.', data: rows[0] });
});

const eliminarTecnologia = asyncHandler(async (req, res) => {
  const { id } = req.params;

  const { rowCount } = await db.queryWithAudit(
    'DELETE FROM tecnologias WHERE id = $1',
    [id],
    req
  );

  if (rowCount === 0) {
    throw new NotFoundError('Technology not found.');
  }

  cache.tecnologias = null;

  res.json({ message: 'Technology deleted successfully.' });
});

module.exports = {
  obtenerTecnologias,
  crearTecnologia,
  actualizarTecnologia,
  eliminarTecnologia,
};
