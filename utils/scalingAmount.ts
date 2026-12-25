import { Types } from 'mongoose';
import { ScalingAmountInput, ScalingAmountKind } from '@mod20/types';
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

interface ParseScalingAmountOptions {
  systemId: Types.ObjectId;
  // Ids of the owner's class table columns (RoleColumn) a column amount can use
  columnIds: string[];
  // Prefixes messages, e.g. 'Feature "Rage": uses'
  label: string;
}

const isWholeAtLeastOne = (value: unknown): value is number =>
  Number.isInteger(value) && (value as number) >= 1;

/**
 * Validates a ScalingAmount and returns it ready to store, with only the keys
 * of its type:
 * - fixed: value is a whole number of 1 or more
 * - proficiencyBonus: nothing else
 * - abilityModifier: ability is one of the system's abilities; minimum, when
 *   set, a whole number of 1 or more
 * - column: one of columnIds
 * - level: multiplier is a whole number of 1 or more
 */
export const parseScalingAmount = async (
  raw: unknown,
  { systemId, columnIds, label }: ParseScalingAmountOptions
): Promise<ScalingAmountInput> => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new AppError(`${label} must be an amount ({ type, ... })`, 400);
  }
  const { type, value, ability, minimum, column, multiplier } = raw as Record<string, unknown>;

  switch (type) {
    case 'fixed':
      if (!isWholeAtLeastOne(value)) throw new AppError(`${label}: value must be a whole number of 1 or more`, 400);
      return { type, value };

    case 'proficiencyBonus':
      return { type };

    case 'abilityModifier': {
      const isAbility =
        typeof ability === 'string' &&
        isHexId(ability) &&
        (await Ability.exists({ _id: ability, system: systemId }));
      if (!isAbility) throw new AppError(`${label}: ability must be one of this system's abilities`, 400);
      if (minimum === undefined || minimum === null) return { type, ability: ability as string };
      if (!isWholeAtLeastOne(minimum)) throw new AppError(`${label}: minimum must be a whole number of 1 or more`, 400);
      return { type, ability: ability as string, minimum };
    }

    case 'column':
      // Owners without class table columns (feats) can't count one
      if (!columnIds.length) throw new AppError(`${label}: there are no class table columns to count`, 400);
      if (typeof column !== 'string' || !columnIds.includes(column)) {
        throw new AppError(`${label}: column must be one of the role's columns`, 400);
      }
      return { type, column };

    case 'level':
      if (!isWholeAtLeastOne(multiplier)) {
        throw new AppError(`${label}: multiplier must be a whole number of 1 or more`, 400);
      }
      return { type, multiplier };

    default:
      throw new AppError(`${label}: type must be one of ${SCALING_AMOUNT_TYPES.join(', ')}`, 400);
  }
};
