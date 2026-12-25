import { Types } from 'mongoose';
import {
  PowerAttack,
  PowerDurationType,
  PowerRangeType,
  PowerSystemLabels,
  PowerSystemRules,
  SystemListKind,
  TimeUnitKind
} from '@mod20/types';
import { OrderedImage, parseOrderedImages } from './mediaInput';
import { assertMediaInSystem } from './mediaRefs';
import { findPowerGrantUsers } from './powerGrantRefs';
import { parseRichText } from './richText';
import { isHexId } from './objectId';

import { FieldErrors } from './fieldErrors';

const AppError = require('./appError');

export const POWER_NAME_MIN_LENGTH = 2;
export const POWER_NAME_MAX_LENGTH = 60;
export const POWER_AMOUNT_MAX = 999; // Casting time and duration amounts, resource costs
export const POWER_DISTANCE_MAX = 99999; // Ranges and area sizes, in the system's distance unit
export const REACTION_TRIGGER_MAX_LENGTH = 300;
export const COMPONENT_DETAILS_MAX_LENGTH = 500;
export const COMPONENT_COST_MAX = 999999;
export const RANGE_TYPES: readonly PowerRangeType[] = ['self', 'touch', 'distance', 'sight', 'unlimited', 'special'];
export const DURATION_TYPES: readonly PowerDurationType[] = ['instantaneous', 'time', 'untilDispelled', 'special'];
export const POWER_ATTACKS: readonly PowerAttack[] = ['melee', 'ranged'];

/** The power system a power is checked against, as stored */
export interface PowerSystemContext {
  _id: Types.ObjectId;
  name: string;
  labels: PowerSystemLabels;
  rules: PowerSystemRules;
  maxTier: number;
  categories: Array<{ _id: Types.ObjectId; name: string }>;
  components: Array<{
    _id: Types.ObjectId;
    name: string;
    hasDetails: boolean;
    hasCost: boolean;
    canBeConsumed: boolean;
  }>;
  resourceTables: Array<{ kind: string }>;
}

/** The stored power an update is checked against */
export interface StoredPower {
  _id: Types.ObjectId;
  powerSystem: Types.ObjectId;
  tier: number;
  higherTiers?: string;
  tierZeroUpgrade?: string;
}

type StoredComponentUse = {
  component: string;
  details?: string;
  cost?: { amount: number; currency: string };
  consumed?: boolean;
};

/** What a power create or update saves, as a Mongo update */
export interface PowerChanges {
  $set: Record<string, unknown> & { components?: StoredComponentUse[]; images?: OrderedImage[] };
  $unset: Record<string, ''>;
}

type Fields = Record<string, unknown>;

const isId = (value: unknown): value is string => typeof value === 'string' && isHexId(value);

const asObject = (raw: unknown, label: string): Fields => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new AppError(`${label} must be an object`, 400);
  return raw as Fields;
};

const whole = (value: unknown, min: number, max: number, label: string): number => {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    throw new AppError(`${label} must be a whole number from ${min} to ${max}`, 400);
  }
  return value as number;
};

const text = (value: unknown, max: number, label: string): string => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (!trimmed || trimmed.length > max) throw new AppError(`${label} must have 1 to ${max} characters`, 400);
  return trimmed;
};

const idList = (value: unknown, label: string): string[] => {
  if (!Array.isArray(value) || !value.every(isId) || new Set(value).size !== value.length) {
    throw new AppError(`${label} must be a list of distinct ids`, 400);
  }
  return value;
};

/** A list item of the system's kind, with its fields (a time unit's timeKind) */
const findListItem = async (
  systemId: Types.ObjectId,
  kind: SystemListKind,
  id: unknown,
  label: string
): Promise<{ _id: Types.ObjectId; name: string; timeKind?: TimeUnitKind }> => {
  const SystemListItem = require('../models/systemListItemModel');
  const item = isId(id) ? await SystemListItem.findOne({ _id: id, system: systemId, kind }, 'name timeKind').lean() : null;
  if (!item) throw new AppError(`${label} must be one of this system's ${kind}`, 400);
  return item;
};

const assertListItems = async (systemId: Types.ObjectId, kind: SystemListKind, raw: unknown, label: string) => {
  const ids = idList(raw, label);
  if (!ids.length) return ids;
  const SystemListItem = require('../models/systemListItemModel');
  if ((await SystemListItem.countDocuments({ _id: { $in: ids }, system: systemId, kind })) !== ids.length) {
    throw new AppError(`${label} must be this system's ${kind}`, 400);
  }
  return ids;
};

