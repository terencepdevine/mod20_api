import { Request, Response, NextFunction } from 'express';
import { Types } from 'mongoose';
import { parsePowerSystemInput, POWER_SYSTEM_DEPENDENTS, RESOURCE_TABLE_RECHARGES, StoredPowerSystem } from '../utils/powerSystemInput';
import { findItemsInUse } from '../utils/systemListRefs';
import { findSystemId } from '../utils/systemScope';
import { toSlug } from '../utils/slug';

const PowerSystem = require('../models/powerSystemModel');
const System = require('../models/systemModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');
import { sendItem, sendDeleted } from '../utils/respond';
import { findList, ORDERED_LIST, parseListQuery, sendListResult } from '../utils/listQuery';
import { routeParam } from '../utils/routeParams';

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

// GET /power-systems, in display order, with ?search=, ?sort= (order, name), ?limit= and ?page=
exports.getAllPowerSystems = catchAsync(async (req: Request, res: Response) => {
  const list = parseListQuery(req.query as Record<string, unknown>, ORDERED_LIST);
  const result = await findList(PowerSystem, { system: await findSystemId(req) }, list, (where) =>
    PowerSystem.find(where).populate(RESOURCE_TABLE_RECHARGES)
  );

  sendListResult(res, result);
});

exports.getPowerSystem = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const powerSystem = await PowerSystem.findOne(powerSystemFilter(await findSystemId(req), routeParam(req, 'powerSystemSlug'))).populate(
    RESOURCE_TABLE_RECHARGES
  );
  if (!powerSystem) return next(notFound());

  sendItem(res, powerSystem);
});

exports.createPowerSystem = catchAsync(async (req: Request, res: Response) => {
  // The game system always comes from the URL, never the request body
  const system = await findSystem(req);
  const changes = await parsePowerSystemInput(req.body, system.id, system.maxLevel);
  await assertNameFree(system.id, changes.name);
  const powerSystem = await PowerSystem.create({ ...changes, system: system.id });
  await powerSystem.populate(RESOURCE_TABLE_RECHARGES);

  sendItem(res, powerSystem, 201);
});

exports.updatePowerSystem = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const system = await findSystem(req);
  const filter = powerSystemFilter(system.id, routeParam(req, 'powerSystemSlug'));
  const stored: StoredPowerSystem | null = await PowerSystem.findOne(
    filter,
    'maxTier labels rules categories components resourceTables multiclassTable'
  ).lean();
  if (!stored) return next(notFound());

  const changes = await parsePowerSystemInput(req.body, system.id, system.maxLevel, stored);
  await assertNameFree(system.id, changes.name, stored._id);

  const powerSystem = await PowerSystem.findOneAndUpdate(filter, { $set: changes }, { returnDocument: 'after', runValidators: true }).populate(
    RESOURCE_TABLE_RECHARGES
  );
  if (!powerSystem) return next(notFound());

  sendItem(res, powerSystem);
});

// Refused while anything belongs to or uses the power system
exports.deletePowerSystem = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const powerSystem = await PowerSystem.findOne(
    powerSystemFilter(await findSystemId(req), routeParam(req, 'powerSystemSlug')),
    '_id name'
  );
  if (!powerSystem) return next(notFound());

  const inUse = await findItemsInUse(POWER_SYSTEM_DEPENDENTS, [powerSystem]);
  if (inUse.length) throw new AppError(`Can't delete a power system that is in use. ${inUse.join('. ')}.`, 400);

  await PowerSystem.deleteOne({ _id: powerSystem._id });

  sendDeleted(res);
});
