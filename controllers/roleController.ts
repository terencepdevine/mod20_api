import { Request, Response, NextFunction } from 'express';
import { Types } from 'mongoose';
import { RoleColumnFormat } from '@mod20/types';
import { findSystemId, systemSlugFilter as roleFilter } from '../utils/systemScope';
import { parseRoleInput } from '../utils/roleInput';
import { assertNoSharedPowerSystems } from '../utils/castingInput';
import { prunePowerListsForRole, removeFromPowerLists } from '../utils/powerLists';
import { assertNotInPowerGrantFilters } from '../utils/powerGrantRefs';

const Role = require('../models/roleModel');
const Feature = require('../models/featureModel');
const Subrole = require('../models/subroleModel');
import { findSystem } from '../utils/parse';
import { inTransaction } from '../utils/transaction';
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');
import { sendItem, sendDeleted } from '../utils/respond';
import { findList, firstImageId, ListOptions, parseListQuery, sendListResult } from '../utils/listQuery';

// Role routes are nested under /api/v1/systems/:systemSlug/roles

/**
 * Throws a 400 naming them if any of the role's subroles has features, or
 * casting, starting below subroleLevel (a subrole's features and casting
 * start at the level the subrole is chosen)
 */
const assertSubroleFeaturesFrom = async (roleId: Types.ObjectId, subroleLevel: number) => {
  const subroles: Array<{ _id: Types.ObjectId; name: string; casting: Array<{ startLevel: number }> }> =
    await Subrole.find({ role: roleId }, 'name casting.startLevel', { skipPopulation: true }).lean();
  if (!subroles.length) return;

  const earlyCasting = subroles.filter((subrole) => subrole.casting.some((entry) => entry.startLevel < subroleLevel));
  if (earlyCasting.length) {
    throw new AppError(
      `Can't choose the subrole at level ${subroleLevel}: these subroles start casting earlier. ${earlyCasting
        .map((subrole) => `${subrole.name} (level ${Math.min(...subrole.casting.map((entry) => entry.startLevel))})`)
        .join('; ')}.`,
      400
    );
  }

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

const ROLE_LIST: ListOptions = { sortFields: { name: 'name', hitDie: 'hitDie' }, defaultSort: { name: 1 } };

interface StoredRoleRow {
  _id: Types.ObjectId;
  name: string;
  slug: string;
  primaryAbilities: unknown;
  hitDie: number;
  casting: Array<{ powerSystem: Types.ObjectId }>;
  images?: Array<{ imageId: string; orderby: number }>;
}

/**
 * GET /roles: summaries (RoleListSummary), by name, with ?search=, ?sort=,
 * ?limit= and ?page=
 */
exports.getAllRoles = catchAsync(
  async (req: Request, res: Response) => {
    const list = parseListQuery(req.query as Record<string, unknown>, ROLE_LIST);
    const result = await findList<StoredRoleRow>(Role, { system: await findSystemId(req) }, list, (where) =>
      Role.find(where, 'name slug primaryAbilities hitDie casting.powerSystem images', { skipPopulation: true })
        .populate({ path: 'primaryAbilities.abilities', select: 'name abbr', options: { skipPopulation: true } })
        .lean()
    );
    const records = result.records.map(({ casting, images, ...role }) => ({
      ...role,
      powerSystems: casting.map((entry) => String(entry.powerSystem)),
      imageId: firstImageId(images)
    }));

    sendListResult(res, { ...result, records });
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

    sendItem(res, { ...role.toJSON(), subroleFeatureLevels: subroleFeatureLevels.sort((a, b) => a - b) });
  }
);

// What role input is checked against
interface RoleSystem {
  _id: Types.ObjectId;
  gameplay: { maxLevel: number; units: { distance: { abbreviation: string } }; hitDice: number[] };
}
const ROLE_SYSTEM_FIELDS = '_id gameplay.maxLevel gameplay.units gameplay.hitDice';

exports.createRole = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    // The system always comes from the URL, never the request body. Looked up
    // once: its id scopes the role, its max level sizes the class table
    // columns.
    const system = await findSystem<RoleSystem>(req, ROLE_SYSTEM_FIELDS);

    const data = await parseRoleInput(req.body, system._id, {
      partial: false,
      maxLevel: system.gameplay.maxLevel,
      distanceUnit: system.gameplay.units.distance.abbreviation,
      hitDice: system.gameplay.hitDice
    });
    // No starting equipment (null) stores nothing
    const { startingEquipment, ...fields } = data;
    const newRole = await Role.create({
      ...fields,
      ...(startingEquipment && { startingEquipment }),
      system: system._id
    });

    // Re-fetch so the response is the populated RoleType shape
    const populatedRole = await Role.findById(newRole._id);

    sendItem(res, populatedRole, 201);
  }
);

