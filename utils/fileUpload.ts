import { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import AppError = require('./appError');

/** "10 MB", "512 KB": a byte limit as a message shows it */
export const formatBytes = (bytes: number): string =>
  bytes >= 1024 * 1024 ? `${+(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;

/**
 * Middleware reading one uploaded file (field) into memory, where it stays
 * until every check passes. A file over maxBytes is a 413 naming the limit;
 * any other upload problem (a second file, another field) is a 400.
 */
export const singleFileUpload = (field: string, maxBytes: number) => {
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: maxBytes } }).single(field);
  return (req: Request, res: Response, next: NextFunction) =>
    upload(req, res, (error: unknown) => {
      if (!(error instanceof multer.MulterError)) return next(error);
      if (error.code === 'LIMIT_FILE_SIZE') {
        return next(new AppError(`The file is larger than the ${formatBytes(maxBytes)} limit`, 413, field));
      }
      next(new AppError(`Upload one file, as "${field}"`, 400, error.field ?? field));
    });
};
