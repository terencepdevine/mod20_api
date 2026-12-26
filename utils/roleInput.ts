import { Types } from 'mongoose';
import { DownloadableFileType, PrimaryAbilityMode, ProficiencyGrantInput } from '@mod20/types';
import { parseProficiencyGrants } from './proficiencyGrants';
import { OrderedImage, parseCharacterSheets, parseOrderedImages } from './mediaInput';
import { assertMediaInSystem } from './mediaRefs';
import { parseRichText } from './richText';
import { parseRoleColumns, RoleColumnSaveData } from './roleColumns';
import { findColumnReferences } from './columnReferences';
import { AmountColumn, NUMERIC_COLUMN_FORMATS } from './scalingAmount';
import { parseStartingEquipment, StartingEquipmentSaveData } from './startingEquipment';
import { parseCasting, StoredCastingEntry } from './castingInput';
import { atField, FieldErrors } from './fieldErrors';
import { assignTempKeys, resolveTempKey, TempKeys } from './tempKeys';
import { isHexId } from './objectId';

const Ability = require('../models/abilityModel');
const AppError = require('./appError');

export const PRIMARY_ABILITY_MODES: PrimaryAbilityMode[] = ['all', 'any'];
export const MAX_PRIMARY_ABILITIES = 3;
// The level a subrole is chosen at when not set (5e: 3), or the system's
// max level when that is lower
export const DEFAULT_SUBROLE_LEVEL = 3;
// A new role's hit die when the request names none (and the system has it)
export const DEFAULT_HIT_DIE = 8;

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
  hitDie?: number;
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
  casting?: StoredCastingEntry[];
}

