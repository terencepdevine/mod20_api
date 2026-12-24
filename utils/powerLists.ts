import { Types } from 'mongoose';
import { removeFromPowerGrantFilters } from './powerGrantRefs';

const Power = require('../models/powerModel');
const Subrole = require('../models/subroleModel');

type CastingOwner = { casting?: Array<{ powerSystem: Types.ObjectId | string }> };

const castingIds = (owner: CastingOwner | null | undefined): Types.ObjectId[] =>
  (owner?.casting ?? []).map((entry) => new Types.ObjectId(entry.powerSystem.toString()));

/** Takes deleted roles and subroles off every power list and power grant filter */
export const removeFromPowerLists = async ({
  roleIds = [],
  subroleIds = []
}: {
  roleIds?: Types.ObjectId[];
  subroleIds?: Types.ObjectId[];
}): Promise<void> => {
  if (!roleIds.length && !subroleIds.length) return;
  await Power.updateMany(
    { $or: [{ roles: { $in: roleIds } }, { subroles: { $in: subroleIds } }] },
    { $pull: { roles: { $in: roleIds }, subroles: { $in: subroleIds } } }
  );
  await removeFromPowerGrantFilters(roleIds, subroleIds);
};

/**
 * After a subrole's casting changes: takes it off the lists of powers whose
 * power system neither it nor its role casts with
 */
export const prunePowerListsForSubrole = async (
  subroleId: Types.ObjectId,
  subrole: CastingOwner,
  role: CastingOwner
): Promise<void> => {
  const kept = [...castingIds(subrole), ...castingIds(role)];
  await Power.updateMany({ subroles: subroleId, powerSystem: { $nin: kept } }, { $pull: { subroles: subroleId } });
};

/**
 * After a role's casting changes: takes it off the lists of powers whose
 * power system it no longer casts with, and its subroles off those neither
 * they nor the role cast with
 */
export const prunePowerListsForRole = async (roleId: Types.ObjectId, role: CastingOwner): Promise<void> => {
  await Power.updateMany({ roles: roleId, powerSystem: { $nin: castingIds(role) } }, { $pull: { roles: roleId } });
  const subroles: Array<{ _id: Types.ObjectId } & CastingOwner> = await Subrole.find({ role: roleId }, 'casting.powerSystem', {
    skipPopulation: true
  }).lean();
  for (const subrole of subroles) await prunePowerListsForSubrole(subrole._id, subrole, role);
};
