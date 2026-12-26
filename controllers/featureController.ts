import { Request, Response, NextFunction } from 'express';
import mongoose, { Types } from 'mongoose';
import { AmountColumn } from '../utils/scalingAmount';
import { FeatureEntityType, RoleColumnFormat } from '@mod20/types';
import {
  FeatureChanges,
  FeatureOwnerContext,
  parseFeatureInput,
  parseLevel,
  parseOrder
} from '../utils/featureInput';

const Feature = require('../models/featureModel');
const Role = require('../models/roleModel');
const Subrole = require('../models/subroleModel');
const Feat = require('../models/featModel');
const Background = require('../models/backgroundModel');
const System = require('../models/systemModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');
import { sendItem, sendList, sendDeleted } from '../utils/respond';
import { findList, ListOptions, parseListQuery, sendListResult } from '../utils/listQuery';
import { isHexId } from '../utils/objectId';
import { routeParam } from '../utils/routeParams';

// Routes: /api/v1/systems/:systemSlug/roles/:sectionSlug/features[/:featureId],
// /api/v1/systems/:systemSlug/roles/:sectionSlug/subroles/:subroleSlug/features[/:featureId]
// /api/v1/systems/:systemSlug/feats/:featSlug/features[/:featureId] and
// /api/v1/systems/:systemSlug/backgrounds/:backgroundSlug/features[/:featureId]

/**
 * What a feature belongs to: a role, one of its subroles, a feat or a
 * background
 */
interface FeatureOwner {
  _id: Types.ObjectId;
  entityType: Extract<FeatureEntityType, 'Role' | 'Subrole' | 'Feat' | 'Background'>;
  label: string; // For messages: 'role', 'subrole', 'feat' or 'background'
  // Whether its features are gained at a level (roles and subroles; feat
  // and background features have no level)
  levelled: boolean;
  minLevel: number; // 1 for a role, the role's subrole level for a subrole
  // Class table columns column amounts can count: the role's (also for its
  // subroles); a feat or background has none
  columns: AmountColumn[];
}

/**
 * Resolves the system and the feature owner from the URL: the feat when
 * :featSlug is present, the background when :backgroundSlug is, else the
 * subrole when :subroleSlug is, otherwise the role. Slugs are unique within
 * their parent (system or role), so each is looked up inside it. 404 when
 * any of them is missing.
 */
const findOwner = async (req: Request) => {
  const { systemSlug, sectionSlug, subroleSlug, featSlug, backgroundSlug } = req.params;

  const system = await System.findOne({ slug: systemSlug }, null, { skipPopulation: true });
  if (!system) throw new AppError('No system found with that slug', 404);

  if (backgroundSlug !== undefined) {
    const background = await Background.findOne({ slug: backgroundSlug, system: system._id }, '_id', {
      skipPopulation: true
    });
    if (!background) throw new AppError('No background found with that slug in this system', 404);
    const owner: FeatureOwner = {
      _id: background._id,
      entityType: 'Background',
      label: 'background',
      levelled: false,
      minLevel: 1,
      columns: []
    };
    return { system, owner };
  }

  if (featSlug !== undefined) {
    const feat = await Feat.findOne({ slug: featSlug, system: system._id }, '_id', { skipPopulation: true });
    if (!feat) throw new AppError('No feat found with that slug in this system', 404);
    const owner: FeatureOwner = {
      _id: feat._id,
      entityType: 'Feat',
      label: 'feat',
      levelled: false,
      minLevel: 1,
      columns: []
    };
    return { system, owner };
  }

  const role = await Role.findOne({ slug: sectionSlug, system: system._id }, 'name columns subroleLevel', {
    skipPopulation: true
  });
  if (!role) throw new AppError('No role found with that slug in this system', 404);

  const columns: AmountColumn[] = role.columns.map((column: { _id: Types.ObjectId; name: string; format: RoleColumnFormat }) => ({
    id: column._id.toString(),
    name: column.name,
    format: column.format
  }));
  if (subroleSlug === undefined) {
    const owner: FeatureOwner = {
      _id: role._id,
      entityType: 'Role',
      label: 'role',
      levelled: true,
      minLevel: 1,
      columns
    };
    return { system, owner };
  }

  const subrole = await Subrole.findOne({ role: role._id, slug: subroleSlug }, '_id', { skipPopulation: true });
  if (!subrole) throw new AppError('No subrole found with that slug for this role', 404);
  const owner: FeatureOwner = {
    _id: subrole._id,
    entityType: 'Subrole',
    label: 'subrole',
    levelled: true,
    minLevel: role.subroleLevel,
    columns
  };
  return { system, owner };
};

