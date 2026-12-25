const express = require('express');

import path from 'path';
import { rejectUnderscoreId } from './utils/rejectUnderscoreId';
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

// Uploads are written to paths relative to the working directory
// (e.g. 'public/img/media'), so serve them from the same place. Using
// __dirname would point at dist/ when running the compiled build.
const publicDir = path.resolve('public');
// Files are served as their extension's type, never sniffed into another
// (an upload read as HTML would run as a page on this origin)
const publicFiles = express.static(publicDir, {
  setHeaders: (res: Response) => res.setHeader('X-Content-Type-Options', 'nosniff')
});
app.use('/public', publicFiles);

// Data sanitization against NoSQL query injection
app.use(mongoSanitize());

// Prevent HTTP parameter pollution (duplicate query string keys)
app.use(hpp());

// Rich text is cleaned by each field's parser (utils/richText.ts)

// Serving static files
app.use(publicFiles);

// Routes
app.use('/api/v1/systems', systemRouter);
app.use('/api/v1/users', userRouter);
app.use('/api/v1/images', imageRouter);
app.use('/api/v1/pdfs', pdfRouter);

app.all('*', (req: Request, res: Response, next: NextFunction) => {
  next(new AppError(`Can't find ${req.originalUrl} on this server!`, 404));
});

app.use(globalErrorHandler);

export default app;
