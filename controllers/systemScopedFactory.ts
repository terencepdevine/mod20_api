import { Request, Response, NextFunction } from 'express';
import { Model, Types } from 'mongoose';
import { findSystemId, systemSlugFilter } from '../utils/systemScope';

const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');

interface SystemScopedOptions<TDoc> {
  // Response key and error label, e.g. 'trait'
  name: string;
  // Fields a client may set; everything else in the body is ignored
  fields: readonly string[];
  // Cleanup of references to a deleted document
  onDelete?: (doc: TDoc & { _id: Types.ObjectId }) => Promise<void>;
}

/**
 * CRUD handlers for an entity that belongs to a system and is addressed by slug
 * under /systems/:systemSlug/<entities>/:sectionSlug. Slugs are only unique
 * within a system, so every lookup is scoped to the system from the URL, and
 * the system is never taken from the request body.
 */
export const systemScopedHandlers = <TDoc>(
  EntityModel: Model<TDoc>,
  { name, fields, onDelete }: SystemScopedOptions<TDoc>
) => {
  const label = name.charAt(0).toUpperCase() + name.slice(1);

  const pickFields = (body: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(body ?? {}).filter(([key]) => fields.includes(key))
    );

  return {
    getAll: catchAsync(async (req: Request, res: Response) => {
      const docs = await EntityModel.find({ system: await findSystemId(req) }).sort({
        order: 1,
        name: 1
      });

      res.status(200).json({
        status: 'success',
        results: docs.length,
        data: docs
      });
    }),

    getOne: catchAsync(async (req: Request, res: Response, next: NextFunction) => {
      const doc = await EntityModel.findOne(await systemSlugFilter(req));
      if (!doc) return next(new AppError(`No ${label} found with that slug`, 404));

      res.status(200).json({ status: 'success', data: { [name]: doc } });
    }),

    createOne: catchAsync(async (req: Request, res: Response) => {
      const doc = await EntityModel.create({
        ...pickFields(req.body),
        system: await findSystemId(req)
      });

      res.status(201).json({ status: 'success', data: { [name]: doc } });
    }),

    updateOne: catchAsync(async (req: Request, res: Response, next: NextFunction) => {
      const doc = await EntityModel.findOneAndUpdate(
        await systemSlugFilter(req),
        { ...pickFields(req.body), updatedAt: new Date() },
        { new: true, runValidators: true }
      );
      if (!doc) return next(new AppError(`No ${label} found with that slug`, 404));

      res.status(200).json({ status: 'success', data: { [name]: doc } });
    }),

    deleteOne: catchAsync(async (req: Request, res: Response, next: NextFunction) => {
      const doc = await EntityModel.findOneAndDelete(await systemSlugFilter(req));
      if (!doc) return next(new AppError(`No ${label} found with that slug`, 404));
      if (onDelete) await onDelete(doc as TDoc & { _id: Types.ObjectId });

      res.status(204).json({ status: 'success', data: null });
    })
  };
};
