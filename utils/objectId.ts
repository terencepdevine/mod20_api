import AppError = require('./appError');

/**
 * Whether a value is a 24-character hex ObjectId. Use it to tell an id from
 * a slug: Types.ObjectId.isValid also accepts any 12-character string, so
 * it takes slugs like "spellcasting" for ids.
 */
export const isHexId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value);

/**
 * Router param check: a route's id (/:id, /:pdfId) must be a hex ObjectId,
 * else a 400 naming it (router.param('id', requireIdParam))
 */
export const requireIdParam = (req: unknown, res: unknown, next: (error?: unknown) => void, value: string, name: string): void => {
  next(isHexId(value) ? undefined : new AppError(`${name} must be an id`, 400, name));
};
