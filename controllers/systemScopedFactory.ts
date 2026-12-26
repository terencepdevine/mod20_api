import { Request, Response, NextFunction } from 'express';
import mongoose, { ClientSession, Model, Types } from 'mongoose';
import { findSystemId, systemSlugFilter } from '../utils/systemScope';
import { findItemsInUse, ItemReference } from '../utils/systemListRefs';
import { parseRichText } from '../utils/richText';
import { atField } from '../utils/fieldErrors';
import { sendDeleted, sendItem } from '../utils/respond';
import { findList, ORDERED_LIST, parseListQuery, sendListResult } from '../utils/listQuery';

const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');

interface SystemScopedOptions<TDoc> {
  // Response key and error label, e.g. 'trait'
  name: string;
  // Fields a client may set; everything else in the body is ignored
  fields: readonly string[];
  // Of those, the rich text ones: cleaned, and removed when null or empty
  richText?: readonly string[];
  // Checks the picked fields against the system and returns the update to
  // save (it may $unset fields). Throws an AppError when they are invalid.
  parseFields?: (fields: Record<string, unknown>, systemId: Types.ObjectId) => Promise<Record<string, unknown>>;
  // Fields that point at this entity: deleting one still in use is refused
  references?: ItemReference[];
  // Links a new document from elsewhere, in the same transaction as its create
  onCreate?: (doc: TDoc & { _id: Types.ObjectId }, session: ClientSession) => Promise<void>;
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
  { name, fields, richText = [], parseFields = async (picked) => picked, references, onCreate, onDelete }: SystemScopedOptions<TDoc>
) => {
  const label = name.charAt(0).toUpperCase() + name.slice(1);

  const pickFields = async (body: Record<string, unknown>, systemId: Types.ObjectId) => {
    const picked: Record<string, unknown> = Object.fromEntries(
      Object.entries(body ?? {}).filter(([key]) => fields.includes(key))
    );
    const unset: Record<string, ''> = {};
    for (const field of richText) {
      if (picked[field] === undefined) continue;
      const text = picked[field] === null ? undefined : atField(field, () => parseRichText(picked[field], field));
      if (text) {
        picked[field] = text;
      } else {
        delete picked[field];
        unset[field] = '';
      }
    }
    const { $unset, ...parsed } = await parseFields(picked, systemId);
    const allUnset = { ...unset, ...($unset as Record<string, ''> | undefined) };
    return Object.keys(allUnset).length ? { ...parsed, $unset: allUnset } : parsed;
  };

  return {
    // In order then by name, with ?search=, ?sort= (order, name), ?limit= and ?page=
    getAll: catchAsync(async (req: Request, res: Response) => {
      const list = parseListQuery(req.query as Record<string, unknown>, ORDERED_LIST);
      const result = await findList(EntityModel, { system: await findSystemId(req) }, list, (where) => EntityModel.find(where));

      sendListResult(res, result);
    }),

    getOne: catchAsync(async (req: Request, res: Response, next: NextFunction) => {
      const doc = await EntityModel.findOne(await systemSlugFilter(req));
      if (!doc) return next(new AppError(`No ${label} found with that slug`, 404));

      sendItem(res, doc);
    }),

    createOne: catchAsync(async (req: Request, res: Response) => {
      const systemId = await findSystemId(req);
      // Nothing to unset on a new document
      const picked = Object.entries(await pickFields(req.body, systemId)).filter(([key]) => key !== '$unset');
      const data = { ...Object.fromEntries(picked), system: systemId };
      let doc: (TDoc & { _id: Types.ObjectId }) | undefined;
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(async () => {
          // One new document, saved in the transaction (what create([data]) does)
          doc = (await new EntityModel(data).save({ session })) as unknown as TDoc & { _id: Types.ObjectId };
          if (onCreate) await onCreate(doc, session);
        });
      } finally {
        await session.endSession();
      }

      sendItem(res, doc, 201);
    }),

    updateOne: catchAsync(async (req: Request, res: Response, next: NextFunction) => {
      const filter = await systemSlugFilter(req);
      const doc = await EntityModel.findOneAndUpdate(
        filter,
        { ...(await pickFields(req.body, filter.system)), updatedAt: new Date() },
        { returnDocument: 'after', runValidators: true }
      );
      if (!doc) return next(new AppError(`No ${label} found with that slug`, 404));

      sendItem(res, doc);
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
      // The deleted document (no includeResultMetadata). On a generic model
      // Mongoose's types also allow the metadata result, hence the cast.
      if (onDelete) await onDelete(doc as unknown as TDoc & { _id: Types.ObjectId });

      sendDeleted(res);
    })
  };
};
