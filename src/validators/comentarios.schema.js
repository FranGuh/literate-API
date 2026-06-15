// src/validators/comentarios.schema.js
const { z } = require('zod');

const getComentariosSchema = z.object({
  params: z.object({
    id: z.string().regex(/^\d+$/, 'Project ID must be a number'),
  }),
  query: z.object({
    page: z.string().regex(/^\d+$/).optional(),
    limit: z.string().regex(/^\d+$/).optional(),
  }),
});

const createComentarioSchema = z.object({
  body: z.object({
    proyectoId: z.number().int().positive('Project ID must be a positive integer'),
    mensaje: z.string().min(1, 'Message is required'),
    parentId: z.number().int().positive().nullable().optional(),
  }),
});

const updateComentarioSchema = z.object({
  params: z.object({
    id: z.string().regex(/^\d+$/, 'Comment ID must be a number'),
  }),
  body: z.object({
    mensaje: z.string().min(1, 'Message is required'),
  }),
});

const deleteComentarioSchema = z.object({
  params: z.object({
    id: z.string().regex(/^\d+$/, 'Comment ID must be a number'),
  }),
});

const likeComentarioSchema = z.object({
  params: z.object({
    id: z.string().regex(/^\d+$/, 'Comment ID must be a number'),
  }),
});

module.exports = {
  getComentariosSchema,
  createComentarioSchema,
  updateComentarioSchema,
  deleteComentarioSchema,
  likeComentarioSchema,
};
