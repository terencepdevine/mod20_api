import { Request, Response, NextFunction } from 'express';
import { Types } from 'mongoose';
import { EquipmentKind } from '@mod20/types';
import { EQUIPMENT_KINDS, isEquipmentKind, parseEquipmentInput, ParsedEquipment } from '../utils/equipmentInput';
import { EQUIPMENT_REFERENCES, findItemsInUse } from '../utils/systemListRefs';
import { findSystemId } from '../utils/systemScope';
import { toSlug } from '../utils/slug';

const Equipment = require('../models/equipmentModel');
const System = require('../models/systemModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');

// Equipment routes are nested under /api/v1/systems/:systemSlug/equipment

/**
 * The system from the URL with what item input is checked against (its
 * currencies). 404 when it doesn't exist.
 */
const findSystem = async (req: Request) => {
  const system: { _id: Types.ObjectId; gameplay: { currencies: Array<{ _id: Types.ObjectId }> } } | null =
    await System.findOne({ slug: req.params.systemSlug }, '_id gameplay.currencies', { skipPopulation: true }).lean();
  if (!system) throw new AppError('No system found with that slug', 404);
  return { id: system._id, currencyIds: system.gameplay.currencies.map((currency) => currency._id) };
};

const itemFilter = (systemId: Types.ObjectId, equipmentSlug: string) => ({ system: systemId, slug: equipmentSlug });

/**
 * Throws a 400 when another item of the system already has a name with the
 * same slug (the { slug, system } unique index would refuse it less clearly)
 */
const assertNameFree = async (systemId: Types.ObjectId, name: string | undefined, exceptId?: Types.ObjectId) => {
  if (name === undefined) return;
  const clash = await Equipment.findOne(
    { system: systemId, slug: toSlug(name), ...(exceptId && { _id: { $ne: exceptId } }) },
    'name',
    { skipPopulation: true }
  );
  if (clash) throw new AppError(`This system already has an item named "${clash.name}"`, 400);
};

// The update for parsed input: cleared fields are unset, not stored as null
const toUpdate = ({ data, unset }: ParsedEquipment) => ({
  $set: data,
  ...(unset.length && { $unset: Object.fromEntries(unset.map((field) => [field, ''])) })
});

exports.getAllEquipment = catchAsync(async (req: Request, res: Response) => {
  const { type } = req.query;
  if (type !== undefined && !isEquipmentKind(type)) {
    throw new AppError(`type must be one of ${EQUIPMENT_KINDS.join(', ')}`, 400);
  }
  const equipment = await Equipment.find({
    system: await findSystemId(req),
    ...(type && { type: type as EquipmentKind })
  }).sort('name');

  res.status(200).json({
    status: 'success',
    results: equipment.length,
    data: { equipment }
  });
});

exports.getEquipment = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const item = await Equipment.findOne(itemFilter(await findSystemId(req), req.params.equipmentSlug));
  if (!item) return next(new AppError('No item found with that slug in this system', 404));

  res.status(200).json({
    status: 'success',
    data: { item }
  });
});

exports.createEquipment = catchAsync(async (req: Request, res: Response) => {
  // The system always comes from the URL, never the request body
  const system = await findSystem(req);
  const { data } = await parseEquipmentInput(req.body, system);
  await assertNameFree(system.id, data.name);
  const created = await Equipment.create({ ...data, system: system.id });

  // Re-fetch so the response is the populated EquipmentType shape
  const item = await Equipment.findById(created._id);

  res.status(201).json({
    status: 'success',
    data: { item }
  });
});

exports.updateEquipment = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const system = await findSystem(req);
  const filter = itemFilter(system.id, req.params.equipmentSlug);
  const stored = await Equipment.findOne(filter, '_id type', { skipPopulation: true });
  if (!stored) return next(new AppError('No item found with that slug in this system', 404));

  const parsed = await parseEquipmentInput(req.body, system, { id: stored._id, type: stored.type });
  await assertNameFree(system.id, parsed.data.name, stored._id);

  const item = await Equipment.findOneAndUpdate(filter, toUpdate(parsed), { new: true, runValidators: true });
  if (!item) return next(new AppError('No item found with that slug in this system', 404));

  res.status(200).json({
    status: 'success',
    data: { item }
  });
});

exports.deleteEquipment = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const filter = itemFilter(await findSystemId(req), req.params.equipmentSlug);
  const item = await Equipment.findOne(filter, '_id name', { skipPopulation: true });
  if (!item) return next(new AppError('No item found with that slug in this system', 404));

  // Items other items point at (ammunition, crafts, pack contents) stay
  const inUse = await findItemsInUse(EQUIPMENT_REFERENCES, [item]);
  if (inUse.length) throw new AppError(`Can't delete an item that is in use. ${inUse.join('. ')}.`, 400);

  await Equipment.deleteOne({ _id: item._id });

  res.status(204).json({
    status: 'success',
    data: null
  });
});
