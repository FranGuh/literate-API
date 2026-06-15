// controllers/imagenes.controller.js
const path = require('path');
const fs = require('fs');
const db = require('../config/db');
const { getStorage } = require('../config/storage');
const asyncHandler = require('../utils/asyncHandler');
const { ValidationError, NotFoundError } = require('../src/errors/AppError');

const storage = getStorage();

const actualizarImagen = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const usuarioId = req.usuario.id;
  const { texto_alt } = req.body;

  if (!texto_alt) {
    throw new ValidationError('The texto_alt field is required.');
  }

  const { rows, rowCount } = await db.queryWithAudit(
    `UPDATE imagenes i SET texto_alt = $1
     FROM proyectos p
     WHERE i.id = $2 AND i.proyecto_id = p.id AND p.usuario_id = $3
     RETURNING i.*`,
    [texto_alt, id, usuarioId],
    req
  );

  if (rowCount === 0) {
    throw new NotFoundError('Image not found or access denied.');
  }

  res.json({ message: 'Alt text updated successfully.', data: rows[0] });
});

const eliminarImagen = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const usuarioId = req.usuario.id;

  const { rows, rowCount } = await db.queryWithAudit(
    `DELETE FROM imagenes i
    USING proyectos p
    WHERE i.id = $1 AND i.proyecto_id = p.id AND p.usuario_id = $2
    RETURNING i.url`,
    [id, usuarioId],
    req
  );

  if (rowCount === 0) {
    throw new NotFoundError('Image not found or access denied.');
  }

  const imageUrl = rows[0].url;
  const uploadsIndex = imageUrl.indexOf('/uploads/');
  if (uploadsIndex !== -1) {
    const relativePath = imageUrl.substring(uploadsIndex + '/uploads/'.length);
    await storage.delete(relativePath);
  }

  res.json({ message: 'Image deleted successfully.' });
});

const servirImagen = asyncHandler(async (req, res) => {
  const { filename } = req.params;

  const safeName = path.basename(filename);
  const filePath = path.join(__dirname, '..', 'uploads', safeName);

  if (!fs.existsSync(filePath)) {
    throw new NotFoundError('File not found.');
  }

  res.sendFile(filePath);
});

module.exports = {
  actualizarImagen,
  eliminarImagen,
  servirImagen,
};
