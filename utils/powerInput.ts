import { Types } from 'mongoose';
import {
  AreaMeasurement,
  PowerAttack,
  PowerDurationType,
  PowerEffectKind,
  PowerRangeType,
  PowerRangeUnit,
  PowerSaveEffect,
  PowerSystemLabels,
  PowerSystemRules,
  SystemListKind,
  SystemUnits,
  TimeUnitKind
} from '@mod20/types';
import { OrderedImage, parseOrderedImages } from './mediaInput';
import { assertMediaInSystem } from './mediaRefs';
import { findPowerGrantUsers } from './powerGrantRefs';
import { parseRichText } from './richText';
import { isHexId } from './objectId';

import { atField, FieldErrors } from './fieldErrors';

const AppError = require('./appError');

export const POWER_NAME_MIN_LENGTH = 2;
export const POWER_NAME_MAX_LENGTH = 60;
export const POWER_AMOUNT_MAX = 999; // Casting time and duration amounts, resource costs
export const POWER_DISTANCE_MAX = 99999; // Ranges and area measurements, in the system's units
export const TRIGGER_MAX_LENGTH = 300;
export const POWER_EFFECTS_MAX = 6;
export const DICE_COUNT_MAX = 99;
export const DICE_SIDES_MIN = 2;
export const DICE_SIDES_MAX = 100;
export const FLAT_AMOUNT_MAX = 999;
export const COMPONENT_DETAILS_MAX_LENGTH = 500;
export const COMPONENT_COST_MAX = 999999;
export const RANGE_TYPES: readonly PowerRangeType[] = ['self', 'touch', 'distance', 'sight', 'unlimited', 'special'];
export const DURATION_TYPES: readonly PowerDurationType[] = ['instantaneous', 'time', 'untilDispelled', 'special'];
export const POWER_ATTACKS: readonly PowerAttack[] = ['melee', 'ranged'];
export const RANGE_UNITS: readonly PowerRangeUnit[] = ['distance', 'longDistance'];
export const EFFECT_KINDS: readonly PowerEffectKind[] = ['damage', 'healing'];
export const SAVE_EFFECTS: readonly PowerSaveEffect[] = ['none', 'half', 'special'];
const EFFECT_FIELDS = ['kind', 'dice', 'addAbility', 'damageTypes', 'perHigherTier', 'atLevels'];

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

/** A damage or healing effect as stored */
export interface StoredPowerEffect {
  kind: PowerEffectKind;
  dice: string | number;
  addAbility: boolean;
  damageTypes: Array<string | Types.ObjectId>;
  perHigherTier?: string | number;
  atLevels: Array<{ level: number; dice: string | number }>;
}

/** The stored power an update is checked against */
export interface StoredPower {
  _id: Types.ObjectId;
  powerSystem: Types.ObjectId;
  tier: number;
  higherTiers?: string;
  tierZeroUpgrade?: string;
  effects: StoredPowerEffect[];
  savingThrow: Types.ObjectId | null;
  saveEffect: PowerSaveEffect | null;
}

