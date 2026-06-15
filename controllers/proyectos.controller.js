const db = require('../config/db');
const format = require('pg-format');
const asyncHandler = require('../utils/asyncHandler');
const {
  ValidationError,
  NotFoundError,
  ConflictError,
} = require('../src/errors/AppError');

// =============================================================================
// CONSULTAS SQL REFACTORIZADAS
// =============================================================================

const OBTENER_PROYECTOS_QUERY = `
    SELECT 
        p.*,
        COALESCE(
            (SELECT json_agg(img)
             FROM (
                 SELECT i.id, i.url, i.texto_alt
                 FROM imagenes i
                 WHERE i.proyecto_id = p.id
                 ORDER BY i.id
             ) img
            ), '[]'::json
        ) AS imagenes,
        
        COALESCE(
            (SELECT json_agg(t.nombre)
             FROM proyectos_tecnologias pt
             JOIN tecnologias t ON t.id = pt.tecnologia_id
             WHERE pt.proyecto_id = p.id
            ), '[]'::json
        ) AS tecnologias,
        
        COALESCE(
            (SELECT count(*)
             FROM proyecto_likes pl
             WHERE pl.proyecto_id = p.id
            ), 0
        )::int AS proyecto_likes_count
        
    FROM 
        proyectos p
    ORDER BY 
        p.id DESC
`;

const OBTENER_PROYECTO_POR_ID_QUERY = `
    SELECT 
        p.*,
        COALESCE(
            (SELECT json_agg(img)
             FROM (
                 SELECT i.id, i.url, i.texto_alt
                 FROM imagenes i
                 WHERE i.proyecto_id = p.id
                 ORDER BY i.id
             ) img
            ), '[]'::json
        ) AS imagenes,
        
        COALESCE(
            (SELECT json_agg(t.nombre)
             FROM proyectos_tecnologias pt
             JOIN tecnologias t ON t.id = pt.tecnologia_id
             WHERE pt.proyecto_id = p.id
            ), '[]'::json
        ) AS tecnologias,
        
        COALESCE(
            (SELECT count(*)
             FROM proyecto_likes pl
             WHERE pl.proyecto_id = p.id
            ), 0
        )::int AS proyecto_likes_count
        
    FROM 
        proyectos p
    WHERE 
        p.id = $1;
`;

// =============================================================================
// FUNCIONES DEL CONTROLADOR REFACTORIZADAS
// =============================================================================

const obtenerProyectos = asyncHandler(async (req, res) => {
  // Pagination is coerced + bounded by validate(getProyectosSchema); read the
  // validated copy (Express 5 req.query is getter-only, so it lives on a mirror).
  const { page, limit } = req.validatedQuery;
  const offset = (page - 1) * limit;

  const paginatedQuery = OBTENER_PROYECTOS_QUERY + ` LIMIT $1 OFFSET $2`;

  const { rows } = await db.query(paginatedQuery, [limit, offset]);

  const totalResult = await db.query('SELECT COUNT(*) FROM proyectos');
  const totalProyectos = parseInt(totalResult.rows[0].count, 10);
  const totalPaginas = Math.ceil(totalProyectos / limit);

  res.json({
    data: rows,
    pagina: page,
    totalPaginas: totalPaginas,
    totalProyectos: totalProyectos,
  });
});

const obtenerProyecto = asyncHandler(async (req, res) => {
  const { id } = req.params;

  const { rows, rowCount } = await db.query(OBTENER_PROYECTO_POR_ID_QUERY, [id]);

  if (rowCount === 0) {
    throw new NotFoundError('Project not found.');
  }

  res.json(rows[0]);
});

const crearProyecto = asyncHandler(async (req, res) => {
  const { titulo, cuerpo } = req.body;

  const { rows } = await db.queryWithAudit(
    "INSERT INTO proyectos (titulo, cuerpo, usuario_id) VALUES ($1, $2, current_setting('audit.user_id')::bigint) RETURNING *",
    [titulo, cuerpo],
    req
  );

  res.status(201).json({ message: 'Project created successfully.', data: rows[0] });
});

const agregarTecnologiaAProyecto = asyncHandler(async (req, res) => {
  const { proyectoId } = req.params;
  const { tecnologiaId } = req.body;
  const usuarioId = req.usuario.id;

  const proyecto = await db.query(
    'SELECT id FROM proyectos WHERE id = $1 AND usuario_id = $2',
    [proyectoId, usuarioId]
  );
  if (proyecto.rows.length === 0) {
    throw new NotFoundError('Project not found or access denied.');
  }

  const tecnologia = await db.query('SELECT id FROM tecnologias WHERE id = $1', [tecnologiaId]);
  if (tecnologia.rows.length === 0) {
    throw new NotFoundError('Technology not found.');
  }

  await db.queryWithAudit(
    'INSERT INTO proyectos_tecnologias (proyecto_id, tecnologia_id) VALUES ($1, $2) RETURNING *',
    [proyectoId, tecnologiaId],
    req
  );

  res.status(201).json({ message: 'Technology associated with project successfully.' });
});

