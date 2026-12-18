import { Request, Response, NextFunction } from 'express';
import { Types } from 'mongoose';
import { parseSubroleInput } from '../utils/subroleInput';
import { toSlug } from '../utils/slug';

const Subrole = require('../models/subroleModel');
const Role = require('../models/roleModel');
const Feature = require('../models/featureModel');
const System = require('../models/systemModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');

// Subrole routes are nested under /api/v1/systems/:systemSlug/roles/:sectionSlug/subroles

/**
 * The role from the URL, looked up inside its system (role slugs are only
 * unique within a system). 404 when the system or role doesn't exist.
 */
const findRole = async (req: Request) => {
  const system = await System.findOne({ slug: req.params.systemSlug }, '_id', { skipPopulation: true });
  if (!system) throw new AppError('No system found with that slug', 404);

  const role = await Role.findOne({ slug: req.params.sectionSlug, system: system._id }, '_id name system', {
    skipPopulation: true
  });
  if (!role) throw new AppError('No role found with that slug in this system', 404);
  return role;
};

const subroleFilter = (role: { _id: unknown }, subroleSlug: string) => ({
  role: role._id,
  slug: subroleSlug
});

/**
 * Throws a 400 when another subrole of the role already has a name with the
 * same slug (the { role, slug } unique index would refuse it less clearly)
 */
const assertNameFree = async (
  role: { _id: Types.ObjectId; name: string },
  name: string | undefined,
  exceptId?: Types.ObjectId
) => {
  if (name === undefined) return;
  const clash = await Subrole.findOne(
    { role: role._id, slug: toSlug(name), ...(exceptId && { _id: { $ne: exceptId } }) },
    'name',
    { skipPopulation: true }
  );
  if (clash) throw new AppError(`"${role.name}" already has a subrole named "${clash.name}"`, 400);
};

exports.getSubroles = catchAsync(async (req: Request, res: Response) => {
  const role = await findRole(req);
  const subroles = await Subrole.find({ role: role._id }).sort('name');

  res.status(200).json({
    status: 'success',
    results: subroles.length,
    data: { subroles }
  });
});

exports.getSubrole = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const role = await findRole(req);
  const subrole = await Subrole.findOne(subroleFilter(role, req.params.subroleSlug), null, {
    populateFeatures: true
  });
  if (!subrole) return next(new AppError('No subrole found with that slug for this role', 404));

  res.status(200).json({
    status: 'success',
    data: { subrole }
  });
});

exports.createSubrole = catchAsync(async (req: Request, res: Response) => {
  // The role and system always come from the URL, never the request body
  const role = await findRole(req);
  const data = await parseSubroleInput(req.body, role.system, { partial: false });
  await assertNameFree(role, data.name);
  const created = await Subrole.create({ ...data, role: role._id, system: role.system });

  // Re-fetch so the response is the populated SubroleType shape
  const subrole = await Subrole.findById(created._id);

  res.status(201).json({
    status: 'success',
    data: { subrole }
  });
});

exports.updateSubrole = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const role = await findRole(req);
  const data = await parseSubroleInput(req.body, role.system, { partial: true });
  if (data.name !== undefined) {
    const stored = await Subrole.findOne(subroleFilter(role, req.params.subroleSlug), '_id', {
      skipPopulation: true
    });
    if (!stored) return next(new AppError('No subrole found with that slug for this role', 404));
    await assertNameFree(role, data.name, stored._id);
  }

  const subrole = await Subrole.findOneAndUpdate(subroleFilter(role, req.params.subroleSlug), data, {
    new: true,
    runValidators: true
  });
  if (!subrole) return next(new AppError('No subrole found with that slug for this role', 404));

  res.status(200).json({
    status: 'success',
    data: { subrole }
  });
});

exports.deleteSubrole = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const role = await findRole(req);
  const subrole = await Subrole.findOneAndDelete(subroleFilter(role, req.params.subroleSlug), {
    skipPopulation: true
  });
  if (!subrole) return next(new AppError('No subrole found with that slug for this role', 404));

  await Feature.deleteMany({ entity: subrole._id, entityType: 'Subrole' });

  res.status(204).json({
    status: 'success',
    data: null
  });
});
