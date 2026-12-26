import { Request, Response, NextFunction } from 'express';

const { ipKeyGenerator, rateLimit } = require('express-rate-limit');
const AppError = require('./appError');

const WINDOW_MS = 15 * 60 * 1000;

// The email address a request is for, so tries against one account count
// together from any IP. Requests without one share the IP's count (an IPv6
// address by its /56 subnet, so one client can't rotate through addresses).
const emailKey = (req: Request): string =>
  typeof req.body?.email === 'string' && req.body.email.trim()
    ? `email:${req.body.email.trim().toLowerCase()}`
    : `ip:${ipKeyGenerator(req.ip ?? '')}`;

const limitPerEmail = (max: number, what: string, onlyFailures: boolean) =>
  rateLimit({
    windowMs: WINDOW_MS,
    limit: max,
    keyGenerator: emailKey,
    skipSuccessfulRequests: onlyFailures,
    handler: (req: Request, res: Response, next: NextFunction) =>
      next(new AppError(`Too many ${what} for this email address. Please try again in 15 minutes.`, 429))
  });

/** 5 failed logins per email address per 15 minutes */
export const loginLimit = limitPerEmail(5, 'failed logins', true);
/** 3 sign-ups per email address per 15 minutes */
export const signupLimit = limitPerEmail(3, 'sign-up attempts', false);
/** 3 password reset emails per email address per 15 minutes (every request counts: the answer is always the same) */
export const forgotPasswordLimit = limitPerEmail(3, 'password reset requests', false);
