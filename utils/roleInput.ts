import { Types } from 'mongoose';
import { DownloadableFileType, PrimaryAbilityMode, ProficiencyGrantInput, RoleHitDie } from '@mod20/types';
import { parseProficiencyGrants } from './proficiencyGrants';
import { OrderedImage, parseCharacterSheets, parseOrderedImages } from './mediaInput';

const Ability = require('../models/abilityModel');
const AppError = require('./appError');

export const ROLE_HIT_DICE: RoleHitDie[] = [4, 6, 8, 10, 12];
export const PRIMARY_ABILITY_MODES: PrimaryAbilityMode[] = ['all', 'any'];
export const MAX_PRIMARY_ABILITIES = 3;

/**
 * What a role create or update may save. Fields left out of the request are
 * left out here, so an update keeps their stored values.
 */
export interface RoleSaveData {
  name?: string;
  introduction?: string;
  hitDie?: RoleHitDie;
  primaryAbilities?: { abilities: Types.ObjectId[]; mode: PrimaryAbilityMode };
  savingThrows?: Types.ObjectId[];
  proficiencies?: ProficiencyGrantInput[];
  images?: OrderedImage[];
  backgroundImageId?: string | null;
  characterSheets?: DownloadableFileType[];
}

interface ParseRoleOptions {
  // An update: every field is optional. A create needs a name.
  partial: boolean;
}

const isId = (value: unknown): value is string =>
  typeof value === 'string' && Types.ObjectId.isValid(value);

/**
 * Throws a 400 naming the field unless ids are distinct abilities of the
 * system.
 */
const parseAbilityIds = async (
  systemId: Types.ObjectId,
  raw: unknown,
  field: string
): Promise<Types.ObjectId[]> => {
  const ids = Array.isArray(raw) ? raw : null;
  const valid =
    ids !== null &&
    ids.every(isId) &&
    new Set(ids).size === ids.length &&
    (await Ability.countDocuments({ _id: { $in: ids }, system: systemId })) === ids.length;
  if (!valid) {
    throw new AppError(`${field} must be distinct ability ids from this system`, 400);
  }
  return (ids as string[]).map((id) => new Types.ObjectId(id));
};

/**
 * Validates a role create or update body (RoleInput) against the role's
 * system. Only the fields below are read; anything else in the body (slug,
 * system, _id, timestamps, features, ...) is ignored. Field lengths are
 * checked by the model.
 */
export const parseRoleInput = async (
  body: unknown,
  systemId: Types.ObjectId,
  { partial }: ParseRoleOptions
): Promise<RoleSaveData> => {
  const input = (body ?? {}) as Record<string, unknown>;
  const has = (field: string) => input[field] !== undefined;
  const data: RoleSaveData = {};

  if (has('name')) {
    if (typeof input.name !== 'string') throw new AppError('name must be text', 400);
    data.name = input.name;
  } else if (!partial) {
    throw new AppError('A role must have a name', 400);
  }

  if (has('introduction')) {
    if (typeof input.introduction !== 'string') throw new AppError('introduction must be text', 400);
    data.introduction = input.introduction;
  }

  if (has('hitDie')) {
    if (!ROLE_HIT_DICE.includes(input.hitDie as RoleHitDie)) {
      throw new AppError(`hitDie must be one of ${ROLE_HIT_DICE.join(', ')}`, 400);
    }
    data.hitDie = input.hitDie as RoleHitDie;
  }

  // 1 to 3 abilities of the system; mode "any" (or) unless "all" (and)
  if (has('primaryAbilities')) {
    const raw = input.primaryAbilities;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new AppError('primaryAbilities must be { abilities, mode }', 400);
    }
    const { abilities, mode = 'any' } = raw as { abilities?: unknown; mode?: unknown };
    if (!PRIMARY_ABILITY_MODES.includes(mode as PrimaryAbilityMode)) {
      throw new AppError('primaryAbilities.mode must be "all" or "any"', 400);
    }
    if (!Array.isArray(abilities) || abilities.length < 1 || abilities.length > MAX_PRIMARY_ABILITIES) {
      throw new AppError(`primaryAbilities.abilities must list 1 to ${MAX_PRIMARY_ABILITIES} abilities`, 400);
    }
    data.primaryAbilities = {
      abilities: await parseAbilityIds(systemId, abilities, 'primaryAbilities.abilities'),
      mode: mode as PrimaryAbilityMode
    };
  }

  if (has('savingThrows')) {
    data.savingThrows = await parseAbilityIds(systemId, input.savingThrows, 'savingThrows');
  }
  // Skills, weapons, armor and tools, from the system's skills and lists
  if (has('proficiencies')) {
    data.proficiencies = await parseProficiencyGrants(input.proficiencies, systemId, 'Role');
  }

  if (has('images')) data.images = parseOrderedImages(input.images);

  if (has('backgroundImageId')) {
    const id = input.backgroundImageId;
    if (id !== null && typeof id !== 'string') {
      throw new AppError('backgroundImageId must be an image id or null', 400);
    }
    data.backgroundImageId = id || null;
  }

  if (has('characterSheets')) data.characterSheets = parseCharacterSheets(input.characterSheets);

  return data;
};
