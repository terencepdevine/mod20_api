import { Request } from 'express';
import { Types } from 'mongoose';
import { findSystem } from './parse';

/**
 * Resolve the system id from the :systemSlug route param.
 * Throws a 404 AppError when the system doesn't exist.
 */
export const findSystemId = async (req: Request): Promise<Types.ObjectId> =>
  (await findSystem<{ _id: Types.ObjectId }>(req, '_id'))._id;

/**
 * Filter for an entity identified by :sectionSlug inside :systemSlug.
 * Slugs are only unique within a system, so lookups always include it.
 */
export const systemSlugFilter = async (req: Request) => ({
  slug: req.params.sectionSlug,
  system: await findSystemId(req)
});
