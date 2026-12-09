import { Request, Response, NextFunction } from 'express';

const Feature = require('../models/featureModel');
const Role = require('../models/roleModel');
const System = require('../models/systemModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');

// Routes: /api/v1/systems/:systemSlug/roles/:sectionSlug/features[/:featureId]

const EDITABLE_FIELDS = ['name', 'description', 'level', 'order'] as const;

const pickEditableFields = (body: Record<string, unknown>): Record<string, unknown> => {
  const picked: Record<string, unknown> = {};
  EDITABLE_FIELDS.forEach(field => {
    if (body[field] !== undefined) picked[field] = body[field];
  });
  return picked;
};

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

const checkLevel = (level: unknown, maxLevel: number): void => {
  if (level === undefined) return;
  const value = Number(level);
  if (!Number.isInteger(value) || value < 1 || value > maxLevel) {
    throw new AppError(`Feature level must be a whole number from 1 to ${maxLevel}`, 400);
  }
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

    const featureData = pickEditableFields(req.body);
    checkLevel(featureData.level, system.gameplay?.maxLevel ?? 20);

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
    const updateData = pickEditableFields(req.body);
    if (updateData.level === null || updateData.level === '') {
      return next(new AppError('Role features must have a level', 400));
    }
    checkLevel(updateData.level, system.gameplay?.maxLevel ?? 20);

    const feature = await Feature.findOneAndUpdate(
      roleFeatureFilter(role, req.params.featureId),
      updateData,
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
