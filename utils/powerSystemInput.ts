import { ClientSession, Types } from 'mongoose';
import {
  PowerSystemFormulas,
  PowerSystemLabels,
  PowerSystemRules,
  ResourceTableKind,
  ResourceTableMulticlass
} from '@mod20/types';
import {
  DEFAULT_FORMULAS,
  DEFAULT_LABELS,
  DEFAULT_MAX_TIER,
  DEFAULT_RULES,
  fitTableToLevels,
  fitTierWidth,
  StoredPowerCategory,
  StoredPowerComponent,
  StoredResourceTable
} from './powerSystemDefaults';
import { findItemsInUse, ItemReference } from './systemListRefs';
import { assertCastingRulesHold } from './castingInput';
import { assertPowersFitPowerSystem } from './powerInput';
import { findPowerGrantUsers, powerGrantReferences } from './powerGrantRefs';
import { parseRichText } from './richText';
import { isHexId } from './objectId';

import { FieldErrors } from './fieldErrors';

const AppError = require('./appError');

export const POWER_SYSTEM_NAME_MIN_LENGTH = 2;
export const POWER_SYSTEM_NAME_MAX_LENGTH = 40;
export const LABEL_MAX_LENGTH = 30;
export const MAX_TIER_MIN = 0;
export const MAX_TIER_MAX = 20;
export const ITEM_NAME_MAX_LENGTH = 40;
export const ABBREVIATION_MAX_LENGTH = 5;
export const MAX_CATEGORIES = 30;
export const MAX_COMPONENTS = 10;
export const MAX_RESOURCE_TABLES = 10;
export const RESOURCE_VALUE_MAX = 999; // Uses, points, capacity and costs: 0 to 999
export const RESOURCE_TABLE_KINDS: readonly ResourceTableKind[] = ['slots', 'singleTier', 'pool', 'capacity'];

/** What a power system response populates: each table's recharge ({ id, name, slug }) */
export const RESOURCE_TABLE_RECHARGES = { path: 'resourceTables.recharge', select: 'name slug', options: { skipPopulation: true } };
export const MULTICLASS_FRACTIONS: readonly ResourceTableMulticlass['fraction'][] = [1, 0.5, 0.333];
export const MULTICLASS_ROUNDINGS: readonly ResourceTableMulticlass['rounding'][] = ['down', 'up'];

/**
 * Fields elsewhere that point at a power system's categories, components or
 * resource tables, by list. Removing an item one of them uses is refused.
 * Powers (categories, components) and roles (tables) add theirs.
 */
export const POWER_SYSTEM_REFERENCES: Record<'categories' | 'components' | 'resourceTables', ItemReference[]> = {
  categories: [{ modelName: 'Power', path: 'category', usedBy: 'powers' }, ...powerGrantReferences('filter.categories')],
  components: [{ modelName: 'Power', path: 'components.component', usedBy: 'powers' }],
  resourceTables: [
    { modelName: 'Role', path: 'casting.resourceTable', usedBy: 'roles (casting)' },
    { modelName: 'Subrole', path: 'casting.resourceTable', usedBy: 'subroles (casting)' }
  ]
};

/**
 * Fields elsewhere that point at a power system itself. Deleting one is
 * refused while any of them does. Powers and roles add theirs.
 */
export const POWER_SYSTEM_DEPENDENTS: ItemReference[] = [
  { modelName: 'Role', path: 'casting.powerSystem', usedBy: 'roles (casting)' },
  { modelName: 'Subrole', path: 'casting.powerSystem', usedBy: 'subroles (casting)' },
  { modelName: 'Power', path: 'powerSystem', usedBy: 'powers' },
  ...powerGrantReferences('powerSystem')
];

/**
 * Checks run before a power system's maxTier is lowered: each returns what
 * uses a tier above it ("Fire Bolt (3rd level)"). Powers and roles add theirs.
 */