/**
 * Validates the roles and subroles whose lists a power is on: roles of the
 * system that cast with its power system, and subroles that do, or whose
 * role does (a domain's spells)
 */
const parseLists = async (
  input: Fields,
  systemId: Types.ObjectId,
  powerSystem: PowerSystemContext,
  changes: PowerChanges
) => {
  const Role = require('../models/roleModel');
  const Subrole = require('../models/subroleModel');
  const problems = new FieldErrors();
  if (input.roles !== undefined) {
    await problems.check('roles', async () => {
      const ids = idList(input.roles, 'roles');
      const found = await Role.countDocuments({ _id: { $in: ids }, system: systemId, 'casting.powerSystem': powerSystem._id });
      if (found !== ids.length) throw new AppError(`roles must be this system's roles that cast with ${powerSystem.name}`, 400);
      changes.$set.roles = ids;
    });
  }
  if (input.subroles !== undefined) await problems.check('subroles', async () => {
    const ids = idList(input.subroles, 'subroles');
    const subroles: Array<{ _id: Types.ObjectId; role: Types.ObjectId; casting: Array<{ powerSystem: Types.ObjectId }> }> =
      await Subrole.find({ _id: { $in: ids }, system: systemId }, 'role casting.powerSystem', { skipPopulation: true }).lean();
    const castingRoles = new Set(
      (
        await Role.find({ _id: { $in: subroles.map((subrole) => subrole.role) }, 'casting.powerSystem': powerSystem._id }, '_id', {
          skipPopulation: true
        }).lean()
      ).map((role: { _id: Types.ObjectId }) => role._id.toString())
    );
    const valid = subroles.filter(
      (subrole) =>
        subrole.casting.some((entry) => entry.powerSystem.equals(powerSystem._id)) || castingRoles.has(subrole.role.toString())
    );
    if (valid.length !== ids.length) {
      throw new AppError(`subroles must be this system's subroles that cast with ${powerSystem.name}, or whose role does`, 400);
    }
    changes.$set.subroles = ids;
  });
  problems.throwIfAny();
};

const parseCastingTime = async (raw: unknown, systemId: Types.ObjectId) => {
  const input = asObject(raw, 'castingTime');
  const amount = whole(input.amount, 1, POWER_AMOUNT_MAX, 'castingTime.amount');
  const unit = await findListItem(systemId, 'time-units', input.unit, 'castingTime.unit');
  if (unit.timeKind === 'reaction') {
    return {
      amount,
      unit: unit._id.toString(),
      reactionTrigger: text(input.reactionTrigger, REACTION_TRIGGER_MAX_LENGTH, 'castingTime.reactionTrigger')
    };
  }
  if (input.reactionTrigger !== undefined && input.reactionTrigger !== null && input.reactionTrigger !== '') {
    throw new AppError(`castingTime.reactionTrigger is only for reactions, not ${unit.name}`, 400);
  }
  return { amount, unit: unit._id.toString() };
};

const parseRange = (raw: unknown) => {
  const input = asObject(raw, 'range');
  const type = input.type as PowerRangeType;
  if (!RANGE_TYPES.includes(type)) throw new AppError(`range.type must be one of ${RANGE_TYPES.join(', ')}`, 400);
  if (type === 'distance') return { type, distance: whole(input.distance, 1, POWER_DISTANCE_MAX, 'range.distance') };
  if (input.distance !== undefined && input.distance !== null) throw new AppError('range.distance is only for a distance range', 400);
  return { type };
};

const parseDuration = async (raw: unknown, systemId: Types.ObjectId, powerSystem: PowerSystemContext) => {
  const input = asObject(raw, 'duration');
  const type = input.type as PowerDurationType;
  if (!DURATION_TYPES.includes(type)) throw new AppError(`duration.type must be one of ${DURATION_TYPES.join(', ')}`, 400);
  const concentration = input.concentration ?? false;
  if (typeof concentration !== 'boolean') throw new AppError('duration.concentration must be true or false', 400);
  if (concentration && !powerSystem.rules.concentration.enabled) {
    throw new AppError(`${powerSystem.name} has no ${powerSystem.rules.concentration.label.toLowerCase()}`, 400);
  }
  if (type !== 'time') {
    if (input.amount !== undefined || input.unit !== undefined) throw new AppError('duration amount and unit are only for a time duration', 400);
    return { type, concentration };
  }
  const amount = whole(input.amount, 1, POWER_AMOUNT_MAX, 'duration.amount');
  const unit = await findListItem(systemId, 'time-units', input.unit, 'duration.unit');
  if (unit.timeKind !== 'length') throw new AppError(`duration.unit must be a length of time, not ${unit.name}`, 400);
  return { type, amount, unit: unit._id.toString(), concentration };
};

