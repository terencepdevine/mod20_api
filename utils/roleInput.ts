import { Types } from 'mongoose';
import { DownloadableFileType, PowerCastingInput, PrimaryAbilityMode, ProficiencyGrantInput, RoleHitDie } from '@mod20/types';
import { parseProficiencyGrants } from './proficiencyGrants';
import { OrderedImage, parseCharacterSheets, parseOrderedImages } from './mediaInput';
import { assertMediaInSystem } from './mediaRefs';
import { parseRichText } from './richText';
import { parseRoleColumns, RoleColumnSaveData } from './roleColumns';
import { findColumnReferences } from './columnReferences';
import { parseStartingEquipment, StartingEquipmentSaveData } from './startingEquipment';
import { parseCasting } from './castingInput';

const Ability = require('../models/abilityModel');
const AppError = require('./appError');

export const ROLE_HIT_DICE: RoleHitDie[] = [4, 6, 8, 10, 12];
export const PRIMARY_ABILITY_MODES: PrimaryAbilityMode[] = ['all', 'any'];
export const MAX_PRIMARY_ABILITIES = 3;
// The level a subrole is chosen at when not set (5e: 3), or the system's
// max level when that is lower
export const DEFAULT_SUBROLE_LEVEL = 3;

// Abilities and how they combine, as stored (primary abilities, multiclass
// prerequisites)
interface AbilitySet {
  abilities: Types.ObjectId[];
  mode: PrimaryAbilityMode;
}

/**
 * What a role create or update may save. Fields left out of the request are
 * left out here, so an update keeps their stored values.
 */
export interface RoleSaveData {
  name?: string;
  introduction?: string;
  hitDie?: RoleHitDie;
  subroleLevel?: number;
  primaryAbilities?: AbilitySet;
  multiclass?: { prerequisites?: AbilitySet; proficiencies: ProficiencyGrantInput[] };
  savingThrows?: Types.ObjectId[];
  proficiencies?: ProficiencyGrantInput[];
  columns?: RoleColumnSaveData[];
  images?: OrderedImage[];
  backgroundImageId?: string | null;
  characterSheets?: DownloadableFileType[];
  // null removes it
  startingEquipment?: StartingEquipmentSaveData | null;
  casting?: PowerCastingInput[];
}

interface ParseRoleOptions {
  // An update: every field is optional. A create needs a name.
  partial: boolean;
  // The system's max level: class table columns have one value per level
  maxLevel: number;
  // The system's distance unit abbreviation, for distance columns ("ft")
  distanceUnit: string;
  // The stored role, for an update: its columns are the ones a request can
  // keep by id, and those it leaves out must not be in use
  // Its starting equipment options are the ones a request can keep by id.
  stored?: {
    id: Types.ObjectId;
    columns: Array<{ id: string; name: string }>;
    startingEquipmentOptionIds: string[];
  };
}

/**
 * Throws a 400 naming what uses them if any of the role's removed columns are
 * still in use (findColumnReferences)
 */
const assertRemovedColumnsUnused = async (
  stored: NonNullable<ParseRoleOptions['stored']>,
  columns: RoleColumnSaveData[]
): Promise<void> => {
  const kept = new Set(columns.map((column) => column._id?.toString()));
  const removed = stored.columns.filter((column) => !kept.has(column.id));
  const usages = await findColumnReferences(stored.id, removed.map((column) => column.id));
  if (!usages.length) return;

  const columnName = (id: string) => removed.find((column) => column.id === id)?.name;
  const messages = usages.map(
    ({ column, usedBy, names }) => `"${columnName(column)}" is used by ${usedBy}: ${names.join(', ')}`
  );
  throw new AppError(`Can't remove columns that are in use. ${messages.join('. ')}.`, 400);
};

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
 * Validates a set of 1 to 3 abilities of the system and how they combine
 * (RolePrimaryAbilities): mode "any" (or) unless "all" (and). field names
 * the set in messages, e.g. "primaryAbilities".
 */