export const TIER_USAGES: Array<{
  label: string;
  findAbove: (powerSystemId: Types.ObjectId, maxTier: number) => Promise<string[]>;
}> = [
  {
    label: 'powers',
    findAbove: async (powerSystemId, maxTier) => {
      const Power = require('../models/powerModel');
      const powers: Array<{ name: string; tier: number }> = await Power.find(
        { powerSystem: powerSystemId, tier: { $gt: maxTier } },
        'name tier',
        { skipPopulation: true }
      )
        .sort({ tier: 1, name: 1 })
        .lean();
      return powers.map((power) => `${power.name} (tier ${power.tier})`);
    }
  },
  {
    label: 'power grant choices',
    findAbove: (powerSystemId, maxTier) =>
      findPowerGrantUsers({ powerSystem: powerSystemId, 'filter.tiers': { $gt: maxTier } })
  }
];

/** What a power system create or update saves, as a Mongo $set */
export interface PowerSystemChanges {
  name?: string;
  description?: string;
  labels?: PowerSystemLabels;
  maxTier?: number;
  rules?: PowerSystemRules;
  formulas?: PowerSystemFormulas;
  order?: number;
  categories?: StoredPowerCategory[];
  components?: StoredPowerComponent[];
  resourceTables?: StoredResourceTable[];
  multiclassTable?: Types.ObjectId | null;
}

/** The stored power system an update is checked against */
export interface StoredPowerSystem {
  _id: Types.ObjectId;
  maxTier: number;
  labels: PowerSystemLabels;
  rules: PowerSystemRules;
  categories: StoredPowerCategory[];
  components: StoredPowerComponent[];
  resourceTables: StoredResourceTable[];
  multiclassTable: Types.ObjectId | null;
}

type Fields = Record<string, unknown>;

const asObject = (raw: unknown, label: string): Fields => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new AppError(`${label} must be an object`, 400);
  return raw as Fields;
};

const asBoolean = (value: unknown, label: string): boolean => {
  if (typeof value !== 'boolean') throw new AppError(`${label} must be true or false`, 400);
  return value;
};

const isWhole = (value: unknown, min: number, max: number): value is number =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max;

const wholeNumber = (value: unknown, min: number, max: number, label: string): number => {
  if (!isWhole(value, min, max)) throw new AppError(`${label} must be a whole number from ${min} to ${max}`, 400);
  return value;
};

const text = (value: unknown, max: number, label: string, min = 1): string => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (trimmed.length < min || trimmed.length > max) {
    throw new AppError(`${label} must have ${min} to ${max} characters`, 400);
  }
  return trimmed;
};

const label = (value: unknown, name: string) => text(value, LABEL_MAX_LENGTH, name);

const parseLabels = (raw: unknown): PowerSystemLabels => {
  const input = asObject(raw, 'labels');
  const power = asObject(input.power, 'labels.power');
  const tierZero = typeof input.tierZero === 'string' ? input.tierZero.trim() : '';
  if (input.tierZero !== undefined && input.tierZero !== null && typeof input.tierZero !== 'string') {
    throw new AppError('labels.tierZero must be text', 400);
  }
  if (tierZero.length > LABEL_MAX_LENGTH) {
    throw new AppError(`labels.tierZero must have ${LABEL_MAX_LENGTH} characters or fewer`, 400);
  }
  return {
    power: { singular: label(power.singular, 'labels.power.singular'), plural: label(power.plural, 'labels.power.plural') },
    tier: label(input.tier, 'labels.tier'),
    // Empty: no tier 0
    ...(tierZero && { tierZero }),
    prepared: label(input.prepared, 'labels.prepared'),
    focus: label(input.focus, 'labels.focus'),
    book: label(input.book, 'labels.book')
  };
};

const parseLabelledRule = (raw: unknown, name: string) => {
  const input = asObject(raw, name);
  return { enabled: asBoolean(input.enabled, `${name}.enabled`), label: label(input.label, `${name}.label`) };
};

const parseRules = (raw: unknown): PowerSystemRules => {
  const input = asObject(raw, 'rules');
  return {
    ritual: parseLabelledRule(input.ritual, 'rules.ritual'),
    concentration: parseLabelledRule(input.concentration, 'rules.concentration'),
    book: { enabled: asBoolean(asObject(input.book, 'rules.book').enabled, 'rules.book.enabled') },
    focus: { enabled: asBoolean(asObject(input.focus, 'rules.focus').enabled, 'rules.focus.enabled') }
  };
};

