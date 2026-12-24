import { Request, Response, NextFunction } from 'express';
import { Types } from 'mongoose';
import { FeatChanges, FeatSystemContext, parseFeatInput } from '../utils/featInput';
import { FEAT_REFERENCES, findItemsInUse } from '../utils/systemListRefs';
import { findSystemId } from '../utils/systemScope';
import { toSlug } from '../utils/slug';
import { isHexId } from '../utils/objectId';

const Feat = require('../models/featModel');
const Feature = require('../models/featureModel');
const System = require('../models/systemModel');
const SystemListItem = require('../models/systemListItemModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');

// Feat routes are nested under /api/v1/systems/:systemSlug/feats

/**
 * The system from the URL with what feat input is checked against (its max
 * level). 404 when it doesn't exist.
 */
const findSystem = async (req: Request): Promise<FeatSystemContext> => {
  const system: { _id: Types.ObjectId; gameplay: { maxLevel: number } } | null = await System.findOne(
    { slug: req.params.systemSlug },
    '_id gameplay.maxLevel',
    { skipPopulation: true }
  ).lean();
  if (!system) throw new AppError('No system found with that slug', 404);
  return { id: system._id, maxLevel: system.gameplay.maxLevel };
};

const featFilter = (systemId: Types.ObjectId, featSlug: string) => ({ system: systemId, slug: featSlug });
const notFound = () => new AppError('No feat found with that slug in this system', 404);

/**
 * Throws a 400 when another feat of the system already has a name with the
 * same slug (the { slug, system } unique index would refuse it less clearly)
 */
const assertNameFree = async (systemId: Types.ObjectId, name: string | undefined, exceptId?: Types.ObjectId) => {
  if (name === undefined) return;
  const clash = await Feat.findOne(
    { system: systemId, slug: toSlug(name), ...(exceptId && { _id: { $ne: exceptId } }) },
    'name',
    { skipPopulation: true }
  );
  if (clash) throw new AppError(`This system already has a feat named "${clash.name}"`, 400);
};

// A Mongo update for parsed input; $unset only when something is cleared
const toUpdate = ({ $set, $unset }: FeatChanges) => ({ $set, ...(Object.keys($unset).length && { $unset }) });

/**
 * GET /feats, sorted by name. ?category= narrows to one category, by its
 * slug ("origin") or id.
 */
exports.getAllFeats = catchAsync(async (req: Request, res: Response) => {
  const systemId = await findSystemId(req);
  const { category } = req.query;

  let categoryId: Types.ObjectId | undefined;
  if (category !== undefined) {
    if (typeof category !== 'string' || !category) throw new AppError('category must be a feat category', 400);
    const found = await SystemListItem.findOne(
      {
        system: systemId,
        kind: 'feat-categories',
        ...(isHexId(category) ? { _id: category } : { slug: category })
      },
      '_id'
    );
    if (!found) throw new AppError(`No feat category "${category}" in this system`, 400);
    categoryId = found._id;
  }

  const feats = await Feat.find({ system: systemId, ...(categoryId && { category: categoryId }) }).sort('name');

  res.status(200).json({
    status: 'success',
    results: feats.length,
    data: { feats }
  });
});

exports.getFeat = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const feat = await Feat.findOne(featFilter(await findSystemId(req), req.params.featSlug), null, {
    populateFeatures: true
  });
  if (!feat) return next(notFound());

  res.status(200).json({
    status: 'success',
    data: { feat }
  });
});

exports.createFeat = catchAsync(async (req: Request, res: Response) => {
  // The system always comes from the URL, never the request body
  const system = await findSystem(req);
  const { $set } = await parseFeatInput(req.body, system);
  await assertNameFree(system.id, $set.name);
  const created = await Feat.create({ ...$set, system: system.id });

  // Re-fetch so the response is the populated FeatType shape
  const feat = await Feat.findById(created._id, null, { populateFeatures: true });

  res.status(201).json({
    status: 'success',
    data: { feat }
  });
});

exports.updateFeat = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const system = await findSystem(req);
  const filter = featFilter(system.id, req.params.featSlug);
  const stored = await Feat.findOne(filter, '_id', { skipPopulation: true });
  if (!stored) return next(notFound());

  const changes = await parseFeatInput(req.body, system, { id: stored._id });
  await assertNameFree(system.id, changes.$set.name, stored._id);

  const feat = await Feat.findOneAndUpdate(filter, toUpdate(changes), {
    new: true,
    runValidators: true,
    populateFeatures: true
  });
  if (!feat) return next(notFound());

  res.status(200).json({
    status: 'success',
    data: { feat }
  });
});

exports.deleteFeat = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const feat = await Feat.findOne(featFilter(await findSystemId(req), req.params.featSlug), '_id name', {
    skipPopulation: true
  });
  if (!feat) return next(notFound());

  // Feats other feats need stay
  const inUse = await findItemsInUse(FEAT_REFERENCES, [feat]);
  if (inUse.length) throw new AppError(`Can't delete a feat that is in use. ${inUse.join('. ')}.`, 400);

  await Promise.all([
    Feat.deleteOne({ _id: feat._id }),
    Feature.deleteMany({ entity: feat._id, entityType: 'Feat' })
  ]);

  res.status(204).json({
    status: 'success',
    data: null
  });
});
