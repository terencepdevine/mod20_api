import { ClientSession, Types } from 'mongoose';
import { ProficiencyGrantInput, SystemHitPoints, SystemMulticlassing, SystemUnits } from '@mod20/types';
import { defaultCurrencies, parseCurrencies, parseUnits, StoredCurrency } from './currencyUnits';
import { NewItem, parseStartingLanguages } from './proficiencyGrants';
import { parseDistance } from './roleColumns';
import { isHexId } from './objectId';

const Ability = require('../models/abilityModel');
const Role = require('../models/roleModel');
const AppError = require('./appError');

export const MAX_LEVEL_MIN = 1;
export const MAX_LEVEL_MAX = 100;
// The range of one level's bonus (a value, not a level)
export const PROFICIENCY_BONUS_MIN = 0;
export const PROFICIENCY_BONUS_MAX = 20;

// 5e defaults: the only place 20 stands for a level. Everything else uses the
// system's gameplay.maxLevel (1 to 100).
export const FIVE_E_MAX_LEVEL = 20;
// A new system's max level
export const DEFAULT_MAX_LEVEL = FIVE_E_MAX_LEVEL;

// Multiclassing: on by default, with the 5e minimum ability score
export const MULTICLASS_SCORE_MIN = 1;
export const MULTICLASS_SCORE_MAX = 30;
export const DEFAULT_MULTICLASSING: SystemMulticlassing = { enabled: true, minimumScore: 13 };

// Hit dice: 1 to 10 sizes from 2 to 100 (5e: d4 to d12)
export const HIT_DIE_MIN = 2;
export const HIT_DIE_MAX = 100;
export const MAX_HIT_DICE = 10;
export const DEFAULT_HIT_DICE = [4, 6, 8, 10, 12];
// How hit points are gained (SystemHitPoints); 5e: max at level 1, then either
export const HIT_POINTS_FIRST_LEVEL: readonly SystemHitPoints['firstLevel'][] = ['max', 'average', 'roll'];
export const HIT_POINTS_PER_LEVEL: readonly SystemHitPoints['perLevel'][] = ['average', 'roll', 'either'];
export const HIT_POINTS_FIXED_MAX = 999;
export const DEFAULT_HIT_POINTS: SystemHitPoints = { firstLevel: 'max', perLevel: 'either' };

export const isHitDie = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= HIT_DIE_MIN && (value as number) <= HIT_DIE_MAX;

export const isMulticlassScore = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= MULTICLASS_SCORE_MIN && (value as number) <= MULTICLASS_SCORE_MAX;

