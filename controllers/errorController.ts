import { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';

const AppError = require('../utils/appError');

interface HandledError extends Error {
  statusCode?: number;
  status?: string;
  isOperational?: boolean;
  code?: number;
  keyValue?: Record<string, unknown>;
}

const handleCastErrorDB = (err: mongoose.Error.CastError) =>
  new AppError(`Invalid ${err.path}: ${JSON.stringify(err.value)}.`, 400);

// e.g. a second role named "Bard" in one system: unique { slug, system }
const handleDuplicateFieldsDB = (err: HandledError) => {
  const fields = Object.entries(err.keyValue ?? {})
    .filter(([field]) => field !== 'system')
    .map(([field, value]) => `${field} ${JSON.stringify(value)}`);
  return new AppError(`Duplicate value: ${fields.join(', ') || 'a unique field'} is already used. Please use another value.`, 400);
};

const handleValidationErrorDB = (err: mongoose.Error.ValidationError) => {
  const errors = Object.values(err.errors).map((fieldError) => fieldError.message);
  return new AppError(`Invalid input data. ${errors.join('. ')}`, 400);
};

const handleJWTError = () => new AppError('Invalid token. Please log in again!', 401);

const handleJWTExpiredError = () => new AppError('Your token has expired! Please log in again.', 401);

/**
 * Turns known database and token errors into operational AppErrors with a
 * 4xx status, in every environment. Anything else is returned as it is.
 */
const toOperationalError = (err: HandledError): HandledError => {
  if (err instanceof mongoose.Error.CastError) return handleCastErrorDB(err);
  if (err instanceof mongoose.Error.ValidationError) return handleValidationErrorDB(err);
  if (err.code === 11000) return handleDuplicateFieldsDB(err);
  if (err.name === 'JsonWebTokenError') return handleJWTError();
  if (err.name === 'TokenExpiredError') return handleJWTExpiredError();
  return err;
};

// Development: the client message plus the original error and stack for debugging
const sendErrorDev = (error: HandledError, original: HandledError, res: Response) => {
  res.status(error.statusCode ?? 500).json({
    status: error.status ?? 'error',
    error: original,
    message: error.message,
    stack: original.stack
  });
};

const sendErrorProd = (error: HandledError, res: Response) => {
  // Operational, trusted error: send message to client
  if (error.isOperational) {
    res.status(error.statusCode ?? 500).json({
      status: error.status,
      message: error.message
    });
    return;
  }

  // Programming or other unknown error: don't leak error details. Only its
  // name, message and stack are logged: the whole object can carry request
  // data (a document's fields, a duplicate key's value).
  console.error('ERROR 💥', error.name, error.message, error.stack);
  res.status(500).json({
    status: 'error',
    message: 'Something went very wrong!'
  });
};

const globalErrorHandler = (err: HandledError, req: Request, res: Response, next: NextFunction) => {
  const error = toOperationalError(err);

  // Anything but production gets the debugging details (and always a response)
  if (process.env.NODE_ENV === 'production') {
    sendErrorProd(error, res);
  } else {
    sendErrorDev(error, err, res);
  }
};

module.exports = globalErrorHandler;
