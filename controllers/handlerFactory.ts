import { Request, Response, NextFunction } from 'express';
import { Model, PopulateOptions } from 'mongoose';

const catchAsync = require('../utils/catchAsync');
const AppError = require('../utils/appError');
const APIFeatures = require('../utils/apiFeatures');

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

    res.status(204).json({
      status: 'success',
      data: null
    });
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

    res.status(200).json({
      status: 'success',
      data: {
        data: doc
      }
    });
  });

export const createOne = <T>(EntityModel: Model<T>) =>
  catchAsync(async (req: Request, res: Response) => {
    const doc = await EntityModel.create(req.body);

    res.status(201).json({
      status: 'success',
      data: doc
    });
  });

export const getOne = <T>(EntityModel: Model<T>, popOptions?: PopulateOptions) =>
  catchAsync(async (req: Request, res: Response, next: NextFunction) => {
    const query = EntityModel.findById(req.params.id);
    const doc = popOptions ? await query.populate(popOptions) : await query;

    if (!doc) {
      return next(new AppError('No document found with that ID', 404));
    }

    res.status(200).json({
      status: 'success',
      data: doc
    });
  });

export const getAll = <T>(EntityModel: Model<T>) =>
  catchAsync(async (req: Request, res: Response) => {
    const features = new APIFeatures(EntityModel.find(), req.query)
      .filter()
      .sort()
      .limitFields()
      .paginate();
    const doc = await features.query;

    res.status(200).json({
      status: 'success',
      results: doc.length,
      data: doc
    });
  });
