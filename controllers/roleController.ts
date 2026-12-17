import { Request, Response, NextFunction } from 'express';
import { Types } from 'mongoose';
import { findSystemId, systemSlugFilter as roleFilter } from '../utils/systemScope';
import { parseRoleInput } from '../utils/roleInput';

const Role = require('../models/roleModel');
const Feature = require('../models/featureModel');
const System = require('../models/systemModel');
const SystemCharacter = require('../models/systemCharacterModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');

// Role routes are nested under /api/v1/systems/:systemSlug/roles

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

    res.status(200).json({
      status: 'success',
      data: {
        role: role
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
      '_id character gameplay.maxLevel',
      { skipPopulation: true }
    );
    if (!system) return next(new AppError('No system found with that slug', 404));

    const data = await parseRoleInput(req.body, system._id, {
      partial: false,
      maxLevel: system.gameplay.maxLevel
    });
    const newRole = await Role.create({ ...data, system: system._id });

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
      '_id gameplay.maxLevel',
      { skipPopulation: true }
    );
    if (!system) return next(new AppError('No system found with that slug', 404));
    const filter = { slug: req.params.sectionSlug, system: system._id };
    const stored: { _id: Types.ObjectId; columns: Array<{ _id: Types.ObjectId; name: string }> } | null =
      await Role.findOne(filter, 'columns', { skipPopulation: true }).lean();
    if (!stored) return next(new AppError('No Role found with that slug', 404));

    const data = await parseRoleInput(req.body, system._id, {
      partial: true,
      maxLevel: system.gameplay.maxLevel,
      stored: {
        id: stored._id,
        columns: stored.columns.map((column) => ({ id: column._id.toString(), name: column.name }))
      }
    });

    const role = await Role.findOneAndUpdate(filter, data, { new: true, runValidators: true });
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

    await Feature.deleteMany({ entity: role._id, entityType: 'Role' });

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

