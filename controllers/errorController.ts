import { Request, Response, NextFunction } from 'express';
import mongoose from 'mongoose';
import AppError = require('../utils/appError');
import { FieldError } from '../utils/fieldErrors';
import { formatBytes } from '../utils/fileUpload';

interface HandledError extends Error {
  statusCode?: number;
  status?: string | number;
  isOperational?: boolean;
  code?: number;
  keyValue?: Record<string, unknown>;
  type?: string; // express.json's errors: 'entity.parse.failed', 'entity.too.large'
  limit?: number; // entity.too.large: the limit in bytes
  field?: string;
  errors?: FieldError[];
}

/** A field path's last name, as a message starts: "lore.2.title" -> "Title", "hitDie" -> "Hit die" */
const fieldLabel = (path: string): string => {
  const name = path.split('.').filter((part) => !/^\d+$/.test(part)).pop() ?? path;
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/**
 * A Mongoose validation message in plain words. Messages a schema wrote
 * itself are kept; Mongoose's own ("Path `name` (`Ab`) is shorter than the
 * minimum allowed length (2).") are rewritten by their kind.
 */
const plainMessage = (error: mongoose.Error.ValidatorError | mongoose.Error.CastError): string => {
  const label = fieldLabel(error.path);
  if (error instanceof mongoose.Error.CastError) return `${label} is not a valid ${error.kind === 'ObjectId' ? 'id' : error.kind.toLowerCase()}`;
  const ownMessage = !/^(Path `|Validator failed|Cast to)/.test(error.message);
  if (ownMessage) return error.message;
  const properties = error.properties as Record<string, unknown>;
  switch (error.kind) {
    case 'required':
      return `${label} is required`;
    case 'minlength':
      return `${label} must have at least ${properties.minlength} characters`;
    case 'maxlength':
      return `${label} must have at most ${properties.maxlength} characters`;
    case 'min':
      return `${label} must be at least ${properties.min}`;
    case 'max':
      return `${label} must be at most ${properties.max}`;
    case 'enum':
      return `${label} must be one of ${(properties.enumValues as unknown[]).join(', ')}`;
    default:
      return `${label} is not valid`;
  }
};

const handleValidationErrorDB = (err: mongoose.Error.ValidationError) =>
  AppError.fromFieldErrors(
    Object.values(err.errors).map((fieldError) => ({
      field: fieldError.path,
      message: plainMessage(fieldError as mongoose.Error.ValidatorError | mongoose.Error.CastError)
    }))
  );

const handleCastErrorDB = (err: mongoose.Error.CastError) => new AppError(plainMessage(err), 400, err.path);

// e.g. a second role named "Bard" in one system: unique { slug, system }. A
// slug comes from the name, so the name is the field to change.
const handleDuplicateFieldsDB = (err: HandledError) => {
  const fields = Object.keys(err.keyValue ?? {})
    .filter((field) => field !== 'system')
    .map((field) => (field === 'slug' ? 'name' : field));
  const field = fields[0] ?? '';
  return new AppError(
    `${field ? fieldLabel(field) : 'A unique value'} is already used. Please use another ${field ? fieldLabel(field).toLowerCase() : 'value'}.`,
    400,
    field || undefined
  );
};

const handleJWTError = () => new AppError('Invalid token. Please log in again!', 401);

const handleJWTExpiredError = () => new AppError('Your token has expired! Please log in again.', 401);

/**
 * Turns known database, request body and token errors into operational
 * AppErrors with a 4xx status, in every environment. Anything else is
 * returned as it is.
 */
const toOperationalError = (err: HandledError): HandledError => {
  if (err instanceof mongoose.Error.CastError) return handleCastErrorDB(err);
  if (err instanceof mongoose.Error.ValidationError) return handleValidationErrorDB(err);
  if (err.code === 11000) return handleDuplicateFieldsDB(err);
  if (err.type === 'entity.parse.failed') return new AppError('The request body is not valid JSON', 400);
  if (err.type === 'entity.too.large') {
    return new AppError(`The request body is larger than the ${formatBytes(err.limit ?? 0)} limit`, 413);
  }
  if (err.name === 'JsonWebTokenError') return handleJWTError();
  if (err.name === 'TokenExpiredError') return handleJWTExpiredError();
  return err;
};

// The field problems an error carries, for the response's errors
const fieldErrorsOf = (error: HandledError): FieldError[] | undefined =>
  error.errors ?? (error.field !== undefined ? [{ field: error.field, message: error.message }] : undefined);

// Development: the client fields plus the original error and stack for debugging
const sendErrorDev = (error: HandledError, original: HandledError, res: Response) => {
  const errors = fieldErrorsOf(error);
  res.status(error.statusCode ?? 500).json({
    status: error.status ?? 'error',
    message: error.message,
    ...(errors && { errors }),
    error: original,
    stack: original.stack
  });
};

const sendErrorProd = (error: HandledError, res: Response) => {
  // Operational, trusted error: send message to client
  if (error.isOperational) {
    const errors = fieldErrorsOf(error);
    res.status(error.statusCode ?? 500).json({
      status: error.status,
      message: error.message,
      ...(errors && { errors })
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
