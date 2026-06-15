// src/validators/auth.schema.js
const { z } = require('zod');

const registerSchema = z.object({
  body: z.object({
    nombre: z.string().min(1, 'Name is required').max(200),
    email: z.string().email('Valid email is required').max(320),
    password: z
      .string()
      .min(6, 'Password must be at least 6 characters')
      .max(200),
  }),
});

const loginSchema = z.object({
  body: z.object({
    email: z.string().email('Valid email is required').max(320),
    password: z.string().min(1, 'Password is required').max(200),
  }),
});

module.exports = { registerSchema, loginSchema };
