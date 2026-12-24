import { Request, Response, NextFunction } from 'express';

const AppError = require('./appError');

/** Where a request body has an _id key, e.g. "traits[0]"; null when it has none */
const findUnderscoreId = (value: unknown, at: string): string | null => {
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const found = findUnderscoreId(item, `${at}[${index}]`);
      if (found !== null) return found;
    }
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  for (const [key, child] of Object.entries(value)) {
    if (key === '_id') return at || 'the body';
    const found = findUnderscoreId(child, at ? `${at}.${key}` : key);
    if (found !== null) return found;
  }
  return null;
};

/**
 * Records are sent and received with `id` (the API never returns _id), so a
 * request body with an _id anywhere is a 400 pointing at it
 */
export const rejectUnderscoreId = (req: Request, res: Response, next: NextFunction): void => {
  const at = findUnderscoreId(req.body, '');
  if (at !== null) return next(new AppError(`Send "id", not "_id" (in ${at})`, 400));
  next();
};
