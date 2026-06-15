// src/validators/proyectos.schema.js
const { z } = require('zod');

// Shared bounds. Coerced pagination so controllers read numbers from
// req.validatedQuery; bounded to stop unbounded LIMIT/OFFSET (DoS) and to keep
// strings from exhausting memory or triggering 500s.
const pageSchema = z.coerce.number().int().min(1).max(100000).default(1);
const limitSchema = z.coerce.number().int().min(1).max(100).default(10);

const TITLE_MAX = 200;
const BODY_MAX = 10000;
const URL_MAX = 2048;
const DATE_MAX = 64;

const createProyectoSchema = z.object({
  body: z.object({
    titulo: z.string().min(1, 'Title is required').max(TITLE_MAX),
    cuerpo: z.string().min(1, 'Body is required').max(BODY_MAX),
  }),
});

const updateProyectoSchema = z.object({
  params: z.object({
    id: z.string().regex(/^\d+$/, 'ID must be a number'),
  }),
  body: z.object({
    titulo: z.string().min(1).max(TITLE_MAX).optional(),
    cuerpo: z.string().min(1).max(BODY_MAX).optional(),
    estado: z.boolean().optional(),
    href: z.string().max(URL_MAX).url('href must be a valid URL').optional(),
    inicio: z.string().max(DATE_MAX).optional(),
    final: z.string().max(DATE_MAX).optional(),
  }),
});

const addTechSchema = z.object({
  params: z.object({
    proyectoId: z.string().regex(/^\d+$/, 'Project ID must be a number'),
  }),
  body: z.object({
    tecnologiaId: z.number().int().positive('Technology ID must be a positive integer'),
  }),
});

const associateTechsSchema = z.object({
  params: z.object({
    proyectoId: z.string().regex(/^\d+$/, 'Project ID must be a number'),
  }),
  body: z.object({
    tecnologiaIds: z
      .array(z.number().int().positive())
      .min(1, 'At least one technology ID is required')
      .max(100, 'Too many technology IDs'),
  }),
});

const removeTechSchema = z.object({
  params: z.object({
    proyectoId: z.string().regex(/^\d+$/, 'Project ID must be a number'),
    tecnologiaId: z.string().regex(/^\d+$/, 'Technology ID must be a number'),
  }),
});

const likeProyectoSchema = z.object({
  params: z.object({
    proyectoId: z.string().regex(/^\d+$/, 'Project ID must be a number'),
  }),
});

const getProyectosSchema = z.object({
  query: z.object({
    page: pageSchema,
    limit: limitSchema,
  }),
});

const getProyectoSchema = z.object({
  params: z.object({
    id: z.string().regex(/^\d+$/, 'ID must be a number'),
  }),
});

const deleteProyectoSchema = z.object({
  params: z.object({
    id: z.string().regex(/^\d+$/, 'ID must be a number'),
  }),
});

module.exports = {
  createProyectoSchema,
  updateProyectoSchema,
  addTechSchema,
  associateTechsSchema,
  removeTechSchema,
  likeProyectoSchema,
  getProyectosSchema,
  getProyectoSchema,
  deleteProyectoSchema,
};