const parseFormulas = (raw: unknown): PowerSystemFormulas => {
  const input = asObject(raw, 'formulas');
  const saveDC = asObject(input.saveDC, 'formulas.saveDC');
  const attack = asObject(input.attack, 'formulas.attack');
  return {
    saveDC: {
      enabled: asBoolean(saveDC.enabled, 'formulas.saveDC.enabled'),
      base: wholeNumber(saveDC.base, 0, RESOURCE_VALUE_MAX, 'formulas.saveDC.base'),
      addAbility: asBoolean(saveDC.addAbility, 'formulas.saveDC.addAbility'),
      addProficiencyBonus: asBoolean(saveDC.addProficiencyBonus, 'formulas.saveDC.addProficiencyBonus')
    },
    attack: {
      enabled: asBoolean(attack.enabled, 'formulas.attack.enabled'),
      addAbility: asBoolean(attack.addAbility, 'formulas.attack.addAbility'),
      addProficiencyBonus: asBoolean(attack.addProficiencyBonus, 'formulas.attack.addProficiencyBonus')
    }
  };
};

/**
 * Reads a list save: at most max entries, each with an optional id that
 * must be one of the stored items' (and appear once), and a name unique in
 * the list (ignoring case). Returns each entry with its id.
 */
const parseListEntries = (
  raw: unknown,
  stored: Array<{ _id: Types.ObjectId }>,
  max: number,
  list: string,
  item: string // For messages: "Category 2"
): Array<{ _id: Types.ObjectId; name: string; input: Fields; position: string }> => {
  if (!Array.isArray(raw) || raw.length > max) throw new AppError(`${list} must be a list of at most ${max}`, 400);
  const storedIds = new Set(stored.map((item) => item._id.toString()));
  const keptIds = new Set<string>();
  const names = new Set<string>();

  return raw.map((entry: unknown, index: number) => {
    const position = `${item} ${index + 1}`;
    const input = asObject(entry, position);
    const { id } = input;
    if (id !== undefined && id !== null && id !== '') {
      if (typeof id !== 'string' || !storedIds.has(id)) {
        throw new AppError(`${position} is not one of this power system's ${list}`, 400);
      }
      if (keptIds.has(id)) throw new AppError(`${position} appears twice`, 400);
      keptIds.add(id);
    }
    const name = text(input.name, ITEM_NAME_MAX_LENGTH, `${position}: name`);
    if (names.has(name.toLowerCase())) throw new AppError(`Two ${list} are named "${name}"`, 400);
    names.add(name.toLowerCase());
    return {
      _id: typeof id === 'string' && id ? new Types.ObjectId(id) : new Types.ObjectId(),
      name,
      input,
      position: `"${name}"`
    };
  });
};

/**
 * Throws a 400 naming what uses them if any stored items left out of a list
 * save are still in use (POWER_SYSTEM_REFERENCES)
 */
const assertRemovedUnused = async (
  list: keyof typeof POWER_SYSTEM_REFERENCES,
  stored: Array<{ _id: Types.ObjectId; name: string }>,
  kept: Array<{ _id: Types.ObjectId }>
) => {
  const keptIds = new Set(kept.map((item) => item._id.toString()));
  const removed = stored.filter((item) => !keptIds.has(item._id.toString()));
  if (!removed.length) return;
  const inUse = await findItemsInUse(POWER_SYSTEM_REFERENCES[list], removed);
  const listName = { categories: 'categories', components: 'components', resourceTables: 'resource tables' }[list];
  if (inUse.length) throw new AppError(`Can't remove ${listName} that are in use. ${inUse.join('. ')}.`, 400);
};

const parseCategories = (raw: unknown, stored: StoredPowerCategory[]): StoredPowerCategory[] =>
  parseListEntries(raw, stored, MAX_CATEGORIES, 'categories', 'Category').map(({ _id, name, input, position }) => {
    // Rich text; null clears it
    const description = input.description === null ? undefined : parseRichText(input.description, `${position}: description`);
    return { _id, name, ...(description && { description }) };
  });

const parseComponents = (raw: unknown, stored: StoredPowerComponent[]): StoredPowerComponent[] => {
  const abbreviations = new Set<string>();
  return parseListEntries(raw, stored, MAX_COMPONENTS, 'components', 'Component').map(({ _id, name, input, position }) => {
    const abbreviation = text(input.abbreviation, ABBREVIATION_MAX_LENGTH, `${position}: abbreviation`);
    if (abbreviations.has(abbreviation.toLowerCase())) {
      throw new AppError(`Two components are abbreviated "${abbreviation}"`, 400);
    }
    abbreviations.add(abbreviation.toLowerCase());
    return {
      _id,
      name,
      abbreviation,
      hasDetails: asBoolean(input.hasDetails, `${position}: hasDetails`),
      hasCost: asBoolean(input.hasCost, `${position}: hasCost`),
      canBeConsumed: asBoolean(input.canBeConsumed, `${position}: canBeConsumed`)
    };
  });
};

