const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const cookieParser = require('cookie-parser');

const env = require('./config/env');
const apiRoutes = require('./routes');
const { apiLimiter } = require('./middlewares/rateLimit.middleware');
const { verifyCsrf } = require('./middlewares/csrf.middleware');
const { sanitizeRequest, noCacheApi, verifySameOrigin } = require('./middlewares/security.middleware');
const { notFoundHandler, errorHandler } = require('./middlewares/error.middleware');

const app = express();

// Hide Express fingerprint
app.disable('x-powered-by');

// Trust proxy when deployed behind Nginx on VPS
app.set('trust proxy', 1);

// Security Headers
const cspDirectives = {
  defaultSrc: ["'self'"],
  scriptSrc: ["'self'", 'https://cdn.jsdelivr.net', 'https://unpkg.com'],
  styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
  fontSrc: ["'self'", 'https://fonts.gstatic.com'],
  imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
  connectSrc: ["'self'"],
  objectSrc: ["'none'"],
  frameAncestors: ["'none'"],
  baseUri: ["'self'"],
  formAction: ["'self'"],
};
if (env.auth.cookieSecure) {
  cspDirectives.upgradeInsecureRequests = [];
}

app.use(
  helmet({
    frameguard: { action: 'deny' },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    hsts: env.nodeEnv === 'production' ? { maxAge: 31536000, includeSubDomains: true } : false,
    contentSecurityPolicy: {
      useDefaults: false,
      directives: cspDirectives,
    },
  })
);

app.use(
  cors({
    origin: env.appUrl,
    credentials: true,
  })
);

app.use(express.json({ limit: '6mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// Serve static Frontend (Member Portal) & Backoffice (Admin/Staff)
app.use(express.static(path.resolve(__dirname, '../public')));

// API Rate limiting, Origin check, Payload Sanitizer, No-Cache & CSRF verification
app.use('/api', noCacheApi, apiLimiter, verifySameOrigin, sanitizeRequest, verifyCsrf, apiRoutes);

// 404 & Centralized Error Handler
app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
