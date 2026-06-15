// app.js
const express = require('express');
const path = require('path');
require('dotenv').config({ quiet: true });
const cors = require('cors');
const helmet = require('helmet');
const parseTrustProxy = require('./utils/parseTrustProxy');
const { authLimiter } = require('./config/rateLimiters');

const authRoutes = require('./routes/auth.routes');
const proyectosRoutes = require('./routes/proyectos.routes');
const uploadRoutes = require('./routes/upload.routes');
const tecnologiasRoutes = require('./routes/tecnologias.routes');
const imagenesRoutes = require('./routes/imagenes.routes');
const comentariosRoutes = require('./routes/comentarios.routes');
const errorHandler = require('./middleware/errorHandler');

const app = express();
// Default to NOT trusting any proxy. A blanket `trust proxy: true` lets a
// direct client spoof X-Forwarded-For to rotate req.ip and bypass IP-keyed
// rate limiters. Operators opt in explicitly via TRUST_PROXY (hop count or
// the exact upstream proxy IPs/subnets). See utils/parseTrustProxy.js.
app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY));
const port = process.env.PORT || 4000;

// --- Security: Helmet (applied before all routes) ---
app.use(helmet());

// --- Request Logging: pino-http with correlation IDs (after helmet, before everything else) ---
app.use(require('./middleware/requestLogger'));

// --- CORS: origins from env var (comma-separated) ---
const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map((o) => o.trim())
  : ['http://localhost:3000'];

const corsOptions = {
  origin: function (origin, callback) {
    if (!origin || allowedOrigins.indexOf(origin) !== -1) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true,
  optionsSuccessStatus: 200,
};

app.use(cors(corsOptions));

// Cap JSON body size: a huge payload would otherwise be buffered into memory
// before any handler runs (DoS vector). An oversized body makes body-parser
// raise an `entity.too.large` error, which errorHandler maps to 413.
app.use(express.json({ limit: '64kb' }));

app.use(express.static(path.join(__dirname, 'public')));

// --- Rate Limiting: broad auth-surface throttle (15 req / 15 min) ---
// The per-account login brute-force limiter is applied inside auth.routes.js.
app.use('/api/auth', authLimiter);

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'api-docs.html'));
});

// --- Routes ---
app.use('/api/auth', authRoutes);
app.use('/api/proyectos', proyectosRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/tecnologias', tecnologiasRoutes);
app.use('/api/imagenes', imagenesRoutes);
app.use('/api/comentarios', comentariosRoutes);

// --- Centralized Error Handler (MUST be last) ---
app.use(errorHandler);

module.exports = app;