exports.updateRole = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    // The system's max level sizes the class table columns; the role's stored
    // columns are the ones a request can keep by id (or remove, if unused)
    const system = await findSystem<RoleSystem>(req, ROLE_SYSTEM_FIELDS);
    const filter = { slug: req.params.sectionSlug, system: system._id };
    const stored: {
      _id: Types.ObjectId;
      columns: Array<{ _id: Types.ObjectId; name: string; format: RoleColumnFormat }>;
      startingEquipment?: { options: Array<{ _id: Types.ObjectId }> };
    } | null = await Role.findOne(filter, 'columns startingEquipment.options._id', { skipPopulation: true }).lean();
    if (!stored) return next(new AppError('No Role found with that slug', 404));

    const data = await parseRoleInput(req.body, system._id, {
      partial: true,
      maxLevel: system.gameplay.maxLevel,
      distanceUnit: system.gameplay.units.distance.abbreviation,
      hitDice: system.gameplay.hitDice,
      stored: {
        id: stored._id,
        columns: stored.columns.map((column) => ({ id: column._id.toString(), name: column.name, format: column.format })),
        startingEquipmentOptionIds: stored.startingEquipment?.options.map((option) => option._id.toString()) ?? []
      }
    });

    if (data.subroleLevel !== undefined) await assertSubroleFeaturesFrom(stored._id, data.subroleLevel);

    // A power system is cast by the role or by its subroles, not both
    if (data.casting) {
      const subroles = await Subrole.find({ role: stored._id }, 'name casting.powerSystem', { skipPopulation: true }).lean();
      await assertNoSharedPowerSystems(
        data.casting,
        subroles,
        (powerSystem, names) => `${powerSystem} is already cast by the subroles ${names.join(', ')}; remove it there first`
      );
    }

    // Removed starting equipment is unset, not stored as null
    const { startingEquipment, ...fields } = data;
    const update =
      startingEquipment === null
        ? { $set: fields, $unset: { startingEquipment: '' } }
        : { $set: { ...fields, ...(startingEquipment && { startingEquipment }) } };
    const role = await Role.findOneAndUpdate(filter, update, { returnDocument: 'after', runValidators: true });
    if (!role) return next(new AppError('No Role found with that slug', 404));

    // Power lists only hold roles (and subroles) that cast with the power's system
    if (data.casting) await prunePowerListsForRole(stored._id, { casting: data.casting });

    sendItem(res, role);
  }
);

exports.deleteRole = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const found = await Role.findOne(await roleFilter(req), 'name', { skipPopulation: true });
    if (!found) return next(new AppError('No Role found with that slug', 404));

    // Refused while a power grant choice picks from its list or a subrole's
    // (its own features' grants go with it)
    const subroleIds = await Subrole.distinct('_id', { role: found._id });
    await assertNotInPowerGrantFilters({
      roleIds: [found._id],
      subroleIds,
      owners: [found._id, ...subroleIds],
      label: `the role "${found.name}"`
    });

    // The role, its features, its subroles and their features, all or nothing
    const deleted = await inTransaction(async (session) => {
      const role = await Role.findOneAndDelete({ _id: found._id }, { session, skipPopulation: true });
      if (!role) return false;
      await Feature.deleteMany({ entity: role._id, entityType: 'Role' }, { session });
      await Feature.deleteMany({ entity: { $in: subroleIds }, entityType: 'Subrole' }, { session });
      await Subrole.deleteMany({ role: role._id }, { session });
      await removeFromPowerLists({ roleIds: [role._id], subroleIds }, session);
      return true;
    });
    if (!deleted) return next(new AppError('No Role found with that slug', 404));

    sendDeleted(res);
  }
);

