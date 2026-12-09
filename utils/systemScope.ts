import { Request } from 'express';
import { Types } from 'mongoose';

const System = require('../models/systemModel');
const AppError = require('./appError');

/**
 * Resolve the system id from the :systemSlug route param.
 * Throws a 404 AppError when the system doesn't exist.
 */
export const findSystemId = async (req: Request): Promise<Types.ObjectId> => {
  const system = await System.findOne(
    { slug: req.params.systemSlug },
    '_id',
    { skipPopulation: true }
  );
  if (!system) throw new AppError('No system found with that slug', 404);
  return system._id;
};

/**
 * Filter for an entity identified by :sectionSlug inside :systemSlug.
 * Slugs are only unique within a system, so lookups always include it.
 */
export const systemSlugFilter = async (req: Request) => ({
  slug: req.params.sectionSlug,
  system: await findSystemId(req)
});
