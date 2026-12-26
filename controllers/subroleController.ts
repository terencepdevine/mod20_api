import { Request, Response, NextFunction } from 'express';
import { Types } from 'mongoose';
import { parseSubroleInput, SubroleSaveData } from '../utils/subroleInput';
import { assertNoSharedPowerSystems } from '../utils/castingInput';
import { prunePowerListsForSubrole, removeFromPowerLists } from '../utils/powerLists';
import { assertNotInPowerGrantFilters } from '../utils/powerGrantRefs';
import { toSlug } from '../utils/slug';

const Subrole = require('../models/subroleModel');
const Role = require('../models/roleModel');
const Feature = require('../models/featureModel');
const System = require('../models/systemModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');
import { sendItem, sendDeleted } from '../utils/respond';
import { findList, firstImageId, ListOptions, parseListQuery, sendListResult } from '../utils/listQuery';
import { routeParam } from '../utils/routeParams';

// Subrole routes are nested under /api/v1/systems/:systemSlug/roles/:sectionSlug/subroles

/**
 * The role from the URL, looked up inside its system (role slugs are only
 * unique within a system), with the system's max level. 404 when the system
 * or role doesn't exist.
 */
const findRole = async (req: Request) => {
  const system = await System.findOne({ slug: req.params.systemSlug }, '_id gameplay.maxLevel', { skipPopulation: true });
  if (!system) throw new AppError('No system found with that slug', 404);

  const role = await Role.findOne(
    { slug: req.params.sectionSlug, system: system._id },
    '_id name system columns._id columns.name columns.format subroleLevel casting.powerSystem',
    { skipPopulation: true }
  );
  if (!role) throw new AppError('No role found with that slug in this system', 404);
  return { role, maxLevel: system.gameplay.maxLevel as number };
};

/**
 * The subrole save data for a request, checked against its role: casting
 * only adds power systems the role doesn't use
 */
const parseForRole = async (
  req: Request,
  role: Awaited<ReturnType<typeof findRole>>['role'],
  maxLevel: number,
  partial: boolean
): Promise<SubroleSaveData> => {
  const data = await parseSubroleInput(req.body, role.system, { partial, role, maxLevel });
  if (data.casting) {
    await assertNoSharedPowerSystems(
      data.casting,
      [role],
      (powerSystem) => `${role.name} already casts with ${powerSystem}; a subrole can only add other power systems`
    );
  }
  return data;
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

const SUBROLE_LIST: ListOptions = { sortFields: { name: 'name' }, defaultSort: { name: 1 } };

interface StoredSubroleRow {
  _id: Types.ObjectId;
  name: string;
  slug: string;
  role: unknown;
  casting: Array<{ powerSystem: Types.ObjectId }>;
  images?: Array<{ imageId: string; orderby: number }>;
}

/**
 * GET /roles/:sectionSlug/subroles: summaries (SubroleListSummary), by
 * name, with ?search=, ?sort=, ?limit= and ?page=
 */
exports.getSubroles = catchAsync(async (req: Request, res: Response) => {
  const { role } = await findRole(req);
  const list = parseListQuery(req.query as Record<string, unknown>, SUBROLE_LIST);
  const result = await findList<StoredSubroleRow>(Subrole, { role: role._id }, list, (where) =>
    Subrole.find(where, 'name slug role casting.powerSystem images', { skipPopulation: true })
      .populate({ path: 'role', select: 'name slug', options: { skipPopulation: true } })
      .lean()
  );
  const records = result.records.map(({ casting, images, ...subrole }) => ({
    ...subrole,
    powerSystems: casting.map((entry) => String(entry.powerSystem)),
    imageId: firstImageId(images)
  }));

  sendListResult(res, { ...result, records });
});

exports.getSubrole = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const { role } = await findRole(req);
  const subrole = await Subrole.findOne(subroleFilter(role, routeParam(req, 'subroleSlug')), null, {
    populateFeatures: true
  });
  if (!subrole) return next(new AppError('No subrole found with that slug for this role', 404));

  sendItem(res, subrole);
});

exports.createSubrole = catchAsync(async (req: Request, res: Response) => {
  // The role and system always come from the URL, never the request body
  const { role, maxLevel } = await findRole(req);
  const data = await parseForRole(req, role, maxLevel, false);
  await assertNameFree(role, data.name);
  const created = await Subrole.create({ ...data, role: role._id, system: role.system });

  // Re-fetch so the response is the populated SubroleType shape
  const subrole = await Subrole.findById(created._id);

  sendItem(res, subrole, 201);
});

exports.updateSubrole = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const { role, maxLevel } = await findRole(req);
  const data = await parseForRole(req, role, maxLevel, true);
  if (data.name !== undefined) {
    const stored = await Subrole.findOne(subroleFilter(role, routeParam(req, 'subroleSlug')), '_id', {
      skipPopulation: true
    });
    if (!stored) return next(new AppError('No subrole found with that slug for this role', 404));
    await assertNameFree(role, data.name, stored._id);
  }

  const subrole = await Subrole.findOneAndUpdate(subroleFilter(role, routeParam(req, 'subroleSlug')), data, {
    returnDocument: 'after',
    runValidators: true
  });
  if (!subrole) return next(new AppError('No subrole found with that slug for this role', 404));

  // Power lists only hold subroles that cast with the power's system, or whose role does
  if (data.casting) await prunePowerListsForSubrole(subrole._id, { casting: data.casting }, role);

  sendItem(res, subrole);
});

exports.deleteSubrole = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const { role } = await findRole(req);
  const found = await Subrole.findOne(subroleFilter(role, routeParam(req, 'subroleSlug')), 'name', { skipPopulation: true });
  if (!found) return next(new AppError('No subrole found with that slug for this role', 404));

  // Refused while a power grant choice picks from its list (its own
  // features' grants go with it)
  await assertNotInPowerGrantFilters({
    subroleIds: [found._id],
    owners: [found._id],
    label: `the subrole "${found.name}"`
  });

  const subrole = await Subrole.findOneAndDelete({ _id: found._id }, { skipPopulation: true });
  if (!subrole) return next(new AppError('No subrole found with that slug for this role', 404));

  await Promise.all([
    Feature.deleteMany({ entity: subrole._id, entityType: 'Subrole' }),
    removeFromPowerLists({ subroleIds: [subrole._id] })
  ]);

  sendDeleted(res);
});
