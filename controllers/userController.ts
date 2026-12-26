import { Request, Response, NextFunction } from 'express';
import { sendItem, sendDeleted } from '../utils/respond';
import { findList, ListOptions, parseListQuery, sendListResult } from '../utils/listQuery';

const User = require('../models/userModel');
const catchAsync = require('../utils/catchAsync');
const AppError = require('../utils/appError');
const factory = require('./handlerFactory');

// The signed-in user, set by authController.protect
interface AuthRequest extends Request {
  user?: { id: string };
}

/** Only the allowed fields of a request body */
const filterObj = (obj: Record<string, unknown>, ...allowedFields: string[]): Record<string, unknown> =>
  Object.fromEntries(Object.entries(obj).filter(([key]) => allowedFields.includes(key)));

exports.getMe = (req: AuthRequest, res: Response, next: NextFunction) => {
  req.params.id = req.user?.id ?? '';
  next();
};

exports.updateMe = catchAsync(async (req: AuthRequest, res: Response, next: NextFunction) => {
  // 1) Create error if user POSTs password data
  if (req.body.password || req.body.passwordConfirm) {
    return next(new AppError('This route is not for password updates. Please use /updateMyPassword.', 400));
  }

  // 2) Filtered out unwanted fields names that are not allowed to be updated
  const filteredBody = filterObj(req.body, 'name', 'email');

  // 3) Update user document
  const updatedUser = await User.findByIdAndUpdate(req.user?.id, filteredBody, {
    returnDocument: 'after',
    runValidators: true
  });

  sendItem(res, updatedUser);
});

exports.deleteMe = catchAsync(async (req: AuthRequest, res: Response) => {
  await User.findByIdAndUpdate(req.user?.id, { active: false });

  sendDeleted(res);
});

exports.createUser = (req: Request, res: Response, next: NextFunction) => {
  next(new AppError('This route is not defined! Please use /signup instead', 500));
};

exports.getUser = factory.getOne(User);

const USER_LIST: ListOptions = {
  sortFields: { name: 'name', email: 'email' },
  defaultSort: { name: 1 },
  searchFields: ['name', 'email']
};

// GET /users: active users by name, with ?search= (name or email), ?sort=, ?limit= and ?page=
exports.getAllUsers = catchAsync(async (req: Request, res: Response) => {
  const list = parseListQuery(req.query as Record<string, unknown>, USER_LIST);
  // The find hook hides closed accounts; the count needs it said
  const result = await findList(User, { active: { $ne: false } }, list, (where) => User.find(where));

  sendListResult(res, result);
});

// Do NOT update passwords with this!
exports.updateUser = factory.updateOne(User);
exports.deleteUser = factory.deleteOne(User);
