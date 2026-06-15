// controllers/auth.controller.js
const db = require('../config/db');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const asyncHandler = require('../utils/asyncHandler');
const { ValidationError, AuthError } = require('../src/errors/AppError');

const getCookieDomain = () => {
  return process.env.NODE_ENV === 'production' ? '.plynte.com' : undefined;
};

const register = asyncHandler(async (req, res) => {
  const { nombre, email, password } = req.body;
  if (!nombre || !email || !password) {
    throw new ValidationError('Please include nombre, email, and password.');
  }

  const salt = await bcrypt.genSalt(10);
  const contraseña_hash = await bcrypt.hash(password, salt);

  const { rows } = await db.query(
    'INSERT INTO usuarios (nombre, email, contraseña_hash) VALUES ($1,$2,$3) RETURNING id, nombre, email',
    [nombre, email, contraseña_hash]
  );

  if (rows.length === 0) {
    throw new Error('Failed to register user.');
  }

  const nuevoUsuario = rows[0];
  const payload = { usuario: { id: nuevoUsuario.id } };

  const token = await new Promise((resolve, reject) => {
    jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '24h' }, (err, signed) => {
      if (err) return reject(err);
      resolve(signed);
    });
  });

  const userResponse = {
    id: nuevoUsuario.id,
    nombre: nuevoUsuario.nombre,
    email: nuevoUsuario.email,
  };

  res.status(201).json({
    msg: 'Usuario registrado y logueado',
    token,
    user: userResponse,
  });
});

const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    throw new ValidationError('Email and password are required.');
  }

  const { rows } = await db.query(
    'SELECT id, nombre, email, contraseña_hash FROM usuarios WHERE email = $1',
    [email]
  );

  if (rows.length === 0) {
    throw new AuthError('Invalid credentials.');
  }

  const usuarioEncontrado = rows[0];
  const isMatch = await bcrypt.compare(password, usuarioEncontrado.contraseña_hash);

  if (!isMatch) {
    throw new AuthError('Invalid credentials.');
  }

  const userResponse = {
    id: usuarioEncontrado.id,
    nombre: usuarioEncontrado.nombre,
    email: usuarioEncontrado.email,
  };

  const payload = { usuario: { id: usuarioEncontrado.id } };

  const token = await new Promise((resolve, reject) => {
    jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '24h' }, (err, signed) => {
      if (err) return reject(err);
      resolve(signed);
    });
  });

  res.status(200).json({ token, user: userResponse });
});

const logout = (req, res) => {
  res.status(200).json({ msg: 'Logout processed on backend.' });
};

module.exports = { register, login, logout };
