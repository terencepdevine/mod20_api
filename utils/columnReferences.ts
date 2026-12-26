import { Types } from 'mongoose';
import { amountPaths } from './scalingAmount';

const Feature = require('../models/featureModel');
const Subrole = require('../models/subroleModel');

/**
 * One column in use: which column, what kind of thing uses it and the names
 * of those things, e.g. { column, usedBy: 'features', names: ['Rage'] }.
 */
export interface ColumnUsage {
  column: string; // RoleColumn id
  usedBy: string; // Plural, for messages
  names: string[];
}

/**
 * Something that can point at a role's class table columns (a ScalingAmount
 * of type 'column'). Each finds its own uses of the given columns of a role.
 */
export interface ColumnReference {
  usedBy: string;
  find: (roleId: Types.ObjectId, columnIds: Types.ObjectId[]) => Promise<Array<{ column: string; name: string }>>;
}

// A stored ScalingAmount part, as far as columns go, with its plus
type AmountPart = { type: string; column?: Types.ObjectId };
type Amount = AmountPart & { plus?: AmountPart };
// What a stored FeatureUses counts
type Uses = { amount: Amount; partialRegain?: { amount: Amount } };

// The columns an amount counts: its own and its plus's
const amountColumns = (amount: Amount | undefined): string[] =>
  [amount, amount?.plus]
    .filter((part): part is AmountPart => part?.type === 'column' && !!part.column)
    .map((part) => part.column!.toString());
// The amounts of stored uses
const usesAmounts = (uses: Uses | undefined): Array<Amount | undefined> => [uses?.amount, uses?.partialRegain?.amount];
// A query matching any of the amounts at paths (and their plus) counting one of columnIds
const countingAny = (paths: string[], columnIds: Types.ObjectId[]) => ({
  $or: paths.flatMap(amountPaths).map((path) => ({ [`${path}.column`]: { $in: columnIds } }))
});
const usesPaths = (path: string) => [`${path}.amount`, `${path}.partialRegain.amount`];
// Distinct columns, each named
const named = (columns: string[], name: string) => [...new Set(columns)].map((column) => ({ column, name }));

// What a choice option grants, as far as columns go
interface OptionGrants {
  featGrants?: Array<{ count?: Amount }>;
  powerGrants?: Array<{ count?: Amount; casting?: { uses?: Uses } }>;
}

interface FeatureUsingColumns {
  name: string;
  entity: Types.ObjectId;
  uses?: Uses;
  choices?: Array<{ name: string; count: Amount; options?: Array<OptionGrants> }>;
  weaponMastery?: { count: Amount };
  featGrants?: Array<{ count?: Amount }>;
  powerGrants?: Array<{ count?: Amount; casting?: { uses?: Uses } }>;
}

/**
 * The features of a role and of its subroles that match filter, each with
 * its display name: "Rage" for the role's, "Berserker: Frenzy" for a
 * subrole's (their column amounts count the role's columns too)
 */
const findRoleFeatures = async (
  roleId: Types.ObjectId,
  filter: Record<string, unknown>,
  fields: string
): Promise<Array<FeatureUsingColumns & { label: string }>> => {
  const subroles: Array<{ _id: Types.ObjectId; name: string }> = await Subrole.find({ role: roleId }, 'name', {
    skipPopulation: true
  }).lean();
  const features: FeatureUsingColumns[] = await Feature.find(
    {
      $or: [
        { entity: roleId, entityType: 'Role' },
        { entity: { $in: subroles.map((subrole) => subrole._id) }, entityType: 'Subrole' }
      ],
      ...filter
    },
    `name entity ${fields}`,
    { skipPopulation: true }
  ).lean();

  return features.map((feature) => {
    const subrole = subroles.find((entry) => entry._id.equals(feature.entity));
    return { ...feature, label: subrole ? `${subrole.name}: ${feature.name}` : feature.name };
  });
};

// Features whose uses or partial regain count a column
const FEATURE_USES: ColumnReference = {
  usedBy: 'features',
  find: async (roleId, columnIds) => {
    const features = await findRoleFeatures(roleId, countingAny(usesPaths('uses'), columnIds), 'uses');
    return features.flatMap((feature) => named(usesAmounts(feature.uses).flatMap(amountColumns), feature.label));
  }
};

// Feature choices whose count is a column, named "Feature: Choice"
const FEATURE_CHOICE_COUNTS: ColumnReference = {
  usedBy: 'feature choices',
  find: async (roleId, columnIds) => {
    const features = await findRoleFeatures(roleId, countingAny(['choices.count'], columnIds), 'choices.name choices.count');

    return features.flatMap((feature) =>
      (feature.choices ?? []).flatMap((choice) => named(amountColumns(choice.count), `${feature.label}: ${choice.name}`))
    );
  }
};

// Weapon Mastery counts that are a column (the Fighter's Weapon Mastery column)
const FEATURE_WEAPON_MASTERY_COUNTS: ColumnReference = {
  usedBy: 'weapon mastery counts',
  find: async (roleId, columnIds) => {
    const features = await findRoleFeatures(roleId, countingAny(['weaponMastery.count'], columnIds), 'weaponMastery');
    return features.flatMap((feature) => named(amountColumns(feature.weaponMastery?.count), feature.label));
  }
};

