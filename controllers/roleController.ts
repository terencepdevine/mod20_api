import { Request, Response, NextFunction } from 'express';
import { findSystemId, systemSlugFilter as roleFilter } from '../utils/systemScope';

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
    // The system always comes from the URL, never the request body
    const systemId = await findSystemId(req);
    const newRole = await Role.create({ ...req.body, system: systemId });

    // Add the role to the SystemCharacter's roles array
    const system = await System.findById(systemId, null, { skipPopulation: true });

    if (system && system.character) {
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
    // Images are media library ids, ordered (from drag and drop reordering)
    if (req.body.images && Array.isArray(req.body.images)) {
      // Validate the ordered images structure
      const isValidStructure = req.body.images.every((img: any) =>
        img && typeof img.imageId === 'string' && typeof img.orderby === 'number'
      );

      if (!isValidStructure) {
        return next(new AppError('Invalid images structure. Expected array of {imageId: string, orderby: number}', 400));
      }

      // Ensure we don't exceed 9 images
      if (req.body.images.length > 9) {
        return next(new AppError('Cannot have more than 9 images', 400));
      }

      // Sort by orderby to maintain consistency
      req.body.images = req.body.images.sort((a: any, b: any) => a.orderby - b.orderby);
    }

    // Handle ordered character sheets structure updates (from drag and drop reordering)
    if (req.body.characterSheets && Array.isArray(req.body.characterSheets)) {
      // Validate the ordered character sheets structure
      const isValidStructure = req.body.characterSheets.every((sheet: any) =>
        sheet && typeof sheet.name === 'string' && typeof sheet.fileId === 'string' && typeof sheet.orderby === 'number'
      );

      if (!isValidStructure) {
        return next(new AppError('Invalid character sheets structure. Expected array of {name: string, fileId: string, orderby: number}', 400));
      }

      // Sort by orderby to maintain consistency
      req.body.characterSheets = req.body.characterSheets.sort((a: any, b: any) => a.orderby - b.orderby);
    }

    // Remove system field from updates to preserve existing system association
    const updateData = { ...req.body };
    delete updateData.system;


    const role = await Role.findOneAndUpdate(
      await roleFilter(req),
      updateData,
      { new: true, runValidators: true }
    );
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