/** What of the game system a power is checked against */
interface SystemContext {
  gameplay: {
    maxLevel: number;
    units: SystemUnits;
    currencies: Array<{ _id: Types.ObjectId }>;
  };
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

/** A list item of the system's kind, with its fields (a time unit's timeKind, a shape's measurements) */
const findListItem = async (
  systemId: Types.ObjectId,
  kind: SystemListKind,
  id: unknown,
  label: string
): Promise<{ _id: Types.ObjectId; name: string; timeKind?: TimeUnitKind; measurements?: AreaMeasurement[] }> => {
  const SystemListItem = require('../models/systemListItemModel');
  const item = isId(id)
    ? await SystemListItem.findOne({ _id: id, system: systemId, kind }, 'name timeKind measurements').lean()
    : null;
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

const isBlank = (value: unknown) => value === undefined || value === null || value === '';

/**
 * A casting time. An action or reaction unit can have a trigger (when it is
 * taken); a reaction needs one. A length of time (10 Minutes) has none.
 */
const parseCastingTime = async (raw: unknown, systemId: Types.ObjectId) => {
  const input = asObject(raw, 'castingTime');
  const amount = whole(input.amount, 1, POWER_AMOUNT_MAX, 'castingTime.amount');
  const unit = await findListItem(systemId, 'time-units', input.unit, 'castingTime.unit');
  if (unit.timeKind === 'length') {
    if (!isBlank(input.trigger)) throw new AppError(`castingTime.trigger is for actions and reactions, not ${unit.name}`, 400);
    return { amount, unit: unit._id.toString() };
  }
  if (isBlank(input.trigger)) {
    if (unit.timeKind === 'reaction') throw new AppError(`A ${unit.name} needs its trigger (castingTime.trigger)`, 400);
    return { amount, unit: unit._id.toString() };
  }
  return { amount, unit: unit._id.toString(), trigger: text(input.trigger, TRIGGER_MAX_LENGTH, 'castingTime.trigger') };
};

/** A range; a distance is in the system's distance or long distance unit */
const parseRange = (raw: unknown, units: SystemUnits) => {
  const input = asObject(raw, 'range');
  const type = input.type as PowerRangeType;
  if (!RANGE_TYPES.includes(type)) throw new AppError(`range.type must be one of ${RANGE_TYPES.join(', ')}`, 400);
  if (type !== 'distance') {
    if (!isBlank(input.distance) || !isBlank(input.unit)) throw new AppError('range.distance and unit are only for a distance range', 400);
    return { type };
  }
  const distance = whole(input.distance, 1, POWER_DISTANCE_MAX, 'range.distance');
  const unit = input.unit as PowerRangeUnit;
  if (!RANGE_UNITS.includes(unit)) throw new AppError('range.unit must be "distance" or "longDistance"', 400);
  if (unit === 'longDistance' && !units.longDistance) {
    throw new AppError("range.unit: this system has no long distance unit; add one in the system's units", 400);
  }
  return { type, distance, unit };
};

/** An area: a shape of the system, with exactly the measurements it lists */
const parseArea = async (raw: unknown, systemId: Types.ObjectId) => {
  const area = asObject(raw, 'area');
  const shape = await findListItem(systemId, 'area-shapes', area.shape, 'area.shape');
  const needed = shape.measurements ?? [];
  const input = asObject(area.measurements, 'area.measurements');
  const extra = Object.keys(input).find((key) => !needed.includes(key as AreaMeasurement));
  if (extra) throw new AppError(`A ${shape.name} has no ${extra}; it measures ${needed.join(' and ')}`, 400, `measurements.${extra}`);
  const measurements: Partial<Record<AreaMeasurement, number>> = {};
  for (const measurement of needed) {
    measurements[measurement] = atField(`measurements.${measurement}`, () =>
      whole(input[measurement], 1, POWER_DISTANCE_MAX, `A ${shape.name}'s ${measurement}`)
    );
  }
  return { shape: shape._id.toString(), measurements };
};

/** Dice ("8d6": 1 to 99 dice of 2 to 100 sides) or a flat number (1 to 999) */
const parseDice = (value: unknown, label: string): string | number => {
  if (typeof value === 'number') return whole(value, 1, FLAT_AMOUNT_MAX, label);
  const match = typeof value === 'string' ? /^(\d+)d(\d+)$/.exec(value.trim()) : null;
  const count = Number(match?.[1]);
  const sides = Number(match?.[2]);
  if (!match || count < 1 || count > DICE_COUNT_MAX || sides < DICE_SIDES_MIN || sides > DICE_SIDES_MAX) {
    throw new AppError(
      `${label} must be dice such as "8d6" (1 to ${DICE_COUNT_MAX} dice of ${DICE_SIDES_MIN} to ${DICE_SIDES_MAX} sides) or a number from 1 to ${FLAT_AMOUNT_MAX}`,
      400
    );
  }
  return `${count}d${sides}`;
};

/**
 * Damage and healing effects, at most 6. Damage has one or more of the
 * system's damage types (more than one: the caster picks), healing none.
 * atLevels are ascending levels from 2 to the max level; the tier rules
 * (perHigherTier for tier 1 and up, atLevels for tier 0) are checked against
 * the final tier by parsePowerInput.
 */
const parseEffects = async (raw: unknown, systemId: Types.ObjectId, maxLevel: number): Promise<StoredPowerEffect[]> => {
  if (!Array.isArray(raw) || raw.length > POWER_EFFECTS_MAX) {
    throw new AppError(`effects must be a list of at most ${POWER_EFFECTS_MAX}`, 400);
  }
  const effects: StoredPowerEffect[] = [];
  for (const [index, entry] of raw.entries()) {
    effects.push(
      await atField(String(index), async () => {
        const position = `Effect ${index + 1}`;
        const input = asObject(entry, position);
        const unknown = Object.keys(input).find((key) => !EFFECT_FIELDS.includes(key));
        if (unknown) throw new AppError(`${position}: unknown field ${unknown}`, 400, unknown);

        const kind = input.kind as PowerEffectKind;
        if (!EFFECT_KINDS.includes(kind)) throw new AppError(`${position}: kind must be "damage" or "healing"`, 400, 'kind');
        const dice = atField('dice', () => parseDice(input.dice, `${position}: dice`));
        const addAbility = input.addAbility ?? false;
        if (typeof addAbility !== 'boolean') throw new AppError(`${position}: addAbility must be true or false`, 400, 'addAbility');

        const damageTypes = await atField('damageTypes', () =>
          assertListItems(systemId, 'damage-types', input.damageTypes ?? [], `${position}: damageTypes`)
        );
        if (kind === 'damage' && !damageTypes.length) {
          throw new AppError(`${position}: damage needs a damage type (more than one lets the caster pick)`, 400, 'damageTypes');
        }
        if (kind === 'healing' && damageTypes.length) {
          throw new AppError(`${position}: healing has no damage types`, 400, 'damageTypes');
        }

        const effect: StoredPowerEffect = { kind, dice, addAbility, damageTypes, atLevels: [] };
        if (!isBlank(input.perHigherTier)) {
          effect.perHigherTier = atField('perHigherTier', () => parseDice(input.perHigherTier, `${position}: perHigherTier`));
        }
        if (input.atLevels !== undefined) {
          effect.atLevels = atField('atLevels', () => {
            if (!Array.isArray(input.atLevels)) throw new AppError(`${position}: atLevels must be a list`, 400);
            let previous = 1;
            return input.atLevels.map((step: unknown, stepIndex: number) =>
              atField(String(stepIndex), () => {
                const values = asObject(step, `${position}: atLevels ${stepIndex + 1}`);
                const level = atField('level', () =>
                  whole(values.level, previous + 1, maxLevel, `${position}: each atLevels level (ascending, up to the max level)`)
                );
                previous = level;
                return { level, dice: atField('dice', () => parseDice(values.dice, `${position}: atLevels dice`)) };
              })
            );
          });
        }
        return effect;
      })
    );
  }
  return effects;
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

const parseComponents = (raw: unknown, system: SystemContext, powerSystem: PowerSystemContext) => {
  if (!Array.isArray(raw)) throw new AppError('components must be a list', 400);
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
      const currency = system.gameplay.currencies.find((item) => isId(cost.currency) && item._id.equals(cost.currency));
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
 * - castingTime.trigger on actions and reactions, required for reactions
 * - range.unit: distance, or longDistance when the system has that unit
 * - area: exactly its shape's measurements
 * - effects (see parseEffects): perHigherTier for tier 1 and up, atLevels for
 *   tier 0. With effects, damageTypes comes from them and isn't sent.
 * - saveEffect only with a savingThrow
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
  const System = require('../models/systemModel');
  const system: SystemContext = await System.findById(systemId, 'gameplay.maxLevel gameplay.units gameplay.currencies', {
    skipPopulation: true
  }).lean();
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
  if (has('range')) await problems.check('range', () => { changes.$set.range = parseRange(input.range, system.gameplay.units); });

  if (input.area === null) {
    changes.$unset.area = '';
  } else if (has('area')) {
    await problems.check('area', async () => { changes.$set.area = await parseArea(input.area, systemId); });
  }

  if (has('components')) await problems.check('components', () => { changes.$set.components = parseComponents(input.components, system, powerSystem); });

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

  if (has('effects')) {
    await problems.check('effects', async () => {
      changes.$set.effects = await parseEffects(input.effects, systemId, system.gameplay.maxLevel);
    });
  }
  const effects = (changes.$set.effects as StoredPowerEffect[] | undefined) ?? stored?.effects ?? [];
  if (has('damageTypes')) {
    await problems.check('damageTypes', async () => {
      if (effects.length) throw new AppError("damageTypes comes from the power's effects; leave it out", 400);
      changes.$set.damageTypes = await assertListItems(systemId, 'damage-types', input.damageTypes, 'damageTypes');
    });
  } else if (changes.$set.effects && effects.length) {
    // Filled from the effects, each type once, in order
    changes.$set.damageTypes = [...new Set(effects.flatMap((effect) => effect.damageTypes.map(String)))];
  }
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

  if (input.saveEffect === null) {
    changes.$set.saveEffect = null;
  } else if (has('saveEffect')) {
    await problems.check('saveEffect', () => {
      if (!SAVE_EFFECTS.includes(input.saveEffect as PowerSaveEffect)) {
        throw new AppError('saveEffect must be "none", "half", "special" or null', 400);
      }
      changes.$set.saveEffect = input.saveEffect;
    });
  }
  const savingThrow = 'savingThrow' in changes.$set ? changes.$set.savingThrow : stored?.savingThrow ?? null;
  const saveEffect = 'saveEffect' in changes.$set ? changes.$set.saveEffect : stored?.saveEffect ?? null;
  if (saveEffect && !savingThrow && !problems.has('savingThrow')) {
    problems.add('saveEffect', 'saveEffect says what a successful save does, so it needs a savingThrow (or send saveEffect: null)');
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
  // and so do the effects' scaling: per higher tier for 1 and up, at levels for 0
  if (tier !== undefined && !problems.has('effects')) {
    effects.forEach((effect, index) => {
      if (tier === 0 && effect.perHigherTier !== undefined) {
        problems.add(`effects.${index}.perHigherTier`, `Effect ${index + 1}: perHigherTier is for tier 1 and up; a tier 0 power scales with atLevels`);
      }
      if (tier > 0 && effect.atLevels.length) {
        problems.add(`effects.${index}.atLevels`, `Effect ${index + 1}: atLevels is for tier 0 powers; a higher tier scales with perHigherTier`);
      }
    });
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
