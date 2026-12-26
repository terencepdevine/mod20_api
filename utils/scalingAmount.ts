import { Types } from 'mongoose';
import { RoleColumnFormat, ScalingAmountInput, ScalingAmountKind, ScalingAmountPart, ScalingAmountRounding } from '@mod20/types';
import { isHexId } from './objectId';

const Ability = require('../models/abilityModel');
const AppError = require('./appError');

export const SCALING_AMOUNT_TYPES: ScalingAmountKind[] = [
  'fixed',
  'proficiencyBonus',
  'abilityModifier',
  'column',
  'level'
];
export const SCALING_AMOUNT_ROUNDINGS: ScalingAmountRounding[] = ['down', 'up'];

/** Column formats whose values are numbers an amount can count ("2", "+2", "10 ft") */
export const NUMERIC_COLUMN_FORMATS: readonly RoleColumnFormat[] = ['number', 'bonus', 'distance'];

/** A class table column an amount can point at, as the owner has it */
export interface AmountColumn {
  id: string;
  name: string;
  format: RoleColumnFormat;
}

interface ParseScalingAmountOptions {
  systemId: Types.ObjectId;
  // The owner's class table columns (RoleColumn) a column amount can use
  columns: AmountColumn[];
  // Prefixes messages, e.g. 'Feature "Rage": uses'
  label: string;
}

const isWhole = (value: unknown, min: number): value is number => Number.isInteger(value) && (value as number) >= min;

/**
 * Validates one part of an amount (everything but plus) and returns it with
 * only the keys of its type.
 */
const parsePart = async (
  raw: unknown,
  { systemId, columns, label }: ParseScalingAmountOptions
): Promise<ScalingAmountPart<string>> => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new AppError(`${label} must be an amount ({ type, ... })`, 400);
  }
  const { type, value, ability, minimum, column, multiplier, divisor, rounding } = raw as Record<string, unknown>;

  switch (type) {
    case 'fixed':
      if (!isWhole(value, 1)) throw new AppError(`${label}: value must be a whole number of 1 or more`, 400);
      return { type, value };

    case 'proficiencyBonus':
      return { type };

    case 'abilityModifier': {
      const isAbility =
        typeof ability === 'string' && isHexId(ability) && (await Ability.exists({ _id: ability, system: systemId }));
      if (!isAbility) throw new AppError(`${label}: ability must be one of this system's abilities`, 400);
      if (minimum === undefined || minimum === null) return { type, ability: ability as string };
      if (!isWhole(minimum, 0)) throw new AppError(`${label}: minimum must be a whole number of 0 or more`, 400);
      return { type, ability: ability as string, minimum };
    }

    case 'column': {
      // Owners without class table columns (feats) can't count one
      if (!columns.length) throw new AppError(`${label}: there are no class table columns to count`, 400);
      const found = typeof column === 'string' ? columns.find((entry) => entry.id === column) : undefined;
      if (!found) throw new AppError(`${label}: column must be one of the role's columns`, 400);
      if (!NUMERIC_COLUMN_FORMATS.includes(found.format)) {
        throw new AppError(
          `${label}: the ${found.name} column holds ${found.format === 'dice' ? 'dice' : 'text'}, not numbers, so it can't be counted`,
          400
        );
      }
      return { type, column: found.id };
    }

    case 'level': {
      if (!isWhole(multiplier, 1)) throw new AppError(`${label}: multiplier must be a whole number of 1 or more`, 400);
      if (divisor !== undefined && divisor !== null && !isWhole(divisor, 1)) {
        throw new AppError(`${label}: divisor must be a whole number of 1 or more`, 400);
      }
      if (rounding !== undefined && rounding !== null && !SCALING_AMOUNT_ROUNDINGS.includes(rounding as ScalingAmountRounding)) {
        throw new AppError(`${label}: rounding must be down or up`, 400);
      }
      // A divisor of 1 is none; rounding is down unless it says up
      const divided = typeof divisor === 'number' && divisor > 1;
      if (!divided && rounding === 'up') throw new AppError(`${label}: rounding needs a divisor of 2 or more`, 400);
      return {
        type,
        multiplier,
        ...(divided && { divisor: divisor as number }),
        ...(divided && rounding === 'up' && { rounding: 'up' as const })
      };
    }

    default:
      throw new AppError(`${label}: type must be one of ${SCALING_AMOUNT_TYPES.join(', ')}`, 400);
  }
};