const parseAbilitySet = async (systemId: Types.ObjectId, raw: unknown, field: string): Promise<AbilitySet> => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new AppError(`${field} must be { abilities, mode }`, 400);
  }
  const { abilities, mode = 'any' } = raw as { abilities?: unknown; mode?: unknown };
  if (!PRIMARY_ABILITY_MODES.includes(mode as PrimaryAbilityMode)) {
    throw new AppError(`${field}.mode must be "all" or "any"`, 400);
  }
  if (!Array.isArray(abilities) || abilities.length < 1 || abilities.length > MAX_PRIMARY_ABILITIES) {
    throw new AppError(`${field}.abilities must list 1 to ${MAX_PRIMARY_ABILITIES} abilities`, 400);
  }
  return {
    abilities: await parseAbilityIds(systemId, abilities, `${field}.abilities`),
    mode: mode as PrimaryAbilityMode
  };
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
  { partial, maxLevel, distanceUnit, stored }: ParseRoleOptions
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

  if (has('introduction')) data.introduction = parseRichText(input.introduction, 'introduction') ?? '';

  if (has('hitDie')) {
    if (!ROLE_HIT_DICE.includes(input.hitDie as RoleHitDie)) {
      throw new AppError(`hitDie must be one of ${ROLE_HIT_DICE.join(', ')}`, 400);
    }
    data.hitDie = input.hitDie as RoleHitDie;
  }

  // The level the subrole is chosen at. A new role without one gets the
  // default, within the system's max level.
  if (has('subroleLevel')) {
    const level = input.subroleLevel;
    if (!Number.isInteger(level) || (level as number) < 1 || (level as number) > maxLevel) {
      throw new AppError(`subroleLevel must be a whole number from 1 to ${maxLevel}`, 400);
    }
    data.subroleLevel = level as number;
  } else if (!partial) {
    data.subroleLevel = Math.min(DEFAULT_SUBROLE_LEVEL, maxLevel);
  }

  if (has('primaryAbilities')) {
    data.primaryAbilities = await parseAbilitySet(systemId, input.primaryAbilities, 'primaryAbilities');
  }

  // Prerequisites (null or left out: the primary abilities) and the
  // proficiencies gained as a multiclass
  if (has('multiclass')) {
    const raw = input.multiclass;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      throw new AppError('multiclass must be { prerequisites, proficiencies }', 400);
    }
    const { prerequisites, proficiencies } = raw as Record<string, unknown>;
    data.multiclass = {
      ...(prerequisites !== undefined &&
        prerequisites !== null && {
          prerequisites: await parseAbilitySet(systemId, prerequisites, 'multiclass.prerequisites')
        }),
      proficiencies: await parseProficiencyGrants(proficiencies, systemId, 'Multiclass')
    };
  }

  if (has('savingThrows')) {
    data.savingThrows = await parseAbilityIds(systemId, input.savingThrows, 'savingThrows');
  }
  // Skills, weapons, armor and tools, from the system's skills and lists
  if (has('proficiencies')) {
    data.proficiencies = await parseProficiencyGrants(input.proficiencies, systemId, 'Role');
  }

  // Class table columns (Rages, Sneak Attack), one value per level
  // Columns left out are removed, unless something still uses them
  if (has('columns')) {
    const storedIds = stored?.columns.map((column) => column.id) ?? [];
    data.columns = parseRoleColumns(input.columns, maxLevel, storedIds, distanceUnit);
    if (stored) await assertRemovedColumnsUnused(stored, data.columns);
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
  await assertMediaInSystem(systemId, data);

  // Options to choose from: "(A) Chain Mail, ... and 4 GP; or (B) 155 GP"
  if (input.startingEquipment === null) {
    data.startingEquipment = null;
  } else if (has('startingEquipment')) {
    data.startingEquipment = await parseStartingEquipment(
      input.startingEquipment,
      systemId,
      stored?.startingEquipmentOptionIds
    );
  }

  // How the role casts. Column amounts count the role's saved columns (those
  // kept in this request, if it sends columns).
  if (has('casting')) {
    const columnIds = data.columns
      ? data.columns.filter((column) => column._id).map((column) => column._id!.toString())
      : (stored?.columns.map((column) => column.id) ?? []);
    data.casting = await parseCasting(input.casting, { systemId, columnIds, label: 'Role', maxLevel });
  }

  return data;
};
