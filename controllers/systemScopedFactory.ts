import { Request, Response, NextFunction } from 'express';
import { Model, Types } from 'mongoose';
import { findSystemId, systemSlugFilter } from '../utils/systemScope';
import { findItemsInUse, ItemReference } from '../utils/systemListRefs';

const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');

interface SystemScopedOptions<TDoc> {
  // Response key and error label, e.g. 'trait'
  name: string;
  // Fields a client may set; everything else in the body is ignored
  fields: readonly string[];
  // Checks the picked fields against the system and returns the update to
  // save (it may $unset fields). Throws an AppError when they are invalid.
  parseFields?: (fields: Record<string, unknown>, systemId: Types.ObjectId) => Promise<Record<string, unknown>>;
  // Fields that point at this entity: deleting one still in use is refused
  references?: ItemReference[];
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
  { name, fields, parseFields = async (picked) => picked, references, onDelete }: SystemScopedOptions<TDoc>
) => {
  const label = name.charAt(0).toUpperCase() + name.slice(1);

  const pickFields = (body: Record<string, unknown>, systemId: Types.ObjectId) =>
    parseFields(
      Object.fromEntries(Object.entries(body ?? {}).filter(([key]) => fields.includes(key))),
      systemId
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
      const systemId = await findSystemId(req);
      // Nothing to unset on a new document
      const picked = Object.entries(await pickFields(req.body, systemId)).filter(([key]) => key !== '$unset');
      const doc = await EntityModel.create({ ...Object.fromEntries(picked), system: systemId });

      res.status(201).json({ status: 'success', data: { [name]: doc } });
    }),

    updateOne: catchAsync(async (req: Request, res: Response, next: NextFunction) => {
      const filter = await systemSlugFilter(req);
      const doc = await EntityModel.findOneAndUpdate(
        filter,
        { ...(await pickFields(req.body, filter.system)), updatedAt: new Date() },
        { new: true, runValidators: true }
      );
      if (!doc) return next(new AppError(`No ${label} found with that slug`, 404));

      res.status(200).json({ status: 'success', data: { [name]: doc } });
    }),

    deleteOne: catchAsync(async (req: Request, res: Response, next: NextFunction) => {
      const filter = await systemSlugFilter(req);
      if (references) {
        const found = (await EntityModel.findOne(filter, '_id name').lean()) as
          | { _id: Types.ObjectId; name: string }
          | null;
        if (!found) return next(new AppError(`No ${label} found with that slug`, 404));
        const inUse = await findItemsInUse(references, [found]);
        if (inUse.length) return next(new AppError(`Can't delete ${name} that is in use. ${inUse.join('. ')}.`, 400));
      }
      const doc = await EntityModel.findOneAndDelete(filter);
      if (!doc) return next(new AppError(`No ${label} found with that slug`, 404));
      if (onDelete) await onDelete(doc as TDoc & { _id: Types.ObjectId });

      res.status(204).json({ status: 'success', data: null });
    })
  };
};