/**
 * Validates a ScalingAmount and returns it ready to store, with only the keys
 * of its type:
 * - fixed: value is a whole number of 1 or more
 * - proficiencyBonus: nothing else
 * - abilityModifier: ability is one of the system's abilities; minimum, when
 *   set, a whole number of 0 or more (only one part can set it)
 * - column: one of the owner's columns, of a format that holds numbers
 *   (number, bonus, distance); a dice or text column is refused by name
 * - level: multiplier and divisor are whole numbers of 1 or more; rounding
 *   is down or up, and only with a divisor of 2 or more (down is the default,
 *   so it is stored only as up)
 * - plus: one more part, without its own plus
 */
export const parseScalingAmount = async (raw: unknown, options: ParseScalingAmountOptions): Promise<ScalingAmountInput> => {
  const main = await parsePart(raw, options);
  const { plus } = raw as Record<string, unknown>;
  if (plus === undefined || plus === null) return main;

  if (typeof plus === 'object' && !Array.isArray(plus) && (plus as Record<string, unknown>).plus !== undefined) {
    throw new AppError(`${options.label}: plus can't have a plus of its own`, 400);
  }
  const extra = await parsePart(plus, { ...options, label: `${options.label}: plus` });
  if (main.type === 'abilityModifier' && extra.type === 'abilityModifier' && main.minimum !== undefined && extra.minimum !== undefined) {
    throw new AppError(`${options.label}: only one part can have a minimum`, 400);
  }
  return { ...main, plus: extra };
};

/** What an amount is worked out from, for one character at one level */
export interface ScalingAmountContext {
  level: number; // The character's level in the owning role (or total level)
  proficiencyBonus: number;
  abilityModifier: (ability: string) => number;
  // The column's value at the level, as stored ("2", "+2", "10 ft", "" for none)
  columnValue: (column: string) => string;
}

// A stored column value as a number: "2" is 2, "+2" is 2, "10 ft" is 10, "" is 0
const columnNumber = (value: string): number => {
  const match = /^[+-]?\d+/.exec(value.trim());
  return match ? Number(match[0]) : 0;
};

const partValue = (part: ScalingAmountPart<string>, context: ScalingAmountContext): number => {
  switch (part.type) {
    case 'fixed':
      return part.value;
    case 'proficiencyBonus':
      return context.proficiencyBonus;
    case 'abilityModifier':
      return context.abilityModifier(part.ability);
    case 'column':
      return columnNumber(context.columnValue(part.column));
    case 'level': {
      const scaled = (context.level * part.multiplier) / (part.divisor ?? 1);
      return part.rounding === 'up' ? Math.ceil(scaled) : Math.floor(scaled);
    }
  }
};

/**
 * The number an amount comes to: its part plus its plus. The result is never
 * below 1, or below the minimum an abilityModifier part sets (a minimum of 0
 * lets it be 0). The one place amounts are worked out.
 */
export const calculateScalingAmount = (amount: ScalingAmountInput, context: ScalingAmountContext): number => {
  const parts: ScalingAmountPart<string>[] = [amount, ...(amount.plus ? [amount.plus] : [])];
  const total = parts.reduce((sum, part) => sum + partValue(part, context), 0);
  const minimum = parts.find(
    (part): part is Extract<ScalingAmountPart<string>, { type: 'abilityModifier' }> =>
      part.type === 'abilityModifier' && part.minimum !== undefined
  )?.minimum;
  return Math.max(total, minimum ?? 1);
};

/**
 * The query paths of an amount stored at path: its own and its plus's
 * ("uses.amount" and "uses.amount.plus"), for finding what points at an
 * ability or column
 */
export const amountPaths = (path: string): string[] => [path, `${path}.plus`];
