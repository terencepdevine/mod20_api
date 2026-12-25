import { Request, Response, NextFunction } from 'express';
import { Model, PopulateOptions } from 'mongoose';

const catchAsync = require('../utils/catchAsync');
const AppError = require('../utils/appError');
const APIFeatures = require('../utils/apiFeatures');
import { sendDeleted, sendItem, sendList } from '../utils/respond';

/**
 * Generic CRUD handlers for top-level collections addressed by id
 * (routes like /abilities/:id). Entities that belong to a system and are
 * addressed by slug use systemScopedFactory instead.
 */

export const deleteOne = <T>(EntityModel: Model<T>) =>
  catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const doc = await EntityModel.findByIdAndDelete(req.params.id);

    if (!doc) {
      return next(new AppError('No document found with that ID', 404));
    }

    sendDeleted(res);
  });

export const updateOne = <T>(EntityModel: Model<T>) =>
  catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const doc = await EntityModel.findByIdAndUpdate(req.params.id, req.body, {
      new: true,
      runValidators: true
    });

    if (!doc) {
      return next(new AppError('No document found with that ID', 404));
    }

    sendItem(res, doc);
  });

export const createOne = <T>(EntityModel: Model<T>) =>
  catchAsync(async (req: Request, res: Response) => {
    const doc = await EntityModel.create(req.body);

    sendItem(res, doc, 201);
  });

export const getOne = <T>(EntityModel: Model<T>, popOptions?: PopulateOptions) =>
  catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const query = EntityModel.findById(req.params.id);
    const doc = popOptions ? await query.populate(popOptions) : await query;

    if (!doc) {
      return next(new AppError('No document found with that ID', 404));
    }

    sendItem(res, doc);
  });

export const getAll = <T>(EntityModel: Model<T>) =>
  catchAsync(async (req: Request, res: Response) => {
    const features = new APIFeatures(EntityModel.find(), req.query)
      .filter()
      .sort()
      .limitFields()
      .paginate();
    const doc = await features.query;

    sendList(res, doc);
  });