// Feat grant counts that are a column, on role and subrole features
const FEATURE_FEAT_GRANT_COUNTS: ColumnReference = {
  usedBy: 'feat grant counts',
  find: async (roleId, columnIds) => {
    const features = await findRoleFeatures(roleId, countingAny(['featGrants.count'], columnIds), 'featGrants');
    return features.flatMap((feature) => named((feature.featGrants ?? []).flatMap((grant) => amountColumns(grant.count)), feature.label));
  }
};

// Power grant counts and their own casting uses that are a column, on role
// and subrole features
const FEATURE_POWER_GRANT_COUNTS: ColumnReference = {
  usedBy: 'power grant counts',
  find: async (roleId, columnIds) => {
    const features = await findRoleFeatures(
      roleId,
      countingAny(['powerGrants.count', ...usesPaths('powerGrants.casting.uses')], columnIds),
      'powerGrants'
    );
    return features.flatMap((feature) =>
      named(
        (feature.powerGrants ?? []).flatMap((grant) => [grant.count, ...usesAmounts(grant.casting?.uses)].flatMap(amountColumns)),
        feature.label
      )
    );
  }
};

// Feat and power grant counts (and grant casting uses) that are a column, on
// the choice options of role and subrole features (Divine Order: Protector)
const FEATURE_OPTION_GRANT_COUNTS: ColumnReference = {
  usedBy: 'feature option grants',
  find: async (roleId, columnIds) => {
    const features = await findRoleFeatures(
      roleId,
      countingAny(
        ['choices.options.featGrants.count', 'choices.options.powerGrants.count', ...usesPaths('choices.options.powerGrants.casting.uses')],
        columnIds
      ),
      'choices'
    );
    return features.flatMap((feature) =>
      named(
        (feature.choices ?? [])
          .flatMap((choice) => choice.options ?? [])
          .flatMap((option) => [
            ...(option.featGrants ?? []).map((grant) => grant.count),
            ...(option.powerGrants ?? []).flatMap((grant) => [grant.count, ...usesAmounts(grant.casting?.uses)])
          ])
          .flatMap(amountColumns),
        feature.label
      )
    );
  }
};

// Casting tier 0 and prepared counts that are a column, on the role and its
// subroles ("Wizard: Spellcasting", "Eldritch Knight: Spellcasting")
const CASTING_COUNTS: ColumnReference = {
  usedBy: 'casting counts',
  find: async (roleId, columnIds) => {
    const Role = require('../models/roleModel');
    const PowerSystem = require('../models/powerSystemModel');
    const filter = countingAny(['casting.tierZero', 'casting.prepared'], columnIds);
    type Owner = { name: string; casting: Array<{ powerSystem: Types.ObjectId; tierZero?: Amount; prepared: Amount }> };
    const [role, subroles]: [Owner | null, Owner[]] = await Promise.all([
      Role.findOne({ _id: roleId, ...filter }, 'name casting', { skipPopulation: true }).lean(),
      Subrole.find({ role: roleId, ...filter }, 'name casting', { skipPopulation: true }).lean()
    ]);
    const owners = [...(role ? [role] : []), ...subroles];
    const powerSystemName = new Map<string, string>(
      (await PowerSystem.find({ _id: { $in: owners.flatMap((owner) => owner.casting.map((entry) => entry.powerSystem)) } }, 'name').lean()).map(
        (doc: { _id: Types.ObjectId; name: string }) => [doc._id.toString(), doc.name]
      )
    );
    return owners.flatMap((owner) =>
      owner.casting.flatMap((entry) =>
        named(
          [entry.tierZero, entry.prepared].flatMap(amountColumns),
          `${owner.name}: ${powerSystemName.get(entry.powerSystem.toString()) ?? 'Casting'}`
        )
      )
    );
  }
};

/**
 * Every field that can store a role column id. Removing a column that one of
 * these still uses is refused.
 */
export const COLUMN_REFERENCES: ColumnReference[] = [
  FEATURE_USES,
  FEATURE_CHOICE_COUNTS,
  FEATURE_WEAPON_MASTERY_COUNTS,
  FEATURE_FEAT_GRANT_COUNTS,
  FEATURE_POWER_GRANT_COUNTS,
  FEATURE_OPTION_GRANT_COUNTS,
  CASTING_COUNTS
];

/**
 * The uses of the given columns of a role, one per column and kind of user
 */
export const findColumnReferences = async (
  roleId: Types.ObjectId,
  columnIds: string[]
): Promise<ColumnUsage[]> => {
  if (!columnIds.length) return [];
  const ids = columnIds.map((id) => new Types.ObjectId(id));
  const usages: ColumnUsage[] = [];

  for (const { usedBy, find } of COLUMN_REFERENCES) {
    const uses = await find(roleId, ids);
    for (const column of columnIds) {
      const names = uses.filter((use) => use.column === column).map((use) => use.name);
      if (names.length) usages.push({ column, usedBy, names });
    }
  }

  return usages;
};
