import { Types } from 'mongoose';

const Ability = require('../models/abilityModel');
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

export const isProficiencyBonusValue = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= PROFICIENCY_BONUS_MIN && (value as number) <= PROFICIENCY_BONUS_MAX;

/**
 * Fits a proficiency bonus progression to maxLevel: extra levels repeat the
 * last value, levels past maxLevel are dropped.
 */
export const fitProficiencyBonus = (values: number[], maxLevel: number): number[] =>
  values.length >= maxLevel
    ? values.slice(0, maxLevel)
    : [...values, ...Array(maxLevel - values.length).fill(values[values.length - 1] ?? 2)];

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
}

interface StoredGameplaySettings {
  maxLevel?: number;
  proficiencyBonus?: number[];
}

/**
 * Validates the gameplay settings in a system create or update request and
 * returns them merged over the stored ones:
 * - maxLevel: a whole number from 1 to 100
 * - proficiencyBonus: one whole number from 0 to 20 per level. When left out
 *   and maxLevel changes, the stored progression is padded or trimmed.
 * - hitPointAbility: null, or an ability of this system. Only read when
 *   `systemId` is given (a new system has no abilities yet; seeding sets it).
 */
export const parseGameplaySettings = async (
  raw: unknown,
  stored: StoredGameplaySettings,
  systemId?: Types.ObjectId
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

  const settings: GameplaySettings = { maxLevel, proficiencyBonus };

  if (systemId && input.hitPointAbility !== undefined) {
    const id = input.hitPointAbility;
    if (id === null || id === '') {
      settings.hitPointAbility = null;
    } else if (
      typeof id === 'string' &&
      Types.ObjectId.isValid(id) &&
      (await Ability.exists({ _id: id, system: systemId }))
    ) {
      settings.hitPointAbility = new Types.ObjectId(id);
    } else {
      throw new AppError('hitPointAbility must be an ability id from this system, or null', 400);
    }
  }

  return settings;
};
