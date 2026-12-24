import { Request, Response, NextFunction } from 'express';
import { Types } from 'mongoose';
import { parsePowerSystemInput, POWER_SYSTEM_DEPENDENTS, StoredPowerSystem } from '../utils/powerSystemInput';
import { findItemsInUse } from '../utils/systemListRefs';
import { findSystemId } from '../utils/systemScope';
import { toSlug } from '../utils/slug';

const PowerSystem = require('../models/powerSystemModel');
const System = require('../models/systemModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');

// Power system routes are nested under /api/v1/systems/:systemSlug/power-systems

/**
 * The game system from the URL with its max level (resource table rows have
 * one per level). 404 when it doesn't exist.
 */
const findSystem = async (req: Request): Promise<{ id: Types.ObjectId; maxLevel: number }> => {
  const system: { _id: Types.ObjectId; gameplay: { maxLevel: number } } | null = await System.findOne(
    { slug: req.params.systemSlug },
    '_id gameplay.maxLevel',
    { skipPopulation: true }
  ).lean();
  if (!system) throw new AppError('No system found with that slug', 404);
  return { id: system._id, maxLevel: system.gameplay.maxLevel };
};

const powerSystemFilter = (systemId: Types.ObjectId, slug: string) => ({ system: systemId, slug });
const notFound = () => new AppError('No power system found with that slug in this system', 404);

/**
 * Throws a 400 when another power system of the game system already has a
 * name with the same slug
 */
const assertNameFree = async (systemId: Types.ObjectId, name: string | undefined, exceptId?: Types.ObjectId) => {
  if (name === undefined) return;
  const clash = await PowerSystem.findOne(
    { system: systemId, slug: toSlug(name), ...(exceptId && { _id: { $ne: exceptId } }) },
    'name'
  );
  if (clash) throw new AppError(`This system already has a power system named "${clash.name}"`, 400);
};

// GET /power-systems, in display order
exports.getAllPowerSystems = catchAsync(async (req: Request, res: Response) => {
  const powerSystems = await PowerSystem.find({ system: await findSystemId(req) }).sort({ order: 1, name: 1 });

  res.status(200).json({
    status: 'success',
    results: powerSystems.length,
    data: { powerSystems }
  });
});

exports.getPowerSystem = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const powerSystem = await PowerSystem.findOne(powerSystemFilter(await findSystemId(req), req.params.powerSystemSlug));
  if (!powerSystem) return next(notFound());

  res.status(200).json({ status: 'success', data: { powerSystem } });
});

exports.createPowerSystem = catchAsync(async (req: Request, res: Response) => {
  // The game system always comes from the URL, never the request body
  const system = await findSystem(req);
  const changes = await parsePowerSystemInput(req.body, system.maxLevel);
  await assertNameFree(system.id, changes.name);
  const powerSystem = await PowerSystem.create({ ...changes, system: system.id });

  res.status(201).json({ status: 'success', data: { powerSystem } });
});

exports.updatePowerSystem = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const system = await findSystem(req);
  const filter = powerSystemFilter(system.id, req.params.powerSystemSlug);
  const stored: StoredPowerSystem | null = await PowerSystem.findOne(
    filter,
    'maxTier labels rules categories components resourceTables multiclassTable'
  ).lean();
  if (!stored) return next(notFound());

  const changes = await parsePowerSystemInput(req.body, system.maxLevel, stored);
  await assertNameFree(system.id, changes.name, stored._id);

  const powerSystem = await PowerSystem.findOneAndUpdate(filter, { $set: changes }, { new: true, runValidators: true });
  if (!powerSystem) return next(notFound());

  res.status(200).json({ status: 'success', data: { powerSystem } });
});

// Refused while anything belongs to or uses the power system
exports.deletePowerSystem = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const powerSystem = await PowerSystem.findOne(
    powerSystemFilter(await findSystemId(req), req.params.powerSystemSlug),
    '_id name'
  );
  if (!powerSystem) return next(notFound());

  const inUse = await findItemsInUse(POWER_SYSTEM_DEPENDENTS, [powerSystem]);
  if (inUse.length) throw new AppError(`Can't delete a power system that is in use. ${inUse.join('. ')}.`, 400);

  await PowerSystem.deleteOne({ _id: powerSystem._id });

  res.status(204).json({ status: 'success', data: null });
});