const ownerFilter = (owner: FeatureOwner, featureId?: string) => ({
  ...(featureId ? { _id: featureId } : {}),
  entity: owner._id,
  entityType: owner.entityType
});

const notFound = (owner: FeatureOwner) => new AppError(`No feature found with that ID for this ${owner.label}`, 404);

// What parseFeatureInput checks a feature against. Column amounts of role and
// subrole features both count the role's columns.
const featureContext = (
  system: { _id: Types.ObjectId; gameplay: { maxLevel: number } },
  owner: FeatureOwner
): FeatureOwnerContext => ({
  systemId: system._id,
  maxLevel: system.gameplay.maxLevel,
  levelled: owner.levelled,
  ownerLabel: owner.label,
  minLevel: owner.minLevel,
  columns: owner.columns
});

interface ChoiceLevels {
  name: string;
  options: Array<{ name: string; minLevel?: number }>;
}

interface FeatureChange {
  id: string; // NEW_FEATURE for a create
  name?: string;
  level?: number;
  improves?: string | null; // null: cleared
  choices?: ChoiceLevels[];
}
const NEW_FEATURE = 'new';

/**
 * A parsed create or update of the feature with the given id, as far as
 * levels go
 */
const levelChange = (id: string, { $set, $unset }: FeatureChanges): FeatureChange => ({
  id,
  name: $set.name,
  level: $set.level,
  improves: $unset.improves !== undefined ? null : $set.improves,
  choices: $set.choices
});

/**
 * Throws a 400 unless, with the given changes applied to the owner's features:
 * - every feature that improves another improves one of the owner's own
 *   features at a lower level (so improvements can't form a cycle)
 * - every choice option's minimum level is at least its feature's level
 */
const assertFeatureLevels = async (owner: FeatureOwner, changes: FeatureChange[]) => {
  const stored: Array<{
    _id: Types.ObjectId;
    name: string;
    level: number;
    improves?: Types.ObjectId;
    choices?: ChoiceLevels[];
  }> = await Feature.find(ownerFilter(owner), 'name level improves choices.name choices.options', {
    skipPopulation: true
  }).lean();
  const features = new Map(
    stored.map((feature) => [
      feature._id.toString(),
      {
        name: feature.name,
        level: feature.level,
        improves: feature.improves?.toString(),
        choices: feature.choices ?? []
      }
    ])
  );
  for (const { id, name, level, improves, choices } of changes) {
    const current = features.get(id) ?? { name: '', level: 1, improves: undefined, choices: [] };
    features.set(id, {
      name: name ?? current.name,
      level: level ?? current.level,
      improves: improves === null ? undefined : (improves ?? current.improves),
      choices: choices ?? current.choices
    });
  }

  for (const [id, feature] of features) {
    for (const choice of feature.choices) {
      const early = choice.options.find(
        (option) => option.minLevel !== undefined && option.minLevel < feature.level
      );
      if (early) {
        throw new AppError(
          `"${feature.name}" (level ${feature.level}): option "${early.name}" of "${choice.name}" has a minimum level (${early.minLevel}) below the feature's`,
          400
        );
      }
    }

    if (!feature.improves) continue;
    const improved = features.get(feature.improves);
    if (!improved || feature.improves === id) {
      throw new AppError(`"${feature.name}" can only improve another of this ${owner.label}'s features`, 400);
    }
    if (improved.level >= feature.level) {
      throw new AppError(
        `"${feature.name}" (level ${feature.level}) must be at a higher level than "${improved.name}" (level ${improved.level}), the feature it improves`,
        400
      );
    }
  }
};

const ownerFeatures = (owner: FeatureOwner) => Feature.find(ownerFilter(owner)).sort({ level: 1, order: 1 });

const FEATURE_LIST: ListOptions = {
  sortFields: { level: 'level', order: 'order', name: 'name' },
  defaultSort: { level: 1, order: 1 }
};

// By level then order, with ?search=, ?sort= (level, order, name), ?limit= and ?page=
exports.getFeatures = catchAsync(async (req: Request, res: Response) => {
  const { owner } = await findOwner(req);
  const list = parseListQuery(req.query as Record<string, unknown>, FEATURE_LIST);
  const result = await findList(Feature, ownerFilter(owner), list, (where) => Feature.find(where));

  sendListResult(res, result);
});

exports.getFeature = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const { owner } = await findOwner(req);

  const feature = await Feature.findOne(ownerFilter(owner, routeParam(req, 'featureId')));
  if (!feature) return next(notFound(owner));

  sendItem(res, feature);
});

