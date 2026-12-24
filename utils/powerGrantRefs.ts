import mongoose, { Types } from 'mongoose';
import type { ItemReference } from './systemListRefs';

/**
 * Everywhere power grants are stored: features (of roles, subroles, feats and
 * backgrounds), race traits and race lineage levels. prefix is the query
 * path to the grants; everyGrant the update path to every grant, through
 * each array level.
 */
export const POWER_GRANT_PLACES = [
  { modelName: 'Feature', prefix: 'powerGrants', everyGrant: 'powerGrants.$[]', usedBy: 'features (power grants)' },
  {
    modelName: 'Race',
    prefix: 'traits.powerGrants',
    everyGrant: 'traits.$[].powerGrants.$[]',
    usedBy: 'race traits (power grants)'
  },
  {
    modelName: 'Race',
    prefix: 'lineages.options.levels.powerGrants',
    everyGrant: 'lineages.$[].options.$[].levels.$[].powerGrants.$[]',
    usedBy: 'race lineages (power grants)'
  }
] as const;

/** References to a field of every power grant ("powers.power", "powerSystem") */
export const powerGrantReferences = (field: string): ItemReference[] =>
  POWER_GRANT_PLACES.map(({ modelName, prefix, usedBy }) => ({ modelName, path: `${prefix}.${field}`, usedBy }));

/**
 * The names of everything with a power grant matching match, e.g. "features
 * (power grants): Domain Spells"; empty when nothing matches. scope narrows
 * the documents (a game system).
 */
export const findPowerGrantUsers = async (
  match: Record<string, unknown>,
  scope: Record<string, unknown> = {}
): Promise<string[]> => {
  const found: string[] = [];
  for (const { modelName, prefix, usedBy } of POWER_GRANT_PLACES) {
    const docs: Array<{ name: string }> = await mongoose
      .model(modelName)
      .find({ ...scope, [prefix]: { $elemMatch: match } }, 'name')
      .setOptions({ skipPopulation: true })
      .lean();
    if (docs.length) found.push(`${usedBy}: ${docs.map((doc) => doc.name).join(', ')}`);
  }
  return found;
};

/** Takes deleted roles and subroles out of power grant choice filters */
export const removeFromPowerGrantFilters = async (roleIds: Types.ObjectId[], subroleIds: Types.ObjectId[]): Promise<void> => {
  for (const { modelName, prefix, everyGrant } of POWER_GRANT_PLACES) {
    await mongoose.model(modelName).updateMany(
      { $or: [{ [`${prefix}.filter.roles`]: { $in: roleIds } }, { [`${prefix}.filter.subroles`]: { $in: subroleIds } }] },
      { $pull: { [`${everyGrant}.filter.roles`]: { $in: roleIds }, [`${everyGrant}.filter.subroles`]: { $in: subroleIds } } }
    );
  }
};