const parseComponents = async (raw: unknown, systemId: Types.ObjectId, powerSystem: PowerSystemContext) => {
  if (!Array.isArray(raw)) throw new AppError('components must be a list', 400);
  const System = require('../models/systemModel');
  const system: { gameplay: { currencies: Array<{ _id: Types.ObjectId }> } } | null = await System.findById(
    systemId,
    'gameplay.currencies',
    { skipPopulation: true }
  ).lean();
  const seen = new Set<string>();

  return raw.map((entry: unknown, index: number): StoredComponentUse => {
    const input = asObject(entry, `Component ${index + 1}`);
    const component = powerSystem.components.find((item) => isId(input.component) && item._id.equals(input.component));
    if (!component) throw new AppError(`Component ${index + 1} must be one of ${powerSystem.name}'s components`, 400);
    if (seen.has(component._id.toString())) throw new AppError(`${component.name} is listed twice`, 400);
    seen.add(component._id.toString());
    const use: StoredComponentUse = { component: component._id.toString() };

    if (input.details !== undefined && input.details !== null && input.details !== '') {
      if (!component.hasDetails) throw new AppError(`${component.name} has no details`, 400);
      use.details = text(input.details, COMPONENT_DETAILS_MAX_LENGTH, `${component.name}: details`);
    }
    if (input.cost !== undefined && input.cost !== null) {
      if (!component.hasCost) throw new AppError(`${component.name} has no cost`, 400);
      const cost = asObject(input.cost, `${component.name}: cost`);
      const amount = whole(cost.amount, 1, COMPONENT_COST_MAX, `${component.name}: cost.amount`);
      const currency = system?.gameplay.currencies.find((item) => isId(cost.currency) && item._id.equals(cost.currency));
      if (!currency) throw new AppError(`${component.name}: cost must be in one of this system's currencies`, 400);
      use.cost = { amount, currency: currency._id.toString() };
    }
    if (input.consumed !== undefined && input.consumed !== null) {
      if (typeof input.consumed !== 'boolean') throw new AppError(`${component.name}: consumed must be true or false`, 400);
      if (input.consumed && !component.canBeConsumed) throw new AppError(`${component.name} can't be consumed`, 400);
      if (input.consumed) use.consumed = true;
    }
    return use;
  });
};

// Rich text; null or an empty editor removes it
const optionalRichText = (input: Fields, field: string, changes: PowerChanges) => {
  if (input[field] === undefined) return;
  const value = input[field] === null ? undefined : parseRichText(input[field], field);
  if (value) changes.$set[field] = value;
  else changes.$unset[field] = '';
};

/**
 * Validates a power create or update body (PowerInput) against its game
 * system and power system. Only the fields below are read. A create needs
 * a name, tier, castingTime, range and duration, and a category when the
 * power system has categories; the power system can't change on an update.
 * The controller resolves the power system and checks the name is free.
 * - tier: 0 to maxTier; 0 only with a tier 0. higherTiers is for tier 1 and
 *   up, tierZeroUpgrade for tier 0 only.
 * - ritual only with rituals, duration.concentration only with concentration
 * - resourceCost only when the power system has a pool or capacity table
 * - components: the power system's, each with details, cost and consumed
 *   only where the component allows them
 */
