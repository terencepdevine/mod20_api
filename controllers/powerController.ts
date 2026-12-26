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
const SystemListItem = require('../models/systemListItemModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');
import { sendItem, sendDeleted } from '../utils/respond';
import { findList, firstImageId, ListOptions, parseListQuery, queryBoolean, queryText, sendListResult } from '../utils/listQuery';
import { routeParam } from '../utils/routeParams';

// Power routes are nested under /api/v1/systems/:systemSlug/powers

const powerFilter = (systemId: Types.ObjectId, powerSlug: string) => ({ system: systemId, slug: powerSlug });
const notFound = () => new AppError('No power found with that slug in this system', 404);

const POWER_SYSTEM_FIELDS = 'name labels rules maxTier categories components resourceTables.kind';

/** A power system of the game system, as parsePowerInput checks against it */
const findPowerSystem = async (systemId: Types.ObjectId, id: unknown): Promise<PowerSystemContext> => {
  const powerSystem =
    typeof id === 'string' && isHexId(id)
      ? await PowerSystem.findOne({ _id: id, system: systemId }, POWER_SYSTEM_FIELDS).lean()
      : null;
  if (!powerSystem) throw new AppError("A power must have a powerSystem: one of this system's power systems", 400, 'powerSystem');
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

const POWER_LIST: ListOptions = {
  sortFields: { name: 'name', tier: 'tier' },
  defaultSort: { tier: 1, name: 1 }
};

type Named = { _id: Types.ObjectId; name: string };

// A power as GET /powers reads it, references populated with names only
interface StoredPowerRow {
  _id: Types.ObjectId;
  name: string;
  slug: string;
  tier: number;
  powerSystem: Types.ObjectId;
  category?: Types.ObjectId;
  castingTime: { amount: number; unit: Types.ObjectId; trigger?: string };
  range: { type: string; distance?: number; unit?: string };
  area?: { shape: Types.ObjectId; measurements: Record<string, number> };
  duration: { type: string; amount?: number; unit?: Types.ObjectId; concentration: boolean };
  ritual: boolean;
  components: Array<{ component: Types.ObjectId }>;
  roles: Named[];
  subroles: Named[];
  images: Array<{ imageId: string; orderby: number }>;
}

interface PowerSystemRow {
  _id: Types.ObjectId;
  name: string;
  slug: string;
  labels: unknown;
  rules: unknown;
  categories: Named[];
  components: Array<{ _id: Types.ObjectId; abbreviation: string }>;
}

const byName = (names: Named[]) => names.map((entry) => entry.name).sort((a, b) => a.localeCompare(b));

/**
 * GET /powers: summaries (PowerListResponse), by tier then name, with the
 * words they share included once. Filters: ?powerSystem= (slug or id),
 * ?tier=, ?category= (id), ?role= (slug or id), ?subrole= (slug or id),
 * ?ritual= and ?concentration= (true or false), ?damageType= (id), beside
 * ?search=, ?sort=, ?limit= and ?page=.
 */
exports.getAllPowers = catchAsync(async (req: Request, res: Response) => {
  const systemId = await findSystemId(req);
  const query = req.query as Record<string, unknown>;
  const list = parseListQuery(query, POWER_LIST);
  const filter: Record<string, unknown> = { system: systemId };

  const powerSystem = queryText(query, 'powerSystem');
  if (powerSystem !== undefined) filter.powerSystem = await resolveId(PowerSystem, systemId, powerSystem, 'power system');
  const tier = queryText(query, 'tier');
  if (tier !== undefined) {
    if (!/^\d+$/.test(tier)) throw new AppError('tier must be a whole number', 400);
    filter.tier = Number(tier);
  }
  const category = queryText(query, 'category');
  if (category !== undefined) {
    if (!isHexId(category)) throw new AppError('category must be a category id', 400);
    filter.category = new Types.ObjectId(category);
  }
  const role = queryText(query, 'role');
  if (role !== undefined) filter.roles = await resolveId(Role, systemId, role, 'role');
  const subrole = queryText(query, 'subrole');
  if (subrole !== undefined) {
    if (isHexId(subrole)) {
      filter.subroles = new Types.ObjectId(subrole);
    } else {
      // Subrole slugs are unique per role, so a slug must name one subrole
      const found: Array<{ _id: Types.ObjectId }> = await Subrole.find({ system: systemId, slug: subrole }, '_id', {
        skipPopulation: true
      }).lean();
      if (found.length !== 1) throw new AppError(found.length ? `More than one subrole is "${subrole}"; use its id` : `No subrole "${subrole}" in this system`, 400);
      filter.subroles = found[0]._id;
    }
  }
  const ritual = queryBoolean(query, 'ritual');
  if (ritual !== undefined) filter.ritual = ritual;
  const concentration = queryBoolean(query, 'concentration');
  if (concentration !== undefined) filter['duration.concentration'] = concentration;
  const damageType = queryText(query, 'damageType');
  if (damageType !== undefined) {
    if (!isHexId(damageType)) throw new AppError('damageType must be a damage type id', 400);
    filter.damageTypes = new Types.ObjectId(damageType);
  }

  const named = { select: 'name', options: { skipPopulation: true } };
  const result = await findList<StoredPowerRow>(Power, filter, list, (where) =>
    Power.find(
      where,
      'name slug tier powerSystem category castingTime range area duration ritual components.component roles subroles images',
      { skipPopulation: true }
    )
      .populate({ path: 'roles subroles', ...named })
      .lean()
  );

  // The words the rows share, once each: their power systems (names, words,
  // categories, component abbreviations), time units and area shapes (with
  // their measurements)
  const distinct = (ids: Array<Types.ObjectId | undefined>) => [...new Set(ids.filter(Boolean).map(String))];
  const [powerSystems, terms]: [PowerSystemRow[], Array<Named & { timeKind?: string; measurements?: string[] }>] = await Promise.all([
    PowerSystem.find(
      { _id: { $in: distinct(result.records.map((power) => power.powerSystem)) } },
      'name slug labels rules categories._id categories.name components._id components.abbreviation',
      { skipPopulation: true }
    )
      .sort({ order: 1, name: 1 })
      .lean(),
    SystemListItem.find(
      {
        _id: {
          $in: distinct(result.records.flatMap((power) => [power.castingTime.unit, power.duration.unit, power.area?.shape]))
        }
      },
      'name timeKind measurements',
      { skipPopulation: true }
    )
      .sort({ kind: 1, order: 1 })
      .lean()
  ]);
  const abbreviations = new Map(
    powerSystems.flatMap((entry) => entry.components.map((component) => [String(component._id), component.abbreviation] as const))
  );

  const records = result.records.map((power) => ({
    id: String(power._id),
    name: power.name,
    slug: power.slug,
    tier: power.tier,
    powerSystem: power.powerSystem,
    category: power.category,
    castingTime: power.castingTime,
    range: power.range,
    area: power.area,
    duration: power.duration,
    ritual: power.ritual,
    components: power.components.flatMap((use) => abbreviations.get(String(use.component)) ?? []),
    roles: byName(power.roles),
    subroles: byName(power.subroles),
    imageId: firstImageId(power.images)
  }));

  sendListResult(res, { ...result, records }, {
    included: {
      powerSystems: powerSystems.map(({ _id, name, slug, labels, rules, categories }) => ({ id: _id, name, slug, labels, rules, categories })),
      terms
    }
  });
});

exports.getPower = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const power = await Power.findOne(powerFilter(await findSystemId(req), routeParam(req, 'powerSlug')));
  if (!power) return next(notFound());

  sendItem(res, power);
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

  sendItem(res, power, 201);
});

