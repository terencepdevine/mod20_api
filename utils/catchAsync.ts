import { NextFunction, Request, Response } from 'express';

/** Wraps an async handler so a rejected promise reaches Express's error handler */
const catchAsync =
  <Req extends Request = Request>(fn: (req: Req, res: Response, next: NextFunction) => Promise<unknown>) =>
  (req: Req, res: Response, next: NextFunction): void => {
    fn(req, res, next).catch(next);
  };

export = catchAsync;
