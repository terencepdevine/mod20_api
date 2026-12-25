import { Types } from 'mongoose';
import { AbilityScoreIncreaseInput } from '@mod20/types';
import { isHexId } from './objectId';

const AppError = require('./appError');

export const MAX_ABILITY_SCORE_POINTS = 10;
export const MAX_SCORE_MAXIMUM = 100;

const wholeNumber = (value: unknown, min: number, max: number, label: string): number => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new AppError(`${label} must be a whole number from ${min} to ${max}`, 400);
  }
  return value;
};

/**
 * Validates an ability score increase (AbilityScoreIncreaseInput) for
 * anything that grants one (feats, backgrounds): abilities distinct and of
 * the system (none = any ability), points 1 to 10, maxPerAbility 1 to
 * points, scoreMaximum 1 to 100. With abilities listed, every point must be
 * spendable: points can't exceed abilities x maxPerAbility. label prefixes
 * messages ("abilityScoreIncrease").
 */
export const parseAbilityScoreIncrease = async (
  raw: unknown,
  systemId: Types.ObjectId,
  label: string
): Promise<AbilityScoreIncreaseInput> => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError(`${label} must be { abilities, points, maxPerAbility, scoreMaximum }`, 400);
  }
  const input = raw as Record<string, unknown>;

  const abilities = input.abilities ?? [];
  if (
    !Array.isArray(abilities) ||
    !abilities.every((id) => typeof id === 'string' && isHexId(id))
  ) {
    throw new AppError(`${label}.abilities must be a list of ability ids`, 400);
  }
  if (new Set(abilities).size !== abilities.length) {
    throw new AppError(`${label}.abilities lists an ability twice`, 400);
  }
  if (abilities.length) {
    const Ability = require('../models/abilityModel');
    const found = await Ability.countDocuments({ _id: { $in: abilities }, system: systemId });
    if (found !== abilities.length) throw new AppError(`${label}.abilities must be this system's abilities`, 400);
  }

  const points = wholeNumber(input.points, 1, MAX_ABILITY_SCORE_POINTS, `${label}.points`);
  const maxPerAbility = wholeNumber(input.maxPerAbility, 1, points, `${label}.maxPerAbility`);
  const scoreMaximum = wholeNumber(input.scoreMaximum, 1, MAX_SCORE_MAXIMUM, `${label}.scoreMaximum`);

  if (abilities.length && points > abilities.length * maxPerAbility) {
    throw new AppError(
      `${label}: ${points} points can't be spent on ${abilities.length} ${
        abilities.length === 1 ? 'ability' : 'abilities'
      } at ${maxPerAbility} per ability`,
      400
    );
  }

  return { abilities: abilities as string[], points, maxPerAbility, scoreMaximum };
};
