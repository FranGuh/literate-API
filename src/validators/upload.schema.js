// src/validators/upload.schema.js
const { z } = require('zod');

const uploadImageSchema = z.object({
  params: z.object({
    projectId: z.string().regex(/^\d+$/, 'Project ID must be a number'),
  }),
});

module.exports = { uploadImageSchema };