const resourceValue = (value: unknown, label: string) => wholeNumber(value, 0, RESOURCE_VALUE_MAX, label);

const parseMulticlass = (raw: unknown, label: string): ResourceTableMulticlass | null => {
  if (raw === undefined || raw === null) return null;
  const { fraction, rounding } = asObject(raw, `${label}: multiclass`);
  if (!MULTICLASS_FRACTIONS.includes(fraction as ResourceTableMulticlass['fraction'])) {
    throw new AppError(`${label}: multiclass.fraction must be 1, 0.5 or 0.333`, 400);
  }
  if (!MULTICLASS_ROUNDINGS.includes(rounding as ResourceTableMulticlass['rounding'])) {
    throw new AppError(`${label}: multiclass.rounding must be "down" or "up"`, 400);
  }
  return { fraction, rounding } as ResourceTableMulticlass;
};

/**
 * Validates a table's rows: one per level up to maxLevel, of the kind's
 * shape, whole numbers 0 to 999 and tiers 1 to maxTier
 */
const parseRows = (raw: unknown, kind: ResourceTableKind, maxLevel: number, maxTier: number, label: string) => {
  if (!Array.isArray(raw) || raw.length !== maxLevel) {
    throw new AppError(`${label}: rows must have one row per level (${maxLevel})`, 400);
  }
  return raw.map((row: unknown, index: number) => {
    const at = `${label}, level ${index + 1}`;
    if (kind === 'slots') {
      if (!Array.isArray(row) || row.length !== maxTier) {
        throw new AppError(`${at}: give the uses of each tier from 1 to ${maxTier}`, 400);
      }
      return row.map((uses, tier) => resourceValue(uses, `${at}, tier ${tier + 1}`));
    }
    if (kind === 'singleTier') {
      const { uses, tier } = asObject(row, at);
      return { uses: resourceValue(uses, `${at}: uses`), tier: wholeNumber(tier, 1, Math.max(maxTier, 1), `${at}: tier`) };
    }
    return resourceValue(row, at);
  });
};

const parseResourceTables = (
  raw: unknown,
  stored: StoredResourceTable[],
  maxLevel: number,
  maxTier: number
): StoredResourceTable[] =>
  parseListEntries(raw, stored, MAX_RESOURCE_TABLES, 'resource tables', 'Resource table').map(({ _id, name, input, position }) => {
    const kind = input.kind as ResourceTableKind;
    if (!RESOURCE_TABLE_KINDS.includes(kind)) {
      throw new AppError(`${position}: kind must be slots, singleTier, pool or capacity`, 400);
    }
    if (kind === 'singleTier' && maxTier < 1) throw new AppError(`${position}: a singleTier table needs a max tier of 1 or more`, 400);
    // An id; checked against the system's recharges by assertRecharges
    if (typeof input.recharge !== 'string' || !isHexId(input.recharge)) {
      throw new AppError(`${position}: recharge must be one of this system's recharges`, 400);
    }
    const base = {
      _id,
      name,
      recharge: new Types.ObjectId(input.recharge),
      multiclass: parseMulticlass(input.multiclass, position)
    };
    const rows = parseRows(input.rows, kind, maxLevel, maxTier, position);

    if (kind === 'pool') {
      const costs = input.tierCosts;
      if (!Array.isArray(costs) || costs.length !== maxTier) {
        throw new AppError(`${position}: give the cost of each tier from 1 to ${maxTier}`, 400);
      }
      return {
        ...base,
        kind,
        unit: label(input.unit, `${position}: unit`),
        rows: rows as number[],
        tierCosts: costs.map((cost, tier) => resourceValue(cost, `${position}, tier ${tier + 1} cost`))
      };
    }
    if (kind === 'capacity') return { ...base, kind, unit: label(input.unit, `${position}: unit`), rows: rows as number[] };
    return { ...base, kind, rows } as StoredResourceTable;
  });

