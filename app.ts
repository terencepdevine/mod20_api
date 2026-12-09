const sanitizeHtml = require('sanitize-html');
const express = require('express');

import path from 'path';
import { Request, Response, NextFunction } from 'express';

const cors = require('cors');
const morgan = require('morgan');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const hpp = require('hpp');
const mongoSanitize = require('express-mongo-sanitize');

const AppError = require('./utils/appError');
const globalErrorHandler = require('./controllers/errorController');

const systemRouter = require('./routes/systemRoutes');
const abilityRouter = require('./routes/abilityRoutes');
const skillRouter = require('./routes/skillRoutes');
const userRouter = require('./routes/userRoutes');
const imageRouter = require('./routes/imageRoutes');
const pdfRouter = require('./routes/pdfRoutes');

const app = express();

// Set security HTTP headers
app.use(helmet());

// CORS configuration - allow credentials from frontend.
// CORS_ORIGIN is a comma-separated list of allowed origins.
const corsOrigins = (process.env.CORS_ORIGIN || 'http://localhost:5173')
  .split(',')
  .map(origin => origin.trim())
  .filter(Boolean);

app.use(cors({
  origin: corsOrigins,
  credentials: true
}));

// Limit brute-force attempts against authentication endpoints.
// Only failed requests count, so normal logins are never throttled.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  skipSuccessfulRequests: true,
  message: 'Too many failed attempts from this IP, please try again in 15 minutes.'
});
app.use(
  [
    '/api/v1/users/login',
    '/api/v1/users/signup',
    '/api/v1/users/forgotPassword',
    '/api/v1/users/resetPassword'
  ],
  authLimiter
);

// Development logging
if (process.env.NODE_ENV === 'development') {
  app.use(morgan('dev'));
}

// Body parser, reading data from body into req.body
app.use(express.json({ limit: '10mb' }));

// Uploads are written to paths relative to the working directory
// (e.g. 'public/img/media'), so serve them from the same place. Using
// __dirname would point at dist/ when running the compiled build.
const publicDir = path.resolve('public');
app.use('/public', express.static(publicDir));

// Data sanitization against NoSQL query injection
app.use(mongoSanitize());

// Prevent HTTP parameter pollution (duplicate query string keys)
app.use(hpp());

// Data sanitization whitelist
app.use((req: Request, res: Response, next: NextFunction) => {
  const sanitizeOptions = {
    allowedTags: [
      'h1',
      'h2',
      'h3',
      'h4',
      'h5',
      'h6',
      'p',
      'b',
      'i',
      'strong',
      'em',
      'blockquote',
      'ul',
      'ol',
      'li',
      'a'
    ],
    allowedAttributes: {
      'a': ['href', 'target', 'rel']
    }
  };

  // Handle nested introduction object (new structure)
  if (req.body.introduction && typeof req.body.introduction === 'object') {
    if (req.body.introduction.introduction) {
      req.body.introduction.introduction = sanitizeHtml(req.body.introduction.introduction, sanitizeOptions);
    }
  }
  // Handle flat introduction string (legacy - can be removed eventually)
  else if (req.body.introduction && typeof req.body.introduction === 'string') {
    req.body.introduction = sanitizeHtml(req.body.introduction, sanitizeOptions);
  }

  if (req.body.description) {
    req.body.description = sanitizeHtml(req.body.description, sanitizeOptions);
  }

  next();
});

// Serving static files
app.use(express.static(publicDir));

// Routes
app.use('/api/v1/systems', systemRouter);
app.use('/api/v1/abilities', abilityRouter);
app.use('/api/v1/skills', skillRouter);
app.use('/api/v1/users', userRouter);
app.use('/api/v1/images', imageRouter);
app.use('/api/v1/pdfs', pdfRouter);

app.all('*', (req: Request, res: Response, next: NextFunction) => {
  next(new AppError(`Can't find ${req.originalUrl} on this server!`, 404));
});

app.use(globalErrorHandler);

export default app;
