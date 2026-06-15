// controllers/upload.controller.js
const db = require('../config/db');
const { getStorage } = require('../config/storage');
const asyncHandler = require('../utils/asyncHandler');
const { ValidationError, NotFoundError } = require('../src/errors/AppError');

const storage = getStorage();

const subirImagen = asyncHandler(async (req, res) => {
  if (!req.file) {
    throw new ValidationError('No file uploaded.');
  }

  const projectId = req.params.projectId;
  const usuarioId = req.usuario.id;

  const proyecto = await db.query(
    'SELECT id FROM proyectos WHERE id = $1 AND usuario_id = $2',
    [projectId, usuarioId]
  );
  if (proyecto.rows.length === 0) {
    throw new NotFoundError('Project not found or access denied.');
  }

  const uniqueFileName = Date.now().toString() + '.webp';
  const filePath = `proyectos/${projectId}/${uniqueFileName}`;

  const imageUrl = await storage.store(req.file.buffer, filePath);

  const texto_alt =
    req.body.texto_alt || `Project image - ${new Date().toLocaleDateString('en-US')}`;

  const dbResponse = await db.queryWithAudit(
    'INSERT INTO imagenes (url, texto_alt, proyecto_id) VALUES ($1, $2, $3) RETURNING *',
    [imageUrl, texto_alt, projectId],
    req
  );
  res.status(201).json({
    message: 'Image uploaded and registered successfully.',
    data: dbResponse.rows[0],
  });
});

module.exports = {
  subirImagen,
};
