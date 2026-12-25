import mongoose, { Types } from 'mongoose';
import type { ItemReference } from './systemListRefs';

const AppError = require('./appError');

/**
 * Everywhere power grants are stored: features (of roles, subroles, feats and
 * backgrounds) and their choice options, race traits and their choice
 * options, and race lineage levels. prefix is the query path to the grants.
 */
export const POWER_GRANT_PLACES = [
  { modelName: 'Feature', prefix: 'powerGrants', usedBy: 'features (power grants)' },
  { modelName: 'Feature', prefix: 'choices.options.powerGrants', usedBy: 'feature options (power grants)' },
  { modelName: 'Race', prefix: 'traits.choices.options.powerGrants', usedBy: 'race trait options (power grants)' },
  {
    modelName: 'Race',
    prefix: 'traits.powerGrants',
    usedBy: 'race traits (power grants)'
  },
  {
    modelName: 'Race',
    prefix: 'lineages.options.levels.powerGrants',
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

/**
 * Refuses deleting roles or subroles that a power grant choice filters by
 * ("Choose 2 Wizard spells"): taking them out of the filter would widen it,
 * and an empty filter means any power. Grants on the features of what's being
 * deleted (owners: the role, its subroles) go with it and don't count.
 * label names what's deleted, e.g. 'the role "Wizard"'.
 */
export const assertNotInPowerGrantFilters = async ({
  roleIds = [],
  subroleIds = [],
  owners,
  label
}: {
  roleIds?: Types.ObjectId[];
  subroleIds?: Types.ObjectId[];
  owners: Types.ObjectId[];
  label: string;
}): Promise<void> => {
  const users = await findPowerGrantUsers(
    { type: 'choice', $or: [{ 'filter.roles': { $in: roleIds } }, { 'filter.subroles': { $in: subroleIds } }] },
    // Races have no owner field, so all of them count
    { entity: { $nin: owners } }
  );
  if (users.length) {
    throw new AppError(`Can't delete ${label}: power grant choices pick from its list. Used by ${users.join('; ')}.`, 400);
  }
};