const asociarTecnologiasAProyecto = asyncHandler(async (req, res) => {
  const client = await db.getClient();

  try {
    const { proyectoId } = req.params;
    const { tecnologiaIds } = req.body;
    const usuarioId = req.usuario.id;

    if (!Array.isArray(tecnologiaIds) || tecnologiaIds.length === 0) {
      throw new ValidationError('An array of technology IDs is required.');
    }

    await client.query('BEGIN');

    const proyecto = await client.query(
      'SELECT id FROM proyectos WHERE id = $1 AND usuario_id = $2',
      [proyectoId, usuarioId]
    );
    if (proyecto.rows.length === 0) {
      await client.query('ROLLBACK');
      throw new NotFoundError('Project not found or access denied.');
    }

    const userId = req.usuario ? req.usuario.id : null;
    const ipAddress = req.ip;
    // is_local=true → transaction-local GUCs, auto-discarded at COMMIT/ROLLBACK.
    await client.query("SELECT set_config('audit.user_id', $1, true)", [userId]);
    await client.query("SELECT set_config('audit.ip_address', $1, true)", [ipAddress]);

    const tecnologiasExistentes = await client.query(
      'SELECT id from tecnologias WHERE id = ANY($1::bigint[])',
      [tecnologiaIds]
    );

    if (tecnologiasExistentes.rows.length !== tecnologiaIds.length) {
      await client.query('ROLLBACK');
      throw new NotFoundError('One or more technologies were not found.');
    }

    const values = tecnologiaIds.map((tid) => [proyectoId, tid]);
    const sql = format(
      'INSERT INTO proyectos_tecnologias (proyecto_id, tecnologia_id) VALUES %L RETURNING *',
      values
    );
    const { rows } = await client.query(sql);

    await client.query('COMMIT');

    res.status(201).json({ message: 'Technologies associated successfully.', data: rows });
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
});

const eliminarProyecto = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const usuarioId = req.usuario.id;

  const { rows, rowCount } = await db.queryWithAudit(
    'DELETE FROM proyectos WHERE id = $1 and usuario_id = $2 RETURNING *',
    [id, usuarioId],
    req
  );

  if (rowCount === 0) {
    throw new NotFoundError('Project not found or access denied.');
  }

  res.json({ message: 'Project deleted successfully.', data: rows[0] });
});

const eliminarTecnologiaDeProyecto = asyncHandler(async (req, res) => {
  const { proyectoId, tecnologiaId } = req.params;
  const usuarioId = req.usuario.id;

  const { rowCount } = await db.queryWithAudit(
    `DELETE FROM proyectos_tecnologias pt
     WHERE pt.proyecto_id = $1 AND pt.tecnologia_id = $2
     AND EXISTS (SELECT 1 FROM proyectos p WHERE p.id = pt.proyecto_id AND p.usuario_id = $3)`,
    [proyectoId, tecnologiaId, usuarioId],
    req
  );

  if (rowCount === 0) {
    throw new NotFoundError('Association not found or access denied.');
  }

  res.json({ message: 'Technology disassociated from project successfully.' });
});

const actualizarProyecto = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const usuarioId = req.usuario.id;
  const { titulo, cuerpo, estado, href, inicio, final } = req.body;

  const camposAActualizar = [];
  const valores = [];
  let contadorParametros = 1;

  if (titulo !== undefined) {
    camposAActualizar.push(`titulo = $${contadorParametros++}`);
    valores.push(titulo);
  }
  if (cuerpo !== undefined) {
    camposAActualizar.push(`cuerpo = $${contadorParametros++}`);
    valores.push(cuerpo);
  }
  if (estado !== undefined) {
    camposAActualizar.push(`estado = $${contadorParametros++}`);
    valores.push(estado);
  }
  if (href !== undefined) {
    camposAActualizar.push(`href = $${contadorParametros++}`);
    valores.push(href);
  }
  if (inicio !== undefined) {
    camposAActualizar.push(`inicio = $${contadorParametros++}`);
    valores.push(inicio);
  }
  if (final !== undefined) {
    camposAActualizar.push(`final = $${contadorParametros++}`);
    valores.push(final);
  }

  if (camposAActualizar.length === 0) {
    throw new ValidationError('No fields provided for update.');
  }

  const consultaSQL = `
    UPDATE proyectos
    SET ${camposAActualizar.join(', ')}
    WHERE id = $${contadorParametros} AND usuario_id = $${contadorParametros + 1}
    RETURNING *
  `;

  const parametrosFinales = [...valores, id, usuarioId];

  const { rows, rowCount } = await db.queryWithAudit(consultaSQL, parametrosFinales, req);

  if (rowCount === 0) {
    throw new NotFoundError('Project not found or access denied.');
  }

  res.json({ message: 'Project updated successfully.', data: rows[0] });
});

// =============================================================================
// FUNCIONES PARA LIKES DE PROYECTOS
// =============================================================================

const toggleLikeAProyecto = asyncHandler(async (req, res) => {
  const { proyectoId } = req.params;
  const usuarioId = req.usuario.id;

  const { rowCount } = await db.queryWithAudit(
    'DELETE FROM proyecto_likes WHERE proyecto_id = $1 AND usuario_id = $2',
    [proyectoId, usuarioId],
    req
  );

  if (rowCount > 0) {
    return res.status(200).json({ message: 'Like removed from project.' });
  }

  await db.queryWithAudit(
    `INSERT INTO proyecto_likes (proyecto_id, usuario_id) 
     VALUES ($1, $2)
     ON CONFLICT (proyecto_id, usuario_id) DO NOTHING`,
    [proyectoId, usuarioId],
    req
  );

  res.status(201).json({ message: 'Like added to project.' });
});

module.exports = {
  obtenerProyectos,
  crearProyecto,
  agregarTecnologiaAProyecto,
  asociarTecnologiasAProyecto,
  eliminarProyecto,
  eliminarTecnologiaDeProyecto,
  actualizarProyecto,
  obtenerProyecto,
  toggleLikeAProyecto,
};