export const isProficiencyBonusValue =(value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= PROFICIENCY_BONUS_MIN && (value as number) <= PROFICIENCY_BONUS_MAX;

/**
 * Fits per-level values to maxLevel: extra levels repeat the last value (or
 * `empty` when there is none), levels past maxLevel are dropped.
 */
export const fitToLevels = <T>(values: T[], maxLevel: number, empty: T): T[] =>
  values.length >= maxLevel
    ? values.slice(0, maxLevel)
    : [...values, ...Array(maxLevel - values.length).fill(values[values.length - 1] ?? empty)];

/**
 * Fits a proficiency bonus progression to maxLevel (see fitToLevels)
 */
export const fitProficiencyBonus = (values: number[], maxLevel: number): number[] =>
  fitToLevels(values, maxLevel, 2);

/**
 * Rewrites every role's distance column values in a system from one distance
 * unit abbreviation to another ("10 ft" -> "10 m"), after the system's unit
 * changes. Numbers are kept; empty values stay empty.
 */
export const renameDistanceUnit = async (
  systemId: Types.ObjectId,
  from: string,
  to: string,
  session?: ClientSession
): Promise<void> => {
  const roles: Array<{ _id: Types.ObjectId; columns: Array<{ format: string; values: string[] }> }> = await Role.find(
    { system: systemId, 'columns.format': 'distance' },
    'columns',
    { skipPopulation: true, session }
  ).lean();

  // Stored distances are "<number> <unit>" (parseDistance)
  const rename = (value: string) => {
    const number = parseDistance(value, from)?.split(' ')[0];
    return number === undefined ? value : `${number} ${to}`;
  };

  const updates = roles.map((role) => ({
    updateOne: {
      filter: { _id: role._id },
      update: {
        $set: Object.fromEntries(
          role.columns
            .map((column, index) => [index, column] as const)
            .filter(([, column]) => column.format === 'distance')
            .map(([index, column]) => [`columns.${index}.values`, column.values.map(rename)])
        )
      }
    }
  }));
  if (updates.length) await Role.bulkWrite(updates, { session });
};

/**
 * Fits every role's class table column values in a system to a new max level
 * (see fitToLevels; a column with no values gets "" at every level).
 * Trimming drops values and never blocks a max level change.
 */
export const fitRoleColumns = async (
  systemId: Types.ObjectId,
  maxLevel: number,
  session?: ClientSession
): Promise<void> => {
  const roles: Array<{ _id: Types.ObjectId; columns: Array<{ values: string[] }> }> = await Role.find(
    { system: systemId, 'columns.0': { $exists: true } },
    'columns',
    { skipPopulation: true, session }
  ).lean();

  const updates = roles
    .map((role) => {
      const fitted = Object.fromEntries(
        role.columns
          .map((column, index) => [index, fitToLevels(column.values, maxLevel, '')] as const)
          .filter(([index, values]) => values.length !== role.columns[index].values.length)
          .map(([index, values]) => [`columns.${index}.values`, values])
      );
      return { role, fitted };
    })
    .filter(({ fitted }) => Object.keys(fitted).length);

  if (!updates.length) return;
  await Role.bulkWrite(
    updates.map(({ role, fitted }) => ({
      updateOne: { filter: { _id: role._id }, update: { $set: fitted } }
    })),
    { session }
  );
};

/**
 * The 5e proficiency bonus for every level up to maxLevel: 2 + floor((level -
 * 1) / 4) for levels 1-20 (+2 at 1-4 ... +6 at 17-20), repeating the last
 * value past 20. A max level of 5 gives [2, 2, 2, 2, 3]. The API default, the
 * migration (scripts/migrateSystemClassSettings.js) and the client's "Reset to
 * 5e" (mirrored in mod20_client utils/proficiencyBonus.ts) all use this.
 */
export const defaultProficiencyBonus = (maxLevel: number = DEFAULT_MAX_LEVEL): number[] =>
  Array.from({ length: maxLevel }, (_, index) => 2 + Math.floor((Math.min(index + 1, FIVE_E_MAX_LEVEL) - 1) / 4));

export interface GameplaySettings {
  maxLevel: number;
  proficiencyBonus: number[];
  hitPointAbility?: Types.ObjectId | null;
  hitDice: number[];
  hitPoints: SystemHitPoints;
  // Only when sent (and the system exists); otherwise the stored ones stay
  startingLanguages?: ProficiencyGrantInput[];
  multiclassing: SystemMulticlassing;
  currencies: StoredCurrency[];
  displayCurrency: Types.ObjectId;
  units: SystemUnits;
}

export interface StoredGameplaySettings {
  maxLevel?: number;
  proficiencyBonus?: number[];
  hitDice?: number[];
  hitPoints?: Partial<SystemHitPoints>;
  multiclassing?: Partial<SystemMulticlassing>;
  currencies?: StoredCurrency[];
  displayCurrency?: Types.ObjectId | null;
  units?: Partial<SystemUnits>;
}

/**
 * Validates multiclassing settings sent in an update and returns them merged
 * over the stored ones: enabled is true or false, minimumScore a whole number
 * from 1 to 30
 */
const parseMulticlassing = (raw: unknown, stored: Partial<SystemMulticlassing> = {}): SystemMulticlassing => {
  const settings: SystemMulticlassing = {
    enabled: stored.enabled ?? DEFAULT_MULTICLASSING.enabled,
    minimumScore: stored.minimumScore ?? DEFAULT_MULTICLASSING.minimumScore
  };
  if (raw === undefined) return settings;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new AppError('multiclassing must be { enabled, minimumScore }', 400);
  }

  const { enabled, minimumScore } = raw as Record<string, unknown>;
  if (enabled !== undefined) {
    if (typeof enabled !== 'boolean') throw new AppError('multiclassing.enabled must be true or false', 400);
    settings.enabled = enabled;
  }
  if (minimumScore !== undefined) {
    if (!isMulticlassScore(minimumScore)) {
      throw new AppError(
        `multiclassing.minimumScore must be a whole number from ${MULTICLASS_SCORE_MIN} to ${MULTICLASS_SCORE_MAX}`,
        400
      );
    }
    settings.minimumScore = minimumScore;
  }
  return settings;
};