/**
 * The stored tables fitted to a new maxTier: slots rows widened with 0 or
 * trimmed, pool costs widened with the last cost or trimmed. Refused while a
 * table uses a tier above it (slots with uses above it, singleTier rows at a
 * tier above it).
 */
const fitTablesToTier = (tables: StoredResourceTable[], maxTier: number): StoredResourceTable[] =>
  tables.map((table) => {
    if (table.kind === 'slots') {
      table.rows.forEach((row, level) => {
        const used = row.findIndex((uses, tier) => tier >= maxTier && uses > 0);
        if (used !== -1) {
          throw new AppError(`"${table.name}" has tier ${used + 1} uses at level ${level + 1}`, 400);
        }
      });
      return { ...table, rows: table.rows.map((row) => fitTierWidth(row, maxTier)) };
    }
    if (table.kind === 'singleTier') {
      const above = table.rows.findIndex((row) => row.tier > maxTier);
      if (above !== -1) throw new AppError(`"${table.name}" uses tier ${table.rows[above].tier} at level ${above + 1}`, 400);
      return table;
    }
    if (table.kind === 'pool') {
      const last = table.tierCosts[table.tierCosts.length - 1] ?? 0;
      return { ...table, tierCosts: Array.from({ length: maxTier }, (_, tier) => table.tierCosts[tier] ?? last) };
    }
    return table;
  });

/**
 * Validates a power system create or update body (PowerSystemInput) against
 * its game system's maxLevel. A create needs a name; labels, maxTier, rules
 * and formulas left out of a create get the 5e defaults, lists start empty.
 * Fields left out of an update keep their stored values. List saves replace
 * the stored list (ids kept; removing an item in use is refused). Lowering
 * maxTier is refused while anything uses a tier above it. The controller
 * checks the name is free.
 */
/** Throws a 400 unless every table's recharge is an item of the system's recharges list */
const assertRecharges = async (systemId: Types.ObjectId, tables: StoredResourceTable[]): Promise<void> => {
  const SystemListItem = require('../models/systemListItemModel');
  const ids = [...new Set(tables.map((table) => table.recharge.toString()))];
  const found = await SystemListItem.countDocuments({ _id: { $in: ids }, system: systemId, kind: 'recharges' });
  if (found !== ids.length) throw new AppError("Each resource table's recharge must be one of this system's recharges", 400);
};

