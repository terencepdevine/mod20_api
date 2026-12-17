import { Types } from 'mongoose';

const Feature = require('../models/featureModel');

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

// A stored ScalingAmount, as far as columns go
type Amount = { type: string; column?: Types.ObjectId };

// The role's features whose uses or short rest regain count a column
const FEATURE_USES: ColumnReference = {
  usedBy: 'features',
  find: async (roleId, columnIds) => {
    const features: Array<{ name: string; uses?: { amount: Amount; shortRestRegain?: Amount } }> = await Feature.find(
      {
        entity: roleId,
        entityType: 'Role',
        $or: [{ 'uses.amount.column': { $in: columnIds } }, { 'uses.shortRestRegain.column': { $in: columnIds } }]
      },
      'name uses',
      { skipPopulation: true }
    ).lean();

    return features.flatMap((feature) => {
      const columns = [feature.uses?.amount, feature.uses?.shortRestRegain]
        .filter((amount): amount is Amount => amount?.type === 'column')
        .map((amount) => amount.column!.toString());
      return [...new Set(columns)].map((column) => ({ column, name: feature.name }));
    });
  }
};

// The role's feature choices whose count is a column, named "Feature: Choice"
const FEATURE_CHOICE_COUNTS: ColumnReference = {
  usedBy: 'feature choices',
  find: async (roleId, columnIds) => {
    const features: Array<{ name: string; choices: Array<{ name: string; count: Amount }> }> = await Feature.find(
      { entity: roleId, entityType: 'Role', 'choices.count.column': { $in: columnIds } },
      'name choices.name choices.count',
      { skipPopulation: true }
    ).lean();

    return features.flatMap((feature) =>
      feature.choices
        .filter((choice) => choice.count.type === 'column' && choice.count.column)
        .map((choice) => ({ column: choice.count.column!.toString(), name: `${feature.name}: ${choice.name}` }))
    );
  }
};

/**
 * Every field that can store a role column id. Removing a column that one of
 * these still uses is refused.
 */
export const COLUMN_REFERENCES: ColumnReference[] = [FEATURE_USES, FEATURE_CHOICE_COUNTS];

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
