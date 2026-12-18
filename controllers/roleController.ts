import { Request, Response, NextFunction } from 'express';
import { Types } from 'mongoose';
import { findSystemId, systemSlugFilter as roleFilter } from '../utils/systemScope';
import { parseRoleInput } from '../utils/roleInput';

const Role = require('../models/roleModel');
const Feature = require('../models/featureModel');
const Subrole = require('../models/subroleModel');
const System = require('../models/systemModel');
const SystemCharacter = require('../models/systemCharacterModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');

// Role routes are nested under /api/v1/systems/:systemSlug/roles

/**
 * Throws a 400 naming them if any of the role's subroles has features below
 * subroleLevel (subrole features start at the level the subrole is chosen)
 */
const assertSubroleFeaturesFrom = async (roleId: Types.ObjectId, subroleLevel: number) => {
  const subroles: Array<{ _id: Types.ObjectId; name: string }> = await Subrole.find({ role: roleId }, 'name', {
    skipPopulation: true
  }).lean();
  if (!subroles.length) return;

  const below: Array<{ name: string; level: number; entity: Types.ObjectId }> = await Feature.find(
    { entityType: 'Subrole', entity: { $in: subroles.map((subrole) => subrole._id) }, level: { $lt: subroleLevel } },
    'name level entity',
    { skipPopulation: true }
  )
    .sort({ level: 1, order: 1 })
    .lean();
  if (!below.length) return;

  const subroleName = (id: Types.ObjectId) => subroles.find((subrole) => subrole._id.equals(id))?.name;
  throw new AppError(
    `Can't choose the subrole at level ${subroleLevel}: these subrole features come earlier. ${below
      .map((feature) => `${subroleName(feature.entity)}: "${feature.name}" (level ${feature.level})`)
      .join('; ')}.`,
    400
  );
};

exports.getAllRoles = catchAsync(
  async (req: Request, res: Response) => {
    const roles = await Role.find({ system: await findSystemId(req) }).sort('name');

    res.status(200).json({
      status: 'success',
      results: roles.length,
      data: roles
    });
  }
);

exports.getRole = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const role = await Role.findOne(
      await roleFilter(req),
      null,
      { populateFeatures: true } // Enable feature population for single role query
    );
    if (!role) return next(new AppError('No Role found with that Slug', 404));

    // Levels where a subrole gains a feature shown in the class table
    // ("Fighter Subclass feature")
    const subroleFeatureLevels: number[] = await Feature.distinct('level', {
      entityType: 'Subrole',
      entity: { $in: role.subroles.map((subrole: { _id: Types.ObjectId }) => subrole._id) },
      showInTable: true
    });

    res.status(200).json({
      status: 'success',
      data: {
        role: { ...role.toJSON(), subroleFeatureLevels: subroleFeatureLevels.sort((a, b) => a - b) }
      }
    });
  }
);

exports.createRole = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    // The system always comes from the URL, never the request body. Looked up
    // once: its id scopes the role, its character lists the role, its max
    // level sizes the class table columns.
    const system = await System.findOne(
      { slug: req.params.systemSlug },
      '_id character gameplay.maxLevel gameplay.units',
      { skipPopulation: true }
    );
    if (!system) return next(new AppError('No system found with that slug', 404));

    const data = await parseRoleInput(req.body, system._id, {
      partial: false,
      maxLevel: system.gameplay.maxLevel,
      distanceUnit: system.gameplay.units.distance.abbreviation
    });
    // No starting equipment (null) stores nothing
    const { startingEquipment, ...fields } = data;
    const newRole = await Role.create({
      ...fields,
      ...(startingEquipment && { startingEquipment }),
      system: system._id
    });

    // Add the role to the SystemCharacter's roles array
    if (system.character) {
      await SystemCharacter.findByIdAndUpdate(
        system.character,
        { $addToSet: { roles: newRole._id } },
        { new: true }
      );
    }

    // Re-fetch so the response is the populated RoleType shape
    const populatedRole = await Role.findById(newRole._id);

    res.status(201).json({
      status: 'success',
      data: {
        role: populatedRole
      }
    });
  }
);

exports.updateRole = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    // The system's max level sizes the class table columns; the role's stored
    // columns are the ones a request can keep by id (or remove, if unused)
    const system = await System.findOne(
      { slug: req.params.systemSlug },
      '_id gameplay.maxLevel gameplay.units',
      { skipPopulation: true }
    );
    if (!system) return next(new AppError('No system found with that slug', 404));
    const filter = { slug: req.params.sectionSlug, system: system._id };
    const stored: {
      _id: Types.ObjectId;
      columns: Array<{ _id: Types.ObjectId; name: string }>;
      startingEquipment?: { options: Array<{ _id: Types.ObjectId }> };
    } | null = await Role.findOne(filter, 'columns startingEquipment.options._id', { skipPopulation: true }).lean();
    if (!stored) return next(new AppError('No Role found with that slug', 404));

    const data = await parseRoleInput(req.body, system._id, {
      partial: true,
      maxLevel: system.gameplay.maxLevel,
      distanceUnit: system.gameplay.units.distance.abbreviation,
      stored: {
        id: stored._id,
        columns: stored.columns.map((column) => ({ id: column._id.toString(), name: column.name })),
        startingEquipmentOptionIds: stored.startingEquipment?.options.map((option) => option._id.toString()) ?? []
      }
    });

    if (data.subroleLevel !== undefined) await assertSubroleFeaturesFrom(stored._id, data.subroleLevel);

    // Removed starting equipment is unset, not stored as null
    const { startingEquipment, ...fields } = data;
    const update =
      startingEquipment === null
        ? { $set: fields, $unset: { startingEquipment: '' } }
        : { $set: { ...fields, ...(startingEquipment && { startingEquipment }) } };
    const role = await Role.findOneAndUpdate(filter, update, { new: true, runValidators: true });
    if (!role) return next(new AppError('No Role found with that slug', 404));

    res.status(200).json({
      status: 'success',
      data: {
        role: role
      }
    });
  }
);

exports.deleteRole = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const role = await Role.findOneAndDelete(await roleFilter(req));
    if (!role) return next(new AppError('No Role found with that slug', 404));

    // Its features, its subroles and their features
    const subroleIds = await Subrole.distinct('_id', { role: role._id });
    await Promise.all([
      Feature.deleteMany({ entity: role._id, entityType: 'Role' }),
      Feature.deleteMany({ entity: { $in: subroleIds }, entityType: 'Subrole' }),
      Subrole.deleteMany({ role: role._id })
    ]);

    // Remove the role from the SystemCharacter's roles array
    const system = await System.findById(role.system, null, { skipPopulation: true });
    if (system && system.character) {
      await SystemCharacter.findByIdAndUpdate(
        system.character,
        { $pull: { roles: role._id } }
      );
    }

    res.status(204).json({
      status: 'success',
      data: null
    });
  }
);

