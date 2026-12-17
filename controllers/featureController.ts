import { Request, Response, NextFunction } from 'express';
import mongoose, { Types } from 'mongoose';
import { hasRichText } from '../utils/richText';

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

/**
 * A role feature's level: a whole number from 1 to the system's max level.
 * Create, update and reorder all use this check.
 */
const parseLevel = (level: unknown, maxLevel: number, label = 'Feature level'): number => {
  if (level === undefined || level === null || level === '') {
    throw new AppError('Role features must have a level', 400);
  }
  if (!Number.isInteger(level) || (level as number) < 1 || (level as number) > maxLevel) {
    throw new AppError(`${label} must be a whole number from 1 to ${maxLevel}`, 400);
  }
  return level as number;
};

const parseOrder = (order: unknown, label = 'Feature order'): number => {
  if (!Number.isInteger(order) || (order as number) < 0) {
    throw new AppError(`${label} must be a whole number of 0 or more`, 400);
  }
  return order as number;
};

interface FeatureChanges {
  $set: { name?: string; description?: string; level?: number; order?: number };
  $unset: { description?: '' };
}

/**
 * Validates a feature create or update body: only name, description, level
 * and order are read (entity, entityType and system come from the URL). A
 * create needs a name and a level. A description must be rich text; an empty
 * editor ("<p></p>") or null clears it. Name length is checked by the model.
 */
const parseFeatureInput = (body: unknown, maxLevel: number, { partial }: { partial: boolean }): FeatureChanges => {
  const input = (body ?? {}) as Record<string, unknown>;
  const changes: FeatureChanges = { $set: {}, $unset: {} };

  if (input.name !== undefined) {
    if (typeof input.name !== 'string') throw new AppError('name must be text', 400);
    changes.$set.name = input.name;
  } else if (!partial) {
    throw new AppError('Feature name is required', 400);
  }

  if (input.description !== undefined) {
    const { description } = input;
    if (description !== null && typeof description !== 'string') {
      throw new AppError('description must be text', 400);
    }
    if (hasRichText(description)) changes.$set.description = (description as string).trim();
    else changes.$unset.description = '';
  }

  if (input.level !== undefined || !partial) changes.$set.level = parseLevel(input.level, maxLevel);
  if (input.order !== undefined) changes.$set.order = parseOrder(input.order);

  return changes;
};

const roleFeatureFilter = (role: { _id: unknown }, featureId?: string) => ({
  ...(featureId ? { _id: featureId } : {}),
  entity: role._id,
  entityType: 'Role'
});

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

    const { $set: featureData } = parseFeatureInput(req.body, system.gameplay.maxLevel, { partial: false });

    // A new feature goes last in its level unless the request orders it
    if (featureData.order === undefined) {
      const last = await Feature.findOne(
        { ...roleFeatureFilter(role), level: featureData.level },
        'order'
      ).sort({ order: -1 });
      featureData.order = last ? (last.order ?? 0) + 1 : 0;
    }

    const feature = await Feature.create({
      ...featureData,
      entity: role._id,
      entityType: 'Role',
      system: system._id
    });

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
    const changes = parseFeatureInput(req.body, system.gameplay.maxLevel, { partial: true });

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

    const feature = await Feature.findOneAndDelete(roleFeatureFilter(role, req.params.featureId));
    if (!feature) return next(new AppError('No feature found with that ID for this role', 404));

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
