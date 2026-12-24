import { Request, Response, NextFunction } from 'express';
import { Types } from 'mongoose';
import { parsePowerInput, PowerChanges, PowerSystemContext, StoredPower } from '../utils/powerInput';
import { findSystemId } from '../utils/systemScope';
import { toSlug } from '../utils/slug';
import { isHexId } from '../utils/objectId';
import { findItemsInUse } from '../utils/systemListRefs';
import { powerGrantReferences } from '../utils/powerGrantRefs';

const Power = require('../models/powerModel');
const PowerSystem = require('../models/powerSystemModel');
const Role = require('../models/roleModel');
const Subrole = require('../models/subroleModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');

// Power routes are nested under /api/v1/systems/:systemSlug/powers

const powerFilter = (systemId: Types.ObjectId, powerSlug: string) => ({ system: systemId, slug: powerSlug });
const notFound = () => new AppError('No power found with that slug in this system', 404);

const POWER_SYSTEM_FIELDS = 'name labels rules maxTier categories components resourceTables.kind';

/** A power system of the game system, as parsePowerInput checks against it */
const findPowerSystem = async (systemId: Types.ObjectId, id: unknown): Promise<PowerSystemContext> => {
  const powerSystem =
    typeof id === 'string' && Types.ObjectId.isValid(id)
      ? await PowerSystem.findOne({ _id: id, system: systemId }, POWER_SYSTEM_FIELDS).lean()
      : null;
  if (!powerSystem) throw new AppError("A power must have a powerSystem: one of this system's power systems", 400);
  return powerSystem;
};

/**
 * Throws a 400 when another power of the game system already has a name
 * with the same slug
 */
const assertNameFree = async (systemId: Types.ObjectId, name: unknown, exceptId?: Types.ObjectId) => {
  if (typeof name !== 'string') return;
  const clash = await Power.findOne(
    { system: systemId, slug: toSlug(name), ...(exceptId && { _id: { $ne: exceptId } }) },
    'name',
    { skipPopulation: true }
  );
  if (clash) throw new AppError(`This system already has a power named "${clash.name}"`, 400);
};

// A Mongo update for parsed input; $unset only when something is cleared
const toUpdate = ({ $set, $unset }: PowerChanges) => ({ $set, ...(Object.keys($unset).length && { $unset }) });

/** An id, or the id of the system's document with that slug; 400 when neither */
const resolveId = async (
  Model: { findOne: (filter: object, fields: string, options: object) => { lean: () => Promise<unknown> } },
  systemId: Types.ObjectId,
  value: string,
  label: string
): Promise<Types.ObjectId> => {
  if (isHexId(value)) return new Types.ObjectId(value);
  const found = (await Model.findOne({ system: systemId, slug: value }, '_id', { skipPopulation: true }).lean()) as {
    _id: Types.ObjectId;
  } | null;
  if (!found) throw new AppError(`No ${label} "${value}" in this system`, 400);
  return found._id;
};

const booleanQuery = (value: unknown, label: string): boolean => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new AppError(`${label} must be true or false`, 400);
};

/**
 * GET /powers, by tier then name. Filters: ?powerSystem= (slug or id),
 * ?tier=, ?category= (id), ?role= (slug or id), ?subrole= (slug or id),
 * ?ritual= and ?concentration= (true or false).
 */
exports.getAllPowers = catchAsync(async (req: Request, res: Response) => {
  const systemId = await findSystemId(req);
  const { powerSystem, tier, category, role, subrole, ritual, concentration } = req.query;
  const filter: Record<string, unknown> = { system: systemId };
  const asText = (value: unknown, label: string) => {
    if (typeof value !== 'string' || !value) throw new AppError(`${label} must be a single value`, 400);
    return value;
  };

  if (powerSystem !== undefined) filter.powerSystem = await resolveId(PowerSystem, systemId, asText(powerSystem, 'powerSystem'), 'power system');
  if (tier !== undefined) {
    const value = Number(tier);
    if (!Number.isInteger(value) || value < 0) throw new AppError('tier must be a whole number', 400);
    filter.tier = value;
  }
  if (category !== undefined) {
    const value = asText(category, 'category');
    if (!isHexId(value)) throw new AppError('category must be a category id', 400);
    filter.category = value;
  }
  if (role !== undefined) filter.roles = await resolveId(Role, systemId, asText(role, 'role'), 'role');
  if (subrole !== undefined) {
    const value = asText(subrole, 'subrole');
    if (isHexId(value)) {
      filter.subroles = value;
    } else {
      // Subrole slugs are unique per role, so a slug must name one subrole
      const found: Array<{ _id: Types.ObjectId }> = await Subrole.find({ system: systemId, slug: value }, '_id', {
        skipPopulation: true
      }).lean();
      if (found.length !== 1) throw new AppError(found.length ? `More than one subrole is "${value}"; use its id` : `No subrole "${value}" in this system`, 400);
      filter.subroles = found[0]._id;
    }
  }
  if (ritual !== undefined) filter.ritual = booleanQuery(ritual, 'ritual');
  if (concentration !== undefined) filter['duration.concentration'] = booleanQuery(concentration, 'concentration');

  const powers = await Power.find(filter).sort({ tier: 1, name: 1 });

  res.status(200).json({
    status: 'success',
    results: powers.length,
    data: { powers }
  });
});

exports.getPower = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const power = await Power.findOne(powerFilter(await findSystemId(req), req.params.powerSlug));
  if (!power) return next(notFound());

  res.status(200).json({ status: 'success', data: { power } });
});

exports.createPower = catchAsync(async (req: Request, res: Response) => {
  // The game system always comes from the URL, never the request body
  const systemId = await findSystemId(req);
  const powerSystem = await findPowerSystem(systemId, req.body?.powerSystem);
  const changes = await parsePowerInput(req.body, systemId, powerSystem);
  await assertNameFree(systemId, changes.$set.name);
  const created = await Power.create({ ...changes.$set, powerSystem: powerSystem._id, system: systemId });

  // Re-fetch so the response is the populated PowerType shape
  const power = await Power.findById(created._id);

  res.status(201).json({ status: 'success', data: { power } });
});

exports.updatePower = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const systemId = await findSystemId(req);
  const filter = powerFilter(systemId, req.params.powerSlug);
  const stored: StoredPower | null = await Power.findOne(filter, 'powerSystem tier higherTiers tierZeroUpgrade', {
    skipPopulation: true
  }).lean();
  if (!stored) return next(notFound());

  const powerSystem = await findPowerSystem(systemId, stored.powerSystem.toString());
  const changes = await parsePowerInput(req.body, systemId, powerSystem, stored);
  await assertNameFree(systemId, changes.$set.name, stored._id);

  const power = await Power.findOneAndUpdate(filter, toUpdate(changes), { new: true, runValidators: true });
  if (!power) return next(notFound());

  res.status(200).json({ status: 'success', data: { power } });
});

/**
 * Every field that stores a Power id: features, race traits and lineage
 * levels that grant it. Deleting a power refuses while one does.
 */
const POWER_REFERENCES = powerGrantReferences('powers.power');

exports.deletePower = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const filter = powerFilter(await findSystemId(req), req.params.powerSlug);
  const found = await Power.findOne(filter, '_id name', { skipPopulation: true });
  if (!found) return next(notFound());

  const inUse = await findItemsInUse(POWER_REFERENCES, [found]);
  if (inUse.length) throw new AppError(`Can't delete a power that is granted. ${inUse.join('. ')}.`, 400);

  const power = await Power.findOneAndDelete(filter);
  if (!power) return next(notFound());

  res.status(204).json({ status: 'success', data: null });
});