exports.updatePower = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const systemId = await findSystemId(req);
  const filter = powerFilter(systemId, routeParam(req, 'powerSlug'));
  const stored: StoredPower | null = await Power.findOne(
    filter,
    'powerSystem tier higherTiers tierZeroUpgrade effects savingThrow saveEffect',
    { skipPopulation: true }
  ).lean();
  if (!stored) return next(notFound());

  const powerSystem = await findPowerSystem(systemId, stored.powerSystem.toString());
  const changes = await parsePowerInput(req.body, systemId, powerSystem, stored);
  await assertNameFree(systemId, changes.$set.name, stored._id);

  const power = await Power.findOneAndUpdate(filter, toUpdate(changes), { returnDocument: 'after', runValidators: true });
  if (!power) return next(notFound());

  sendItem(res, power);
});

/**
 * Every field that stores a Power id: features, race traits and lineage
 * levels that grant it. Deleting a power refuses while one does.
 */
const POWER_REFERENCES = powerGrantReferences('powers.power');

exports.deletePower = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const filter = powerFilter(await findSystemId(req), routeParam(req, 'powerSlug'));
  const found = await Power.findOne(filter, '_id name', { skipPopulation: true });
  if (!found) return next(notFound());

  const inUse = await findItemsInUse(POWER_REFERENCES, [found]);
  if (inUse.length) throw new AppError(`Can't delete a power that is granted. ${inUse.join('. ')}.`, 400);

  const power = await Power.findOneAndDelete(filter);
  if (!power) return next(notFound());

  sendDeleted(res);
});
