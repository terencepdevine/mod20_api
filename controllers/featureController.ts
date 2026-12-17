import { Request, Response, NextFunction } from 'express';
import mongoose, { Types } from 'mongoose';
import { FeatureChanges, parseFeatureInput, parseLevel, parseOrder } from '../utils/featureInput';

const Feature = require('../models/featureModel');
const Role = require('../models/roleModel');
const System = require('../models/systemModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');

// Routes: /api/v1/systems/:systemSlug/roles/:sectionSlug/features[/:featureId]


/**
 * Resolve the system and role from the URL. Role slugs are only unique
 * within a system, so the role is always looked up inside its system.
 */
const findSystemAndRole = async (req: Request) => {
  const { systemSlug, sectionSlug } = req.params;

  const system = await System.findOne({ slug: systemSlug }, null, { skipPopulation: true });
  if (!system) throw new AppError('No system found with that slug', 404);

  const role = await Role.findOne({ slug: sectionSlug, system: system._id });
  if (!role) throw new AppError('No role found with that slug in this system', 404);

  return { system, role };
};

const roleFeatureFilter = (role: { _id: unknown }, featureId?: string) => ({
  ...(featureId ? { _id: featureId } : {}),
  entity: role._id,
  entityType: 'Role'
});

// What parseFeatureInput checks a role's features against
const featureContext = (
  system: { _id: Types.ObjectId; gameplay: { maxLevel: number } },
  role: { columns: Array<{ _id: Types.ObjectId }> }
) => ({
  systemId: system._id,
  maxLevel: system.gameplay.maxLevel,
  columnIds: role.columns.map((column) => column._id.toString())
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
 * Throws a 400 unless, with the given changes applied to the role's features:
 * - every feature that improves another improves one of the role's own
 *   features at a lower level (so improvements can't form a cycle)
 * - every choice option's minimum level is at least its feature's level
 */
const assertFeatureLevels = async (role: { _id: Types.ObjectId }, changes: FeatureChange[]) => {
  const stored: Array<{
    _id: Types.ObjectId;
    name: string;
    level: number;
    improves?: Types.ObjectId;
    choices?: ChoiceLevels[];
  }> = await Feature.find(roleFeatureFilter(role), 'name level improves choices.name choices.options', {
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
      throw new AppError(`"${feature.name}" can only improve another of this role's features`, 400);
    }
    if (improved.level >= feature.level) {
      throw new AppError(
        `"${feature.name}" (level ${feature.level}) must be at a higher level than "${improved.name}" (level ${improved.level}), the feature it improves`,
        400
      );
    }
  }
};

exports.getFeaturesForRole = catchAsync(
  async (req: Request, res: Response) => {
    const { role } = await findSystemAndRole(req);

    const features = await Feature.find(roleFeatureFilter(role)).sort({ level: 1, order: 1 });

    res.status(200).json({
      status: 'success',
      results: features.length,
      data: { features }
    });
  }
);

exports.getFeature = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const { role } = await findSystemAndRole(req);

    const feature = await Feature.findOne(roleFeatureFilter(role, req.params.featureId));
    if (!feature) return next(new AppError('No feature found with that ID for this role', 404));

    res.status(200).json({
      status: 'success',
      data: { feature }
    });
  }
);

exports.createFeature = catchAsync(
  async (req: Request, res: Response) => {
    const { system, role } = await findSystemAndRole(req);

    const changes = await parseFeatureInput(req.body, featureContext(system, role), { partial: false });
    const featureData = changes.$set;
    await assertFeatureLevels(role, [levelChange(NEW_FEATURE, changes)]);

    // A new feature goes last in its level unless the request orders it
    if (featureData.order === undefined) {
      const last = await Feature.findOne(
        { ...roleFeatureFilter(role), level: featureData.level },
        'order'
      ).sort({ order: -1 });
      featureData.order = last ? (last.order ?? 0) + 1 : 0;
    }

    const created = await Feature.create({
      ...featureData,
      entity: role._id,
      entityType: 'Role',
      system: system._id
    });
    // Re-fetch so the response is the populated FeatureType shape
    const feature = await Feature.findById(created._id);

    res.status(201).json({
      status: 'success',
      data: { feature }
    });
  }
);

exports.updateFeature = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const { system, role } = await findSystemAndRole(req);

    // Ownership fields (entity, entityType, system) can never be changed
    const changes = await parseFeatureInput(req.body, featureContext(system, role), { partial: true });
    // A new level, improves link or choices must keep every improvement above
    // the feature it improves, and choice options at or above their feature
    const { level, improves, choices } = changes.$set;
    if (level !== undefined || improves !== undefined || choices !== undefined) {
      if (!(await Feature.exists(roleFeatureFilter(role, req.params.featureId)))) {
        return next(new AppError('No feature found with that ID for this role', 404));
      }
      await assertFeatureLevels(role, [levelChange(req.params.featureId, changes)]);
    }

    const feature = await Feature.findOneAndUpdate(
      roleFeatureFilter(role, req.params.featureId),
      Object.keys(changes.$unset).length ? changes : { $set: changes.$set },
      { new: true, runValidators: true }
    );
    if (!feature) return next(new AppError('No feature found with that ID for this role', 404));

    res.status(200).json({
      status: 'success',
      data: { feature }
    });
  }
);