export const parsePowerSystemInput = async (
  body: unknown,
  systemId: Types.ObjectId,
  maxLevel: number,
  stored?: StoredPowerSystem
): Promise<PowerSystemChanges> => {
  const input = (body ?? {}) as Fields;
  const has = (field: string) => input[field] !== undefined;
  const problems = new FieldErrors();
  const changes: PowerSystemChanges = {};

  if (has('name')) {
    await problems.check('name', () => {
      changes.name = text(input.name, POWER_SYSTEM_NAME_MAX_LENGTH, 'name', POWER_SYSTEM_NAME_MIN_LENGTH);
    });
  } else if (!stored) {
    problems.add('name', 'A power system must have a name');
  }

  if (has('description')) await problems.check('description', () => { changes.description = parseRichText(input.description, 'description') ?? ''; });

  if (has('labels')) await problems.check('labels', () => { changes.labels = parseLabels(input.labels); });
  else if (!stored) changes.labels = DEFAULT_LABELS;

  if (has('rules')) await problems.check('rules', () => { changes.rules = parseRules(input.rules); });
  else if (!stored) changes.rules = DEFAULT_RULES;

  if (has('formulas')) await problems.check('formulas', () => { changes.formulas = parseFormulas(input.formulas); });
  else if (!stored) changes.formulas = DEFAULT_FORMULAS;

  if (has('order')) await problems.check('order', () => { changes.order = wholeNumber(input.order, 0, RESOURCE_VALUE_MAX, 'order'); });

  const storedMaxTier = stored?.maxTier ?? DEFAULT_MAX_TIER;
  const maxTier = has('maxTier')
    ? ((await problems.check('maxTier', () => wholeNumber(input.maxTier, MAX_TIER_MIN, MAX_TIER_MAX, 'maxTier'))) ?? storedMaxTier)
    : storedMaxTier;
  if (has('maxTier') || !stored) changes.maxTier = maxTier;
  if (stored && maxTier < storedMaxTier) {
    await problems.check('maxTier', async () => {
      for (const usage of TIER_USAGES) {
        const found = await usage.findAbove(stored._id, maxTier);
        if (found.length) {
          throw new AppError(`Can't lower the max tier to ${maxTier}: ${usage.label} use higher tiers: ${found.join(', ')}`, 400);
        }
      }
    });
  }

  if (has('categories')) {
    await problems.check('categories', async () => {
      changes.categories = parseCategories(input.categories, stored?.categories ?? []);
      if (stored) await assertRemovedUnused('categories', stored.categories, changes.categories);
    });
  } else if (!stored) {
    changes.categories = [];
  }

  if (has('components')) {
    await problems.check('components', async () => {
      changes.components = parseComponents(input.components, stored?.components ?? []);
      if (stored) await assertRemovedUnused('components', stored.components, changes.components);
    });
  } else if (!stored) {
    changes.components = [];
  }

  let tables = stored?.resourceTables ?? [];
  if (has('resourceTables')) {
    await problems.check('resourceTables', async () => {
      tables = parseResourceTables(input.resourceTables, stored?.resourceTables ?? [], maxLevel, maxTier);
      await assertRecharges(systemId, tables);
      if (stored) await assertRemovedUnused('resourceTables', stored.resourceTables, tables);
      changes.resourceTables = tables;
    });
  } else if (!stored) {
    changes.resourceTables = [];
  } else if (maxTier !== storedMaxTier) {
    try {
      tables = fitTablesToTier(stored.resourceTables, maxTier);
      changes.resourceTables = tables;
    } catch (error) {
      problems.add('maxTier', `Can't lower the max tier to ${maxTier}: ${(error as Error).message}`);
    }
  }

  let multiclassTable = stored?.multiclassTable ?? null;
  if (has('multiclassTable')) {
    await problems.check('multiclassTable', () => {
      const id = input.multiclassTable;
      if (id !== null && (typeof id !== 'string' || !isHexId(id))) {
        throw new AppError('multiclassTable must be a resource table id or null', 400);
      }
      multiclassTable = id === null ? null : new Types.ObjectId(id as string);
      changes.multiclassTable = multiclassTable;
    });
  } else if (!stored) {
    changes.multiclassTable = null;
  }
  if (multiclassTable && !tables.some((table) => table._id.equals(multiclassTable!))) {
    problems.add('multiclassTable', "The multiclass table must be one of this power system's resource tables");
  }
  // The checks below compare the fields with what uses them: only once every field is valid
  problems.throwIfAny();

  // Turning off a rule (or tier 0) roles and subroles cast with is refused
  if (stored && (changes.rules || changes.labels)) {
    await assertCastingRulesHold(stored._id, changes.rules ?? stored.rules, changes.labels ?? stored.labels);
  }
  // and so is turning off what powers use (tier 0, rituals, a component's cost, ...)
  if (stored && (changes.rules || changes.labels || changes.components || changes.resourceTables)) {
    await assertPowersFitPowerSystem(stored._id, {
      rules: changes.rules ?? stored.rules,
      labels: changes.labels ?? stored.labels,
      components: changes.components ?? stored.components,
      resourceTables: changes.resourceTables ?? stored.resourceTables
    });
  }

  return changes;
};

/**
 * Fits every power system's resource table rows in a game system to a new
 * max level (see fitTableToLevels). Called with the system update.
 */
export const fitPowerSystemTables = async (
  systemId: Types.ObjectId,
  maxLevel: number,
  session?: ClientSession
): Promise<void> => {
  const PowerSystem = require('../models/powerSystemModel');
  const powerSystems: Array<{ _id: Types.ObjectId; resourceTables: StoredResourceTable[] }> = await PowerSystem.find(
    { system: systemId, 'resourceTables.0': { $exists: true } },
    'resourceTables',
    { session }
  ).lean();
  const updates = powerSystems.map((powerSystem) => ({
    updateOne: {
      filter: { _id: powerSystem._id },
      update: { $set: { resourceTables: powerSystem.resourceTables.map((table) => fitTableToLevels(table, maxLevel)) } }
    }
  }));
  if (updates.length) await PowerSystem.bulkWrite(updates, { session });
};
