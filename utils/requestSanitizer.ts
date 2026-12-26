import { NextFunction, Request, Response } from 'express';
import { parse } from 'node:querystring';

/**
 * Request hardening that hpp and express-mongo-sanitize used to do (both are
 * unmaintained, and both write req.query, which Express 5 makes read-only):
 * - query strings are parsed flat (no nested a[b]=c objects), a key sent
 *   more than once keeps its last value, and keys MongoDB would read as
 *   operators or paths are dropped (queryParser, set as Express's
 *   'query parser')
 * - the same keys are removed, at every depth, from the parsed JSON body and
 *   the route params (sanitizeRequest)
 */

// A key MongoDB reads as an operator ($gt) or a path into a field (a.b)
const isUnsafeKey = (key: string): boolean => key.startsWith('$') || key.includes('.');

/** Removes unsafe keys from value and everything in it, in place */
export const removeUnsafeKeys = (value: unknown): void => {
  if (Array.isArray(value)) {
    value.forEach(removeUnsafeKeys);
    return;
  }
  if (value === null || typeof value !== 'object') return;
  for (const key of Object.keys(value)) {
    if (isUnsafeKey(key)) delete (value as Record<string, unknown>)[key];
    else removeUnsafeKeys((value as Record<string, unknown>)[key]);
  }
};

/** Express 'query parser': flat, last value wins, no unsafe keys */
export const queryParser = (text: string): Record<string, string> => {
  const parsed = parse(text);
  const query: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (isUnsafeKey(key) || value === undefined) continue;
    query[key] = Array.isArray(value) ? value[value.length - 1] : value;
  }
  return query;
};

/** Removes unsafe keys from the body and params (run after express.json) */
export const sanitizeRequest = (req: Request, _res: Response, next: NextFunction): void => {
  removeUnsafeKeys(req.body);
  removeUnsafeKeys(req.params);
  next();
};