/**
 * Validates hit dice sent in an update: 1 to MAX_HIT_DICE distinct whole
 * numbers from HIT_DIE_MIN to HIT_DIE_MAX, returned smallest first
 */
const parseHitDice = (raw: unknown): number[] => {
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_HIT_DICE || !raw.every(isHitDie) || new Set(raw).size !== raw.length) {
    throw new AppError(
      `hitDice must be 1 to ${MAX_HIT_DICE} different whole numbers from ${HIT_DIE_MIN} to ${HIT_DIE_MAX}`,
      400,
      'hitDice'
    );
  }
  return [...raw].sort((a, b) => a - b);
};

/**
 * Validates hit point settings sent in an update, merged over the stored
 * ones: firstLevel max, average or roll; perLevel average, roll or either;
 * perLevelFixed a whole number from 1 to 999 (gained instead of the die), or
 * null to remove it
 */
const parseHitPoints = (raw: unknown, stored: Partial<SystemHitPoints> = {}): SystemHitPoints => {
  const settings: SystemHitPoints = {
    firstLevel: stored.firstLevel ?? DEFAULT_HIT_POINTS.firstLevel,
    perLevel: stored.perLevel ?? DEFAULT_HIT_POINTS.perLevel,
    ...(stored.perLevelFixed !== undefined && stored.perLevelFixed !== null && { perLevelFixed: stored.perLevelFixed })
  };
  if (raw === undefined) return settings;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new AppError('hitPoints must be { firstLevel, perLevel, perLevelFixed? }', 400, 'hitPoints');
  }
  const { firstLevel, perLevel, perLevelFixed } = raw as Record<string, unknown>;
  if (firstLevel !== undefined) {
    if (!HIT_POINTS_FIRST_LEVEL.includes(firstLevel as SystemHitPoints['firstLevel'])) {
      throw new AppError('hitPoints.firstLevel must be max, average or roll', 400, 'hitPoints.firstLevel');
    }
    settings.firstLevel = firstLevel as SystemHitPoints['firstLevel'];
  }
  if (perLevel !== undefined) {
    if (!HIT_POINTS_PER_LEVEL.includes(perLevel as SystemHitPoints['perLevel'])) {
      throw new AppError('hitPoints.perLevel must be average, roll or either', 400, 'hitPoints.perLevel');
    }
    settings.perLevel = perLevel as SystemHitPoints['perLevel'];
  }
  if (perLevelFixed === null) {
    delete settings.perLevelFixed;
  } else if (perLevelFixed !== undefined) {
    if (!Number.isInteger(perLevelFixed) || (perLevelFixed as number) < 1 || (perLevelFixed as number) > HIT_POINTS_FIXED_MAX) {
      throw new AppError(`hitPoints.perLevelFixed must be a whole number from 1 to ${HIT_POINTS_FIXED_MAX}, or null`, 400, 'hitPoints.perLevelFixed');
    }
    settings.perLevelFixed = perLevelFixed as number;
  }
  return settings;
};

/**
 * Validates the gameplay settings in a system create or update request and
 * returns them merged over the stored ones:
 * - maxLevel: a whole number from 1 to 100
 * - proficiencyBonus: one whole number from 0 to 20 per level. When left out
 *   and maxLevel changes, the stored progression is padded or trimmed.
 * - hitDice: the die sizes roles can have (see parseHitDice); removing one a
 *   role uses is refused
 * - hitPoints: how hit points are gained (see parseHitPoints)
 * - hitPointAbility: null, or an ability of this system. Only read when
 *   `systemId` is given (a new system has no abilities yet; seeding sets it).
 * - multiclassing: { enabled, minimumScore }, either left out to keep it
 *   (see parseMulticlassing)
 * - currencies: SystemCurrencyInput[], replacing the stored ones, with one
 *   marked display (see parseCurrencies)
 * - units: { distance, longDistance, weight }, merged over the stored ones
 *   (see parseUnits); removing longDistance is refused while a power uses it
 * - startingLanguages: ProficiencyGrantInput[] of language grants only,
 *   replacing the stored ones. Only read when `systemId` is given (a new
 *   system gets the 2024 default from seedLanguages).
 */
