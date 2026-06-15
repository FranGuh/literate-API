// src/validators/proyectos.schema.js
const { z } = require('zod');

const createProyectoSchema = z.object({
  body: z.object({
    titulo: z.string().min(1, 'Title is required'),
    cuerpo: z.string().min(1, 'Body is required'),
  }),
});

const updateProyectoSchema = z.object({
  params: z.object({
    id: z.string().regex(/^\d+$/, 'ID must be a number'),
  }),
  body: z.object({
    titulo: z.string().optional(),
    cuerpo: z.string().optional(),
    estado: z.boolean().optional(),
    href: z.string().optional(),
    inicio: z.string().optional(),
    final: z.string().optional(),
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
    tecnologiaIds: z.array(z.number().int().positive()).min(1, 'At least one technology ID is required'),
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
    page: z.string().regex(/^\d+$/).optional(),
    limit: z.string().regex(/^\d+$/).optional(),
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
