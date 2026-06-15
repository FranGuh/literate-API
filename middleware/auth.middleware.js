// middleware/auth.middleware.js
const jwt = require('jsonwebtoken');
require('dotenv').config();
const { AuthError } = require('../src/errors/AppError');

module.exports = function (req, res, next) {
  const token = req.header('Authorization');

  if (!token) {
    return next(new AuthError('Access denied. No token provided.'));
  }

  try {
    const cleanToken = token.replace('Bearer ', '');
    const decoded = jwt.verify(cleanToken, process.env.JWT_SECRET);

    req.usuario = decoded.usuario;
    next();
  } catch (err) {
    next(new AuthError('Invalid or expired token.'));
  }
};