const db = require('../config/db');
const asyncHandler = require('../utils/asyncHandler');
const { ValidationError, NotFoundError } = require('../src/errors/AppError');

const OBTENER_COMENTARIOS_QUERY = `
    WITH 
        comentarios_base AS (
            SELECT 
                pc.id,
                pc.mensaje,
                pc.parent_id,
                pc.created_at,
                json_build_object(
                    'id', u.id,
                    'nombre', u.nombre
                ) AS usuario
            FROM 
                proyectos_comentarios pc
            LEFT JOIN 
                usuarios u ON u.id = pc.usuario_id
            WHERE 
                pc.proyecto_id = $1
        ),
        
        likes_count AS (
            SELECT 
                comentario_id,
                count(*) AS total_likes
            FROM 
                comentario_likes
            GROUP BY 
                comentario_id
        )
    SELECT 
        cb.*,
        COALESCE(lc.total_likes, 0)::int AS likes_count
    FROM 
        comentarios_base cb
    LEFT JOIN 
        likes_count lc ON lc.comentario_id = cb.id
    ORDER BY 
        cb.created_at ASC
`;

const obtenerComentariosPorProyecto = asyncHandler(async (req, res) => {
  const { id } = req.params;

  // Pagination is coerced + bounded by validate(getComentariosSchema); read the
  // validated copy (Express 5 req.query is getter-only, so it lives on a mirror).
  const { page, limit } = req.validatedQuery;
  const offset = (page - 1) * limit;

  const paginatedQuery = OBTENER_COMENTARIOS_QUERY + ` LIMIT $2 OFFSET $3`;

  const { rows } = await db.query(paginatedQuery, [id, limit, offset]);

  const totalResult = await db.query(
    'SELECT COUNT(*) FROM proyectos_comentarios WHERE proyecto_id = $1',
    [id]
  );
  const totalComentarios = parseInt(totalResult.rows[0].count, 10);
  const totalPaginas = Math.ceil(totalComentarios / limit);

  res.json({
    data: rows,
    pagina: page,
    totalPaginas: totalPaginas,
    totalComentarios: totalComentarios,
  });
});

const crearComentario = asyncHandler(async (req, res) => {
  const { proyectoId, mensaje, parentId = null } = req.body;
  const usuarioId = req.usuario.id;

  if (!proyectoId || !mensaje) {
    throw new ValidationError('Project ID and message are required.');
  }

  const { rows } = await db.queryWithAudit(
    'INSERT INTO proyectos_comentarios (proyecto_id, usuario_id, mensaje, parent_id) VALUES ($1, $2, $3, $4) RETURNING *',
    [proyectoId, usuarioId, mensaje, parentId],
    req
  );

  res.status(201).json({ message: 'Comment created successfully.', data: rows[0] });
});

const actualizarComentario = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { mensaje } = req.body;
  const usuarioId = req.usuario.id;

  if (!mensaje) {
    throw new ValidationError('Message is required.');
  }

  const { rows, rowCount } = await db.queryWithAudit(
    'UPDATE proyectos_comentarios SET mensaje = $1 WHERE id = $2 AND usuario_id = $3 RETURNING *',
    [mensaje, id, usuarioId],
    req
  );

  if (rowCount === 0) {
    throw new NotFoundError('Comment not found or access denied.');
  }

  res.json({ message: 'Comment updated successfully.', data: rows[0] });
});

const eliminarComentario = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const usuarioId = req.usuario.id;

  const { rowCount } = await db.queryWithAudit(
    'DELETE FROM proyectos_comentarios WHERE id = $1 AND usuario_id = $2',
    [id, usuarioId],
    req
  );

  if (rowCount === 0) {
    throw new NotFoundError('Comment not found or access denied.');
  }

  res.json({ message: 'Comment deleted successfully.' });
});

const toggleLikeAComentario = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const usuarioId = req.usuario.id;

  const { rowCount } = await db.queryWithAudit(
    'DELETE FROM comentario_likes WHERE comentario_id = $1 AND usuario_id = $2',
    [id, usuarioId],
    req
  );

  if (rowCount > 0) {
    return res.status(200).json({ message: 'Like removed from comment.' });
  }

  await db.queryWithAudit(
    `INSERT INTO comentario_likes (comentario_id, usuario_id) 
     VALUES ($1, $2)
     ON CONFLICT (comentario_id, usuario_id) DO NOTHING`,
    [id, usuarioId],
    req
  );

  res.status(201).json({ message: 'Like added to comment.' });
});

module.exports = {
  obtenerComentariosPorProyecto,
  crearComentario,
  actualizarComentario,
  eliminarComentario,
  toggleLikeAComentario,
};