export const parsePowerInput = async (
  body: unknown,
  systemId: Types.ObjectId,
  powerSystem: PowerSystemContext,
  stored?: StoredPower
): Promise<PowerChanges> => {
  const input = (body ?? {}) as Fields;
  const has = (field: string) => input[field] !== undefined;
  const problems = new FieldErrors();
  const changes: PowerChanges = { $set: {}, $unset: {} };
  const required = (field: string) => {
    if (!stored && !has(field)) problems.add(field, `A power must have ${field === 'castingTime' ? 'a casting time' : `a ${field}`}`);
  };

  if (stored && has('powerSystem') && String(input.powerSystem) !== stored.powerSystem.toString()) {
    throw new AppError("A power's power system can't change", 400);
  }

  required('name');
  if (has('name')) {
    await problems.check('name', () => {
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (name.length < POWER_NAME_MIN_LENGTH || name.length > POWER_NAME_MAX_LENGTH) {
        throw new AppError(`A power name must have ${POWER_NAME_MIN_LENGTH} to ${POWER_NAME_MAX_LENGTH} characters`, 400);
      }
      changes.$set.name = name;
    });
  }

  required('tier');
  if (has('tier')) {
    await problems.check('tier', () => {
      const tier = whole(input.tier, 0, powerSystem.maxTier, 'tier');
      if (tier === 0 && !powerSystem.labels.tierZero) throw new AppError(`${powerSystem.name} has no tier 0`, 400);
      changes.$set.tier = tier;
    });
  }

  if (has('category')) {
    await problems.check('category', () => {
      const category = powerSystem.categories.find((item) => isId(input.category) && item._id.equals(input.category));
      if (!category) throw new AppError(`category must be one of ${powerSystem.name}'s categories`, 400);
      changes.$set.category = category._id.toString();
    });
  } else if (!stored && powerSystem.categories.length) {
    problems.add('category', 'A power must have a category');
  }

  await problems.check('', () => parseLists(input, systemId, powerSystem, changes));

  for (const field of ['description', 'higherTiers', 'tierZeroUpgrade'] as const) {
    await problems.check(field, () => optionalRichText(input, field, changes));
  }

  if (has('ritual')) {
    await problems.check('ritual', () => {
      if (typeof input.ritual !== 'boolean') throw new AppError('ritual must be true or false', 400);
      if (input.ritual && !powerSystem.rules.ritual.enabled) {
        throw new AppError(`${powerSystem.name} has no ${powerSystem.rules.ritual.label.toLowerCase()}s`, 400);
      }
      changes.$set.ritual = input.ritual;
    });
  }

  required('castingTime');
  if (has('castingTime')) await problems.check('castingTime', async () => { changes.$set.castingTime = await parseCastingTime(input.castingTime, systemId); });

  required('range');
  if (has('range')) await problems.check('range', () => { changes.$set.range = parseRange(input.range); });

  if (input.area === null) {
    changes.$unset.area = '';
  } else if (has('area')) {
    await problems.check('area', async () => {
      const area = asObject(input.area, 'area');
      const shape = await findListItem(systemId, 'area-shapes', area.shape, 'area.shape');
      changes.$set.area = { shape: shape._id.toString(), size: whole(area.size, 1, POWER_DISTANCE_MAX, 'area.size') };
    });
  }

  if (has('components')) await problems.check('components', async () => { changes.$set.components = await parseComponents(input.components, systemId, powerSystem); });

  required('duration');
  if (has('duration')) await problems.check('duration', async () => { changes.$set.duration = await parseDuration(input.duration, systemId, powerSystem); });

  if (input.resourceCost === null) {
    changes.$unset.resourceCost = '';
  } else if (has('resourceCost')) {
    await problems.check('resourceCost', () => {
      if (!powerSystem.resourceTables.some((table) => table.kind === 'pool' || table.kind === 'capacity')) {
        throw new AppError(`${powerSystem.name} has no pool or capacity tables, so powers have no resource cost`, 400);
      }
      changes.$set.resourceCost = whole(input.resourceCost, 0, POWER_AMOUNT_MAX, 'resourceCost');
    });
  }

  if (has('damageTypes')) await problems.check('damageTypes', async () => { changes.$set.damageTypes = await assertListItems(systemId, 'damage-types', input.damageTypes, 'damageTypes'); });
  if (has('conditions')) await problems.check('conditions', async () => { changes.$set.conditions = await assertListItems(systemId, 'conditions', input.conditions, 'conditions'); });

  if (input.savingThrow === null) {
    changes.$set.savingThrow = null;
  } else if (has('savingThrow')) {
    await problems.check('savingThrow', async () => {
      const Ability = require('../models/abilityModel');
      if (!isId(input.savingThrow) || !(await Ability.exists({ _id: input.savingThrow, system: systemId }))) {
        throw new AppError("savingThrow must be one of this system's abilities, or null", 400);
      }
      changes.$set.savingThrow = input.savingThrow;
    });
  }

  if (input.attack === null) {
    changes.$set.attack = null;
  } else if (has('attack')) {
    await problems.check('attack', () => {
      if (!POWER_ATTACKS.includes(input.attack as PowerAttack)) throw new AppError('attack must be "melee", "ranged" or null', 400);
      changes.$set.attack = input.attack;
    });
  }

  if (has('images')) await problems.check('images', () => { changes.$set.images = parseOrderedImages(input.images); });
  await problems.check('', () => assertMediaInSystem(systemId, changes.$set));

  // Tier text follows the tier: higher tiers for 1 and up, the upgrade for 0
  const tier = (changes.$set.tier as number | undefined) ?? stored?.tier;
  const final = (field: 'higherTiers' | 'tierZeroUpgrade') =>
    field in changes.$unset ? undefined : ((changes.$set[field] as string | undefined) ?? stored?.[field]);
  if (tier === 0 && final('higherTiers')) problems.add('higherTiers', 'higherTiers is for tier 1 and up; remove it for a tier 0 power');
  if (tier !== undefined && tier > 0 && final('tierZeroUpgrade')) {
    problems.add('tierZeroUpgrade', 'tierZeroUpgrade is for tier 0 powers only; remove it for a higher tier');
  }

  problems.throwIfAny();
  return changes;
};

