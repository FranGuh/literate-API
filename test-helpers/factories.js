// __tests__/helpers/factories.js
// Factory functions for test data objects.
// Returns plain objects — no side effects, no DB interaction.

/**
 * Build a user object (as returned by the DB).
 */
function createTestUser(overrides = {}) {
  return {
    id: 1,
    nombre: 'Test User',
    email: 'test@example.com',
    ...overrides,
  };
}

/**
 * Build a proyecto row (as returned by the DB).
 * The controller wraps the raw row with { data, pagina, totalPaginas, totalProyectos }.
 */
function createTestProyecto(overrides = {}) {
  return {
    id: 1,
    titulo: 'Test Project',
    cuerpo: 'Test project body content.',
    estado: 'draft',
    href: 'https://example.com',
    inicio: '2024-01-01',
    final: '2024-12-31',
    usuario_id: 1,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    imagenes: [],
    tecnologias: [],
    proyecto_likes_count: 0,
    ...overrides,
  };
}

/**
 * Build a tecnologia row.
 */
function createTestTecnologia(overrides = {}) {
  return {
    id: 1,
    nombre: 'JavaScript',
    ...overrides,
  };
}

/**
 * Build a comentario row.
 */
function createTestComentario(overrides = {}) {
  return {
    id: 1,
    mensaje: 'Great project!',
    parent_id: null,
    proyecto_id: 1,
    usuario_id: 1,
    created_at: new Date().toISOString(),
    usuario: { id: 1, nombre: 'Test User' },
    likes_count: 0,
    ...overrides,
  };
}

/**
 * Build an imagen row.
 */
function createTestImagen(overrides = {}) {
  return {
    id: 1,
    url: '/uploads/proyectos/1/test.webp',
    texto_alt: 'Test image',
    proyecto_id: 1,
    ...overrides,
  };
}

module.exports = {
  createTestUser,
  createTestProyecto,
  createTestTecnologia,
  createTestComentario,
  createTestImagen,
};
