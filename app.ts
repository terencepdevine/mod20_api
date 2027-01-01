const express = require('express');

import { rejectUnderscoreId } from './utils/rejectUnderscoreId';
import path from 'path';
import { PUBLIC_DIR } from './utils/publicDir';
import { LOCAL_PUBLIC_MEDIA_DIR, MEDIA_CACHE_CONTROL } from './utils/mediaStorage';
import { withMediaDetails } from './utils/mediaDetails';
import { queryParser, sanitizeRequest } from './utils/requestSanitizer';
import { Request, Response, NextFunction } from 'express';

const cors = require('cors');
const morgan = require('morgan');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');

const AppError = require('./utils/appError');
const globalErrorHandler = require('./controllers/errorController');

const systemRouter = require('./routes/systemRoutes');
const userRouter = require('./routes/userRoutes');
const imageRouter = require('./routes/imageRoutes');
const pdfRouter = require('./routes/pdfRoutes');
const mediaRouter = require('./routes/mediaRoutes');

const app = express();

// Query strings are flat, a repeated key keeps its last value, and keys
// MongoDB would read as operators are dropped (utils/requestSanitizer.ts)
app.set('query parser', queryParser);

// Set security HTTP headers. Uploads in /public are shown by the client,
// which runs on another origin, so they may be loaded cross-origin.
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));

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
  limit: 10,
  skipSuccessfulRequests: true,
  // As JSON, like every other error
  handler: (req: Request, res: Response, next: NextFunction) =>
    next(new AppError('Too many failed attempts from this IP, please try again in 15 minutes.', 429))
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
// Records use id, never _id
app.use(rejectUnderscoreId);

// Uploads are written under PUBLIC_DIR, so it is served from the same place.
// Files are served as their extension's type, never sniffed into another
// (an upload read as HTML would run as a page on this origin)
// Media library files never change under their key, so they're cached long.
const publicFiles = express.static(PUBLIC_DIR, {
  setHeaders: (res: Response, filePath: string) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (filePath.startsWith(LOCAL_PUBLIC_MEDIA_DIR + path.sep)) res.setHeader('Cache-Control', MEDIA_CACHE_CONTROL);
  }
});
app.use('/public', publicFiles);

// Data sanitization against NoSQL query injection: no $ or dotted keys in
// the body (the query parser drops them from query strings)
app.use(sanitizeRequest);

// Rich text is cleaned by each field's parser (utils/richText.ts)

// Serving static files
app.use(publicFiles);

// Routes
// Entry responses carry the images and PDFs their ids point at (utils/mediaDetails.ts)
app.use('/api/v1/systems', withMediaDetails, systemRouter);
app.use('/api/v1/users', userRouter);
app.use('/api/v1/images', imageRouter);
app.use('/api/v1/pdfs', pdfRouter);
app.use('/api/v1/media', mediaRouter);

// Anything no route answered (Express 5 names wildcards; this matches "/" too)
app.all('/{*path}', (req: Request, res: Response, next: NextFunction) => {
  next(new AppError(`Can't find ${req.originalUrl} on this server!`, 404));
});

app.use(globalErrorHandler);

export default app;
