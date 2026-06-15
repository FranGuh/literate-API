// src/validators/imagenes.schema.js
const { z } = require('zod');

const updateImagenSchema = z.object({
  params: z.object({
    id: z.string().regex(/^\d+$/, 'Image ID must be a number'),
  }),
  body: z.object({
    texto_alt: z.string().min(1, 'Alt text is required'),
  }),
});

const deleteImagenSchema = z.object({
  params: z.object({
    id: z.string().regex(/^\d+$/, 'Image ID must be a number'),
  }),
});

const getImagenSchema = z.object({
  params: z.object({
    filename: z.string().min(1, 'Filename is required'),
  }),
});

module.exports = {
  updateImagenSchema,
  deleteImagenSchema,
  getImagenSchema,
};