interface ParseRoleOptions {
  // An update: every field is optional. A create needs a name.
  partial: boolean;
  // The system's max level: class table columns have one value per level
  maxLevel: number;
  // The system's distance unit abbreviation, for distance columns ("ft")
  distanceUnit: string;
  // The system's gameplay.hitDice: a role's hitDie is one of them
  hitDice: number[];
  // The stored role, for an update: its columns are the ones a request can
  // keep by id, and those it leaves out must not be in use
  // Its starting equipment options are the ones a request can keep by id.
  stored?: {
    id: Types.ObjectId;
    columns: AmountColumn[];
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

/**
 * Throws a 400 naming what uses them if a kept column that amounts count
 * changes to a format that doesn't hold numbers (dice or text)
 */
const assertCountedColumnsStayNumeric = async (
  stored: NonNullable<ParseRoleOptions['stored']>,
  columns: RoleColumnSaveData[]
): Promise<void> => {
  const changed = columns.filter((column) => {
    const before = column._id && stored.columns.find((entry) => entry.id === column._id!.toString());
    return before && NUMERIC_COLUMN_FORMATS.includes(before.format) && !NUMERIC_COLUMN_FORMATS.includes(column.format);
  });
  const usages = await findColumnReferences(stored.id, changed.map((column) => column._id!.toString()));
  if (!usages.length) return;

  const column = changed.find((entry) => entry._id!.toString() === usages[0].column)!;
  const users = usages.filter((usage) => usage.column === usages[0].column).map(({ usedBy, names }) => `${usedBy}: ${names.join(', ')}`);
  throw new AppError(
    `The ${column.name} column can't hold ${column.format} while amounts count it. It is counted by ${users.join('; ')}.`,
    400
  );
};

const isId = (value: unknown): value is string =>
  typeof value === 'string' && isHexId(value);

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
 * A role's casting as the request sent it, with each column amount's new
 * column key replaced by the column's id (resolveTempKey)
 */
const resolveCastingColumnKeys = (raw: unknown, keys: TempKeys): unknown => {
  if (!Array.isArray(raw)) return raw;
  return raw.map((entry, index) => {
    if (typeof entry !== 'object' || entry === null) return entry;
    const resolved: Record<string, unknown> = { ...entry };
    // An amount's own column and its plus's
    const resolveColumn = (amount: { type?: unknown; column?: unknown }, at: string) =>
      amount.type === 'column' ? { ...amount, column: atField(at, () => resolveTempKey(amount.column, keys, 'column')) } : amount;
    for (const field of ['tierZero', 'prepared']) {
      const amount = resolved[field] as { type?: unknown; column?: unknown; plus?: { type?: unknown; column?: unknown } } | undefined;
      if (typeof amount !== 'object' || amount === null) continue;
      const own = resolveColumn(amount, `${index}.${field}`);
      resolved[field] =
        typeof amount.plus === 'object' && amount.plus !== null
          ? { ...own, plus: resolveColumn(amount.plus, `${index}.${field}.plus`) }
          : own;
    }
    return resolved;
  });
};

/**
 * Validates a role create or update body (RoleInput) against the role's
 * system. Only the fields below are read; anything else in the body (slug,
 * system, _id, timestamps, features, ...) is ignored. Field lengths are
 * checked by the model. Every field is checked, and all their problems are
 * reported together, each at its path ("casting.0.prepared").
 *
 * A new column can carry a key ({ key: "new-1", ... }) instead of an id, and
 * casting amounts in the same request can count it by that key: the column
 * gets its id here, before anything is checked.
 */
export const parseRoleInput = async (
  body: unknown,
  systemId: Types.ObjectId,
  { partial, maxLevel, distanceUnit, hitDice, stored }: ParseRoleOptions
): Promise<RoleSaveData> => {
  const input = (body ?? {}) as Record<string, unknown>;
  const has = (field: string) => input[field] !== undefined;
  const data: RoleSaveData = {};
  const problems = new FieldErrors();

  if (has('name')) {
    await problems.check('name', () => {
      if (typeof input.name !== 'string') throw new AppError('name must be text', 400);
      data.name = input.name;
    });
  } else if (!partial) {
    problems.add('name', 'A role must have a name');
  }

  if (has('introduction')) {
    await problems.check('introduction', () => {
      data.introduction = parseRichText(input.introduction, 'introduction') ?? '';
    });
  }

  // One of the system's hit dice. A new role without one gets a d8 when the
  // system has it (the model's default), and must name one otherwise.
  const diceText = hitDice.map((die) => `d${die}`).join(', ');
  if (has('hitDie')) {
    await problems.check('hitDie', () => {
      if (!hitDice.includes(input.hitDie as number)) {
        throw new AppError(`hitDie must be one of this system's hit dice: ${diceText}`, 400);
      }
      data.hitDie = input.hitDie as number;
    });
  } else if (!partial && !hitDice.includes(DEFAULT_HIT_DIE)) {
    problems.add('hitDie', `A role needs a hitDie, one of this system's hit dice: ${diceText}`);
  }

  // The level the subrole is chosen at. A new role without one gets the
  // default, within the system's max level.
  if (has('subroleLevel')) {
    await problems.check('subroleLevel', () => {
      const level = input.subroleLevel;
      if (!Number.isInteger(level) || (level as number) < 1 || (level as number) > maxLevel) {
        throw new AppError(`subroleLevel must be a whole number from 1 to ${maxLevel}`, 400);
      }
      data.subroleLevel = level as number;
    });
  } else if (!partial) {
    data.subroleLevel = Math.min(DEFAULT_SUBROLE_LEVEL, maxLevel);
  }

  if (has('primaryAbilities')) {
    await problems.check('primaryAbilities', async () => {
      data.primaryAbilities = await parseAbilitySet(systemId, input.primaryAbilities, 'primaryAbilities');
    });
  }

  // Prerequisites (null or left out: the primary abilities) and the
  // proficiencies gained as a multiclass
  if (has('multiclass')) {
    await problems.check('multiclass', async () => {
      const raw = input.multiclass;
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        throw new AppError('multiclass must be { prerequisites, proficiencies }', 400);
      }
      const { prerequisites, proficiencies } = raw as Record<string, unknown>;
      const parts = new FieldErrors();
      const parsedPrerequisites =
        prerequisites === undefined || prerequisites === null
          ? undefined
          : await parts.check('prerequisites', () => parseAbilitySet(systemId, prerequisites, 'multiclass.prerequisites'));
      const parsedProficiencies = await parts.check('proficiencies', () => parseProficiencyGrants(proficiencies, systemId, 'Multiclass'));
      parts.throwIfAny();
      data.multiclass = {
        ...(parsedPrerequisites && { prerequisites: parsedPrerequisites }),
        proficiencies: parsedProficiencies ?? []
      };
    });
  }

  if (has('savingThrows')) {
    await problems.check('savingThrows', async () => {
      data.savingThrows = await parseAbilityIds(systemId, input.savingThrows, 'savingThrows');
    });
  }
  // Skills, weapons, armor and tools, from the system's skills and lists
  if (has('proficiencies')) {
    await problems.check('proficiencies', async () => {
      data.proficiencies = await parseProficiencyGrants(input.proficiencies, systemId, 'Role');
    });
  }

  // Class table columns (Rages, Sneak Attack), one value per level. Columns
  // left out are removed, unless something still uses them. New columns'
  // keys get their ids first, so casting can count them.
  let columnKeys: TempKeys = new Map();
  if (has('columns')) {
    await problems.check('columns', async () => {
      columnKeys = assignTempKeys(input.columns, 'column');
      const storedIds = stored?.columns.map((column) => column.id) ?? [];
      data.columns = parseRoleColumns(input.columns, maxLevel, storedIds, distanceUnit, columnKeys);
      if (stored) await assertRemovedColumnsUnused(stored, data.columns);
      if (stored) await assertCountedColumnsStayNumeric(stored, data.columns);
    });
  }

  if (has('images')) await problems.check('images', () => (data.images = parseOrderedImages(input.images)));

  if (has('backgroundImageId')) {
    await problems.check('backgroundImageId', () => {
      const id = input.backgroundImageId;
      if (id !== null && typeof id !== 'string') {
        throw new AppError('backgroundImageId must be an image id or null', 400);
      }
      data.backgroundImageId = id || null;
    });
  }

  if (has('characterSheets')) {
    await problems.check('characterSheets', () => (data.characterSheets = parseCharacterSheets(input.characterSheets)));
  }
  // The media must be in the system's library (the message names the field)
  await problems.check('', () => assertMediaInSystem(systemId, data));

  // Options to choose from: "(A) Chain Mail, ... and 4 GP; or (B) 155 GP"
  if (input.startingEquipment === null) {
    data.startingEquipment = null;
  } else if (has('startingEquipment')) {
    await problems.check('startingEquipment', async () => {
      data.startingEquipment = await parseStartingEquipment(
        input.startingEquipment,
        systemId,
        stored?.startingEquipmentOptionIds
      );
    });
  }

  // How the role casts. Column amounts count the role's columns: those in
  // this request (new ones by key) when it sends columns, else the stored ones.
  if (has('casting')) {
    await problems.check('casting', async () => {
      const columns: AmountColumn[] = data.columns
        ? data.columns
            .filter((column) => column._id)
            .map((column) => ({ id: column._id!.toString(), name: column.name, format: column.format }))
        : (stored?.columns ?? []);
      const casting = resolveCastingColumnKeys(input.casting, columnKeys);
      data.casting = await parseCasting(casting, { systemId, columns, label: 'Role', maxLevel });
    });
  }

  problems.throwIfAny();
  return data;
};