export const parseGameplaySettings = async (
  raw: unknown,
  stored: StoredGameplaySettings,
  systemId?: Types.ObjectId,
  // Languages the same update creates, which starting languages can grant
  newLanguages: NewItem[] = []
): Promise<GameplaySettings> => {
  const input = (raw ?? {}) as Record<string, unknown>;

  let maxLevel = stored.maxLevel ?? DEFAULT_MAX_LEVEL;
  if (input.maxLevel !== undefined) {
    const value = input.maxLevel;
    if (!Number.isInteger(value) || (value as number) < MAX_LEVEL_MIN || (value as number) > MAX_LEVEL_MAX) {
      throw new AppError(`maxLevel must be a whole number from ${MAX_LEVEL_MIN} to ${MAX_LEVEL_MAX}`, 400);
    }
    maxLevel = value as number;
  }

  let proficiencyBonus: number[];
  if (input.proficiencyBonus !== undefined) {
    const values = input.proficiencyBonus;
    if (!Array.isArray(values) || !values.every(isProficiencyBonusValue)) {
      throw new AppError(
        `proficiencyBonus must be whole numbers from ${PROFICIENCY_BONUS_MIN} to ${PROFICIENCY_BONUS_MAX}`,
        400
      );
    }
    if (values.length !== maxLevel) {
      throw new AppError(`proficiencyBonus must have one value per level (${maxLevel})`, 400);
    }
    proficiencyBonus = values;
  } else {
    const current = stored.proficiencyBonus;
    proficiencyBonus = current?.length && current.every(isProficiencyBonusValue)
      ? fitProficiencyBonus(current, maxLevel)
      : defaultProficiencyBonus(maxLevel);
  }

  // Currencies: those sent replace the stored ones; a new system starts with
  // the 5e coins
  const storedCurrencies = stored.currencies ?? [];
  const currencySettings =
    input.currencies !== undefined
      ? await parseCurrencies(input.currencies, storedCurrencies)
      : storedCurrencies.length && stored.displayCurrency
        ? { currencies: storedCurrencies, displayCurrency: stored.displayCurrency }
        : defaultCurrencies();

  const settings: GameplaySettings = {
    maxLevel,
    proficiencyBonus,
    hitDice: input.hitDice !== undefined ? parseHitDice(input.hitDice) : stored.hitDice?.length ? stored.hitDice : DEFAULT_HIT_DICE,
    hitPoints: parseHitPoints(input.hitPoints, stored.hitPoints),
    multiclassing: parseMulticlassing(input.multiclassing, stored.multiclassing),
    ...currencySettings,
    units: parseUnits(input.units, stored.units)
  };

  // A hit die can't go while a role has it
  const removedDice = (stored.hitDice ?? []).filter((die) => !settings.hitDice.includes(die));
  if (systemId && removedDice.length) {
    const roles: Array<{ name: string; hitDie: number }> = await Role.find(
      { system: systemId, hitDie: { $in: removedDice } },
      'name hitDie',
      { skipPopulation: true }
    )
      .sort({ name: 1 })
      .lean();
    if (roles.length) {
      throw new AppError(
        `Can't remove hit dice that roles use: ${roles.map((role) => `${role.name} (d${role.hitDie})`).join(', ')}`,
        400,
        'hitDice'
      );
    }
  }

  // The long distance unit can't go while a power's range is in it
  if (systemId && stored.units?.longDistance?.name && !settings.units.longDistance) {
    const Power = require('../models/powerModel');
    const powers: Array<{ name: string }> = await Power.find({ system: systemId, 'range.unit': 'longDistance' }, 'name', {
      skipPopulation: true
    })
      .sort({ name: 1 })
      .lean();
    if (powers.length) {
      throw new AppError(
        `Can't remove the long distance unit while these powers' ranges use it: ${powers.map((power) => power.name).join(', ')}`,
        400,
        'units.longDistance'
      );
    }
  }

  if (systemId && input.hitPointAbility !== undefined) {
    const id = input.hitPointAbility;
    if (id === null || id === '') {
      settings.hitPointAbility = null;
    } else if (
      typeof id === 'string' &&
      isHexId(id) &&
      (await Ability.exists({ _id: id, system: systemId }))
    ) {
      settings.hitPointAbility = new Types.ObjectId(id);
    } else {
      throw new AppError('hitPointAbility must be an ability id from this system, or null', 400);
    }
  }

  if (systemId && input.startingLanguages !== undefined) {
    settings.startingLanguages = await parseStartingLanguages(input.startingLanguages, systemId, newLanguages);
  }

  return settings;
};
