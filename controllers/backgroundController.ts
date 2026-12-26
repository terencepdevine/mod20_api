import { Request, Response, NextFunction } from 'express';
import { Types } from 'mongoose';
import { BackgroundChanges, parseBackgroundInput } from '../utils/backgroundInput';
import { findSystemId } from '../utils/systemScope';
import { toSlug } from '../utils/slug';

const Background = require('../models/backgroundModel');
const Feature = require('../models/featureModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');
import { sendItem, sendDeleted } from '../utils/respond';
import { findList, firstImageId, ListOptions, parseListQuery, sendListResult } from '../utils/listQuery';
import { routeParam } from '../utils/routeParams';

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

const BACKGROUND_LIST: ListOptions = { sortFields: { name: 'name' }, defaultSort: { name: 1 } };

type Named = { _id: Types.ObjectId; name: string };

interface StoredBackgroundRow {
  _id: Types.ObjectId;
  name: string;
  slug: string;
  abilityScoreIncrease?: { abilities: Array<Named & { abbr?: string }> };
  featGrants: Array<{ type: 'fixed' | 'choice'; feats?: Array<Named & { slug: string }> }>;
  images?: Array<{ imageId: string; orderby: number }>;
}

/**
 * GET /backgrounds: summaries (BackgroundListSummary), by name, with
 * ?search=, ?sort=, ?limit= and ?page=
 */
exports.getAllBackgrounds = catchAsync(async (req: Request, res: Response) => {
  const list = parseListQuery(req.query as Record<string, unknown>, BACKGROUND_LIST);
  const result = await findList<StoredBackgroundRow>(Background, { system: await findSystemId(req) }, list, (where) =>
    Background.find(where, 'name slug abilityScoreIncrease.abilities featGrants images', { skipPopulation: true })
      .populate({ path: 'abilityScoreIncrease.abilities', select: 'name abbr', options: { skipPopulation: true } })
      .populate({ path: 'featGrants.feats', select: 'name slug', options: { skipPopulation: true } })
      .lean()
  );
  const records = result.records.map((background) => ({
    id: String(background._id),
    name: background.name,
    slug: background.slug,
    abilities: background.abilityScoreIncrease?.abilities ?? [],
    // The feats it grants outright (2024: one Origin feat)
    feats: background.featGrants.flatMap((grant) => (grant.type === 'fixed' ? (grant.feats ?? []) : [])),
    imageId: firstImageId(background.images)
  }));

  sendListResult(res, { ...result, records });
});

exports.getBackground = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const background = await Background.findOne(
    backgroundFilter(await findSystemId(req), routeParam(req, 'backgroundSlug')),
    null,
    { populateFeatures: true }
  );
  if (!background) return next(notFound());

  sendItem(res, background);
});

exports.createBackground = catchAsync(async (req: Request, res: Response) => {
  // The system always comes from the URL, never the request body
  const systemId = await findSystemId(req);
  const { $set } = await parseBackgroundInput(req.body, systemId);
  await assertNameFree(systemId, $set.name);
  const created = await Background.create({ ...$set, system: systemId });

  // Re-fetch so the response is the populated BackgroundType shape
  const background = await Background.findById(created._id, null, { populateFeatures: true });

  sendItem(res, background, 201);
});

exports.updateBackground = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const systemId = await findSystemId(req);
  const filter = backgroundFilter(systemId, routeParam(req, 'backgroundSlug'));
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
    returnDocument: 'after',
    runValidators: true,
    populateFeatures: true
  });
  if (!background) return next(notFound());

  sendItem(res, background);
});

// Deletes the background and its features
exports.deleteBackground = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const background = await Background.findOne(
    backgroundFilter(await findSystemId(req), routeParam(req, 'backgroundSlug')),
    '_id',
    { skipPopulation: true }
  );
  if (!background) return next(notFound());

  await Promise.all([
    Background.deleteOne({ _id: background._id }),
    Feature.deleteMany({ entity: background._id, entityType: 'Background' })
  ]);

  sendDeleted(res);
});