exports.deleteFeature = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const { role } = await findSystemAndRole(req);

    const feature = await Feature.findOneAndDelete(roleFeatureFilter(role, req.params.featureId), {
      skipPopulation: true
    });
    if (!feature) return next(new AppError('No feature found with that ID for this role', 404));
    // Features that improved it no longer improve anything
    await Feature.updateMany({ improves: feature._id }, { $unset: { improves: '' } });

    res.status(204).json({
      status: 'success',
      data: null
    });
  }
);

/**
 * PATCH /systems/:systemSlug/roles/:sectionSlug/features/order
 * Body: [{ id, level, order }] (FeatureOrderInput). Moves and reorders
 * features of this role in one transaction, e.g. after a drag within a level.
 * Features left out keep their level and order.
 */
exports.reorderFeatures = catchAsync(
  async (req: Request, res: Response) => {
    const { system, role } = await findSystemAndRole(req);
    const maxLevel = system.gameplay.maxLevel;

    if (!Array.isArray(req.body)) {
      throw new AppError('Expected a list of { id, level, order }', 400);
    }
    const moves = req.body.map((entry: unknown, index: number) => {
      const { id, level, order } = (entry ?? {}) as Record<string, unknown>;
      const label = `Feature ${index + 1}`;
      if (typeof id !== 'string' || !Types.ObjectId.isValid(id)) {
        throw new AppError(`${label} has an invalid id`, 400);
      }
      return {
        id,
        level: parseLevel(level, maxLevel, `${label}: level`),
        order: parseOrder(order, `${label}: order`)
      };
    });

    const ids = moves.map((move: { id: string }) => move.id);
    if (new Set(ids).size !== ids.length) throw new AppError('A feature appears twice', 400);
    const owned = await Feature.countDocuments({ ...roleFeatureFilter(role), _id: { $in: ids } });
    if (owned !== ids.length) throw new AppError("Every feature must be one of this role's features", 400);
    // Moved features must stay above the features they improve
    await assertFeatureLevels(role, moves);

    if (moves.length) {
      const session = await mongoose.startSession();
      try {
        await session.withTransaction(() =>
          Feature.bulkWrite(
            moves.map(({ id, level, order }: { id: string; level: number; order: number }) => ({
              updateOne: { filter: { _id: id }, update: { $set: { level, order } } }
            })),
            { session }
          )
        );
      } finally {
        await session.endSession();
      }
    }

    const features = await Feature.find(roleFeatureFilter(role)).sort({ level: 1, order: 1 });

    res.status(200).json({
      status: 'success',
      results: features.length,
      data: { features }
    });
  }
);
