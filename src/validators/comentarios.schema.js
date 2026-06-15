// src/validators/comentarios.schema.js
const { z } = require('zod');

// Bounded, coerced pagination (controllers read req.validatedQuery numbers).
const pageSchema = z.coerce.number().int().min(1).max(100000).default(1);
const limitSchema = z.coerce.number().int().min(1).max(100).default(15);

const MESSAGE_MAX = 10000;

const getComentariosSchema = z.object({
  params: z.object({
    id: z.string().regex(/^\d+$/, 'Project ID must be a number'),
  }),
  query: z.object({
    page: pageSchema,
    limit: limitSchema,
  }),
});

const createComentarioSchema = z.object({
  body: z.object({
    proyectoId: z.number().int().positive('Project ID must be a positive integer'),
    mensaje: z.string().min(1, 'Message is required').max(MESSAGE_MAX),
    parentId: z.number().int().positive().nullable().optional(),
  }),
});

const updateComentarioSchema = z.object({
  params: z.object({
    id: z.string().regex(/^\d+$/, 'Comment ID must be a number'),
  }),
  body: z.object({
    mensaje: z.string().min(1, 'Message is required').max(MESSAGE_MAX),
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