exports.createFeature = catchAsync(async (req: Request, res: Response) => {
  const { system, owner } = await findOwner(req);

  const changes = await parseFeatureInput(req.body, featureContext(system, owner), { partial: false });
  const featureData = changes.$set;
  await assertFeatureLevels(owner, [levelChange(NEW_FEATURE, changes)]);

  // A new feature goes last in its level unless the request orders it
  if (featureData.order === undefined) {
    // Unlevelled features (a feat's) are ordered among themselves
    const last = await Feature.findOne({ ...ownerFilter(owner), level: featureData.level ?? null }, 'order', {
      skipPopulation: true
    }).sort({ order: -1 });
    featureData.order = last ? (last.order ?? 0) + 1 : 0;
  }

  const created = await Feature.create({
    ...featureData,
    entity: owner._id,
    entityType: owner.entityType,
    system: system._id
  });
  // Re-fetch so the response is the populated FeatureType shape
  const feature = await Feature.findById(created._id);

  sendItem(res, feature, 201);
});

exports.updateFeature = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const { system, owner } = await findOwner(req);

  // Ownership fields (entity, entityType, system) can never be changed
  const changes = await parseFeatureInput(req.body, featureContext(system, owner), { partial: true });
  // A new level, improves link or choices must keep every improvement above
  // the feature it improves, and choice options at or above their feature
  const { level, improves, choices } = changes.$set;
  if (level !== undefined || improves !== undefined || choices !== undefined) {
    if (!(await Feature.exists(ownerFilter(owner, routeParam(req, 'featureId'))))) return next(notFound(owner));
    await assertFeatureLevels(owner, [levelChange(routeParam(req, 'featureId'), changes)]);
  }

  const feature = await Feature.findOneAndUpdate(
    ownerFilter(owner, routeParam(req, 'featureId')),
    Object.keys(changes.$unset).length ? changes : { $set: changes.$set },
    { returnDocument: 'after', runValidators: true }
  );
  if (!feature) return next(notFound(owner));

  sendItem(res, feature);
});

exports.deleteFeature = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const { owner } = await findOwner(req);

  const feature = await Feature.findOneAndDelete(ownerFilter(owner, routeParam(req, 'featureId')), {
    skipPopulation: true
  });
  if (!feature) return next(notFound(owner));
  // Features that improved it no longer improve anything
  await Feature.updateMany({ improves: feature._id }, { $unset: { improves: '' } });

  sendDeleted(res);
});

/**
 * PATCH .../features/order
 * Body: [{ id, level, order }] (FeatureOrderInput). Moves and reorders
 * features of this role or subrole in one transaction, e.g. after a drag
 * within a level. A feat's features have no level: [{ id, order }].
 * Features left out keep their level and order.
 */
exports.reorderFeatures = catchAsync(async (req: Request, res: Response) => {
  const { system, owner } = await findOwner(req);
  const maxLevel = system.gameplay.maxLevel;

  if (!Array.isArray(req.body)) {
    throw new AppError('Expected a list of { id, level, order }', 400);
  }
  const moves = req.body.map((entry: unknown, index: number) => {
    const { id, level, order } = (entry ?? {}) as Record<string, unknown>;
    const label = `Feature ${index + 1}`;
    if (typeof id !== 'string' || !isHexId(id)) {
      throw new AppError(`${label} has an invalid id`, 400);
    }
    if (!owner.levelled) {
      if (level !== undefined && level !== null) throw new AppError(`A ${owner.label}'s features have no level`, 400);
      return { id, order: parseOrder(order, `${label}: order`) };
    }
    return {
      id,
      level: parseLevel(level, maxLevel, `${label}: level`, owner.minLevel),
      order: parseOrder(order, `${label}: order`)
    };
  });

  const ids = moves.map((move: { id: string }) => move.id);
  if (new Set(ids).size !== ids.length) throw new AppError('A feature appears twice', 400);
  const owned = await Feature.countDocuments({ ...ownerFilter(owner), _id: { $in: ids } });
  if (owned !== ids.length) throw new AppError(`Every feature must be one of this ${owner.label}'s features`, 400);
  // Moved features must stay above the features they improve
  if (owner.levelled) await assertFeatureLevels(owner, moves);

  if (moves.length) {
    const session = await mongoose.startSession();
    try {
      await session.withTransaction(() =>
        Feature.bulkWrite(
          moves.map(({ id, level, order }: { id: string; level?: number; order: number }) => ({
            updateOne: { filter: { _id: id }, update: { $set: { ...(level !== undefined && { level }), order } } }
          })),
          { session }
        )
      );
    } finally {
      await session.endSession();
    }
  }

  const features = await ownerFeatures(owner);

  sendList(res, features);
});
