// src/validators/tecnologias.schema.js
const { z } = require('zod');

const createTecnologiaSchema = z.object({
  body: z.object({
    nombre: z.string().min(1, 'Name is required').max(200),
  }),
});

const updateTecnologiaSchema = z.object({
  params: z.object({
    id: z.string().regex(/^\d+$/, 'Technology ID must be a number'),
  }),
  body: z.object({
    nombre: z.string().min(1, 'Name is required').max(200),
  }),
});

const deleteTecnologiaSchema = z.object({
  params: z.object({
    id: z.string().regex(/^\d+$/, 'Technology ID must be a number'),
  }),
});

module.exports = {
  createTecnologiaSchema,
  updateTecnologiaSchema,
  deleteTecnologiaSchema,
};
