import { Request } from 'express';

/**
 * A named route parameter (/:systemSlug) as the string Express gives it.
 * Express 5 types params as string | string[] because a wildcard (/{*path})
 * is an array; a named parameter is always one string.
 */
export const routeParam = (req: Request, name: string): string => {
  const value = req.params[name];
  return Array.isArray(value) ? value.join('/') : value;
};
