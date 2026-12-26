import { Request, Response, NextFunction } from 'express';
import { Types } from 'mongoose';
import { EquipmentKind } from '@mod20/types';
import { EQUIPMENT_KINDS, isEquipmentKind, parseEquipmentInput, ParsedEquipment } from '../utils/equipmentInput';
import { EQUIPMENT_REFERENCES, findItemsInUse } from '../utils/systemListRefs';
import { findSystemId } from '../utils/systemScope';

const Equipment = require('../models/equipmentModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');
import { sendItem, sendDeleted } from '../utils/respond';
import { findList, firstImageId, ListOptions, parseListQuery, queryText, sendListResult } from '../utils/listQuery';
import { routeParam } from '../utils/routeParams';
import { assertNameFree, findSystem } from '../utils/parse';

// Equipment routes are nested under /api/v1/systems/:systemSlug/equipment

/**
 * The system from the URL with what item input is checked against (its
 * currencies). 404 when it doesn't exist.
 */
const systemContext = async (req: Request) => {
  const system = await findSystem<{ _id: Types.ObjectId; gameplay: { currencies: Array<{ _id: Types.ObjectId }> } }>(
    req,
    '_id gameplay.currencies'
  );
  return { id: system._id, currencyIds: system.gameplay.currencies.map((currency) => currency._id) };
};

const itemFilter = (systemId: Types.ObjectId, equipmentSlug: string) => ({ system: systemId, slug: equipmentSlug });

// The update for parsed input: cleared fields are unset, not stored as null
const toUpdate = ({ data, unset }: ParsedEquipment) => ({
  $set: data,
  ...(unset.length && { $unset: Object.fromEntries(unset.map((field) => [field, ''])) })
});

const EQUIPMENT_LIST: ListOptions = {
  sortFields: { name: 'name', type: 'type', weight: 'weight' },
  defaultSort: { name: 1 }
};

// The type details a row shows (EquipmentListSummary)
const ROW_FIELDS = [
  'name slug type cost weight images',
  'weapon.category weapon.kind weapon.damage weapon.properties weapon.mastery',
  'armor',
  'tool.ability',
  'gear.category'
].join(' ');

interface StoredItemRow {
  _id: Types.ObjectId;
  images: Array<{ imageId: string; orderby: number }>;
  [field: string]: unknown;
}

/**
 * GET /equipment: summaries (EquipmentListSummary), by name. ?type= narrows
 * to one type, beside ?search=, ?sort=, ?limit= and ?page=.
 */
exports.getAllEquipment = catchAsync(async (req: Request, res: Response) => {
  const query = req.query as Record<string, unknown>;
  const list = parseListQuery(query, EQUIPMENT_LIST);
  const type = queryText(query, 'type');
  if (type !== undefined && !isEquipmentKind(type)) {
    throw new AppError(`type must be one of ${EQUIPMENT_KINDS.join(', ')}`, 400);
  }
  const filter = { system: await findSystemId(req), ...(type && { type: type as EquipmentKind }) };

  const named = { select: 'name', options: { skipPopulation: true } };
  const result = await findList<StoredItemRow>(Equipment, filter, list, (where) =>
    Equipment.find(where, ROW_FIELDS, { skipPopulation: true })
      .populate({
        path: 'weapon.category weapon.damage.damageType weapon.properties.property weapon.mastery armor.category gear.category',
        ...named
      })
      .populate({
        path: 'tool.ability armor.armorClass.ability.ability armor.requirement.ability',
        select: 'name abbr',
        options: { skipPopulation: true }
      })
      .populate({ path: 'armor.disadvantageSkill', ...named })
      .populate({ path: 'weapon.properties.ammunition', select: 'name slug type', options: { skipPopulation: true } })
      .lean()
  );
  const records = result.records.map(({ images, ...item }) => ({ ...item, imageId: firstImageId(images) }));

  sendListResult(res, { ...result, records });
});

exports.getEquipment = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const item = await Equipment.findOne(itemFilter(await findSystemId(req), routeParam(req, 'equipmentSlug')));
  if (!item) return next(new AppError('No item found with that slug in this system', 404));

  sendItem(res, item);
});

exports.createEquipment = catchAsync(async (req: Request, res: Response) => {
  // The system always comes from the URL, never the request body
  const system = await systemContext(req);
  const { data } = await parseEquipmentInput(req.body, system);
  await assertNameFree(Equipment, { system: system.id }, data.name, 'an item');
  const created = await Equipment.create({ ...data, system: system.id });

  // Re-fetch so the response is the populated EquipmentType shape
  const item = await Equipment.findById(created._id);

  sendItem(res, item, 201);
});

exports.updateEquipment = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const system = await systemContext(req);
  const filter = itemFilter(system.id, routeParam(req, 'equipmentSlug'));
  const stored = await Equipment.findOne(filter, '_id type', { skipPopulation: true });
  if (!stored) return next(new AppError('No item found with that slug in this system', 404));

  const parsed = await parseEquipmentInput(req.body, system, { id: stored._id, type: stored.type });
  await assertNameFree(Equipment, { system: system.id }, parsed.data.name, 'an item', stored._id);

  const item = await Equipment.findOneAndUpdate(filter, toUpdate(parsed), { returnDocument: 'after', runValidators: true });
  if (!item) return next(new AppError('No item found with that slug in this system', 404));

  sendItem(res, item);
});

exports.deleteEquipment = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const filter = itemFilter(await findSystemId(req), routeParam(req, 'equipmentSlug'));
  const item = await Equipment.findOne(filter, '_id name', { skipPopulation: true });
  if (!item) return next(new AppError('No item found with that slug in this system', 404));

  // Items other items point at (ammunition, crafts, pack contents) stay
  const inUse = await findItemsInUse(EQUIPMENT_REFERENCES, [item]);
  if (inUse.length) throw new AppError(`Can't delete an item that is in use. ${inUse.join('. ')}.`, 400);

  await Equipment.deleteOne({ _id: item._id });

  sendDeleted(res);
});
