import { Request, Response, NextFunction } from 'express';
import { Types } from 'mongoose';
import { BackgroundChanges, parseBackgroundInput } from '../utils/backgroundInput';
import { findSystemId } from '../utils/systemScope';
import { toSlug } from '../utils/slug';

const Background = require('../models/backgroundModel');
const Feature = require('../models/featureModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');

// Background routes are nested under /api/v1/systems/:systemSlug/backgrounds

const backgroundFilter = (systemId: Types.ObjectId, backgroundSlug: string) => ({
  system: systemId,
  slug: backgroundSlug
});
const notFound = () => new AppError('No background found with that slug in this system', 404);

/**
 * Throws a 400 when another background of the system already has a name with
 * the same slug (the { slug, system } unique index would refuse it less
 * clearly)
 */
const assertNameFree = async (systemId: Types.ObjectId, name: string | undefined, exceptId?: Types.ObjectId) => {
  if (name === undefined) return;
  const clash = await Background.findOne(
    { system: systemId, slug: toSlug(name), ...(exceptId && { _id: { $ne: exceptId } }) },
    'name',
    { skipPopulation: true }
  );
  if (clash) throw new AppError(`This system already has a background named "${clash.name}"`, 400);
};

// A Mongo update for parsed input; $unset only when something is cleared
const toUpdate = ({ $set, $unset }: BackgroundChanges) => ({ $set, ...(Object.keys($unset).length && { $unset }) });

// GET /backgrounds, sorted by name
exports.getAllBackgrounds = catchAsync(async (req: Request, res: Response) => {
  const backgrounds = await Background.find({ system: await findSystemId(req) }).sort('name');

  res.status(200).json({
    status: 'success',
    results: backgrounds.length,
    data: { backgrounds }
  });
});

exports.getBackground = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const background = await Background.findOne(
    backgroundFilter(await findSystemId(req), req.params.backgroundSlug),
    null,
    { populateFeatures: true }
  );
  if (!background) return next(notFound());

  res.status(200).json({
    status: 'success',
    data: { background }
  });
});

exports.createBackground = catchAsync(async (req: Request, res: Response) => {
  // The system always comes from the URL, never the request body
  const systemId = await findSystemId(req);
  const { $set } = await parseBackgroundInput(req.body, systemId);
  await assertNameFree(systemId, $set.name);
  const created = await Background.create({ ...$set, system: systemId });

  // Re-fetch so the response is the populated BackgroundType shape
  const background = await Background.findById(created._id, null, { populateFeatures: true });

  res.status(201).json({
    status: 'success',
    data: { background }
  });
});

exports.updateBackground = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const systemId = await findSystemId(req);
  const filter = backgroundFilter(systemId, req.params.backgroundSlug);
  const stored: {
    _id: Types.ObjectId;
    startingEquipment?: { options: Array<{ _id: Types.ObjectId }> };
  } | null = await Background.findOne(filter, 'startingEquipment.options._id', { skipPopulation: true }).lean();
  if (!stored) return next(notFound());

  const changes = await parseBackgroundInput(req.body, systemId, {
    startingEquipmentOptionIds: stored.startingEquipment?.options.map((option) => option._id.toString()) ?? []
  });
  await assertNameFree(systemId, changes.$set.name, stored._id);

  const background = await Background.findOneAndUpdate(filter, toUpdate(changes), {
    new: true,
    runValidators: true,
    populateFeatures: true
  });
  if (!background) return next(notFound());

  res.status(200).json({
    status: 'success',
    data: { background }
  });
});

// Deletes the background and its features
exports.deleteBackground = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const background = await Background.findOne(
    backgroundFilter(await findSystemId(req), req.params.backgroundSlug),
    '_id',
    { skipPopulation: true }
  );
  if (!background) return next(notFound());

  await Promise.all([
    Background.deleteOne({ _id: background._id }),
    Feature.deleteMany({ entity: background._id, entityType: 'Background' })
  ]);

  res.status(204).json({
    status: 'success',
    data: null
  });
});