/**
 * Throws a 400 naming the powers that rely on what a power system update
 * turns off or removes: tier 0, rituals, concentration, a component's
 * details, cost or consuming, or its last pool or capacity table (resource
 * costs)
 */
export const assertPowersFitPowerSystem = async (
  powerSystemId: Types.ObjectId,
  {
    rules,
    labels,
    components,
    resourceTables
  }: {
    rules: PowerSystemRules;
    labels: PowerSystemLabels;
    components: PowerSystemContext['components'];
    resourceTables: Array<{ kind: string }>;
  }
): Promise<void> => {
  const Power = require('../models/powerModel');
  const componentFlag = (flag: 'hasDetails' | 'hasCost' | 'canBeConsumed') =>
    components.filter((component) => !component[flag]).map((component) => component._id);
  const checks: Array<{ off: boolean; what: string; match: Record<string, unknown> }> = [
    { off: !labels.tierZero, what: 'tier 0', match: { tier: 0 } },
    { off: !rules.ritual.enabled, what: `${rules.ritual.label.toLowerCase()}s`, match: { ritual: true } },
    { off: !rules.concentration.enabled, what: rules.concentration.label.toLowerCase(), match: { 'duration.concentration': true } },
    {
      off: true,
      what: 'component details',
      match: { components: { $elemMatch: { component: { $in: componentFlag('hasDetails') }, details: { $exists: true } } } }
    },
    {
      off: true,
      what: 'component costs',
      match: { components: { $elemMatch: { component: { $in: componentFlag('hasCost') }, cost: { $exists: true } } } }
    },
    {
      off: true,
      what: 'consumed components',
      match: { components: { $elemMatch: { component: { $in: componentFlag('canBeConsumed') }, consumed: true } } }
    },
    {
      off: !resourceTables.some((table) => table.kind === 'pool' || table.kind === 'capacity'),
      what: 'resource costs (the last pool or capacity table)',
      match: { resourceCost: { $exists: true } }
    }
  ];
  for (const { off, what, match } of checks) {
    if (!off) continue;
    const powers: Array<{ name: string }> = await Power.find({ powerSystem: powerSystemId, ...match }, 'name', {
      skipPopulation: true
    })
      .sort({ name: 1 })
      .lean();
    if (powers.length) {
      throw new AppError(`Can't turn off ${what} while these powers use it: ${powers.map((power) => power.name).join(', ')}`, 400);
    }
  }

  // and power grant choices that pick by tier 0 or rituals
  const grantChecks = [
    { off: !labels.tierZero, what: 'tier 0', match: { 'filter.tiers': 0 } },
    { off: !rules.ritual.enabled, what: `${rules.ritual.label.toLowerCase()}s`, match: { 'filter.ritual': true } }
  ];
  for (const { off, what, match } of grantChecks) {
    if (!off) continue;
    const users = await findPowerGrantUsers({ powerSystem: powerSystemId, ...match });
    if (users.length) throw new AppError(`Can't turn off ${what} while power grants choose by it. ${users.join('. ')}.`, 400);
  }
};
