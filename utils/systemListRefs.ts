import mongoose, { Types } from 'mongoose';
import { SystemListKind } from '@mod20/types';

const SystemListItem = require('../models/systemListItemModel');
const AppError = require('./appError');

export interface ItemReference {
  modelName: string; // Mongoose model holding the reference
  path: string; // Field that stores the item id
  usedBy: string; // Plural, for messages: `"Fire" is used by race resistances: Tiefling`
}

// Proficiency grants (any category; ids are unique across collections)
const RACE_TRAIT_PROFICIENCIES: ItemReference = {
  modelName: 'Race',
  path: 'traits.proficiencies.options',
  usedBy: 'race traits'
};
const ROLE_PROFICIENCIES: ItemReference = {
  modelName: 'Role',
  path: 'proficiencies.options',
  usedBy: 'roles'
};

/**
 * Every field that stores an id from a system list, by list kind. Saving a
 * list refuses to remove items still referenced here. Keyed by every
 * SystemListKind, so a new kind must state its references (even if none).
 */
export const SYSTEM_LIST_REFERENCES: Record<SystemListKind, ItemReference[]> = {
  'creature-types': [{ modelName: 'Race', path: 'creatureType', usedBy: 'races' }],
  sizes: [{ modelName: 'Race', path: 'size.options', usedBy: 'races' }],
  'movement-types': [{ modelName: 'Race', path: 'movement.movementType', usedBy: 'races' }],
  'sense-types': [{ modelName: 'Race', path: 'senses.sense', usedBy: 'races' }],
  'damage-types': [
    { modelName: 'Race', path: 'resistances.damageType', usedBy: 'race resistances' },
    { modelName: 'Race', path: 'immunities.damageType', usedBy: 'race immunities' },
    { modelName: 'Race', path: 'vulnerabilities.damageType', usedBy: 'race vulnerabilities' }
  ],
  conditions: [
    { modelName: 'Race', path: 'conditionAdvantages.condition', usedBy: 'race condition advantages' },
    { modelName: 'Race', path: 'conditionImmunities.condition', usedBy: 'race condition immunities' },
    { modelName: 'Track', path: 'thresholds.conditions', usedBy: 'track thresholds' }
  ],
  'weapon-proficiencies': [RACE_TRAIT_PROFICIENCIES, ROLE_PROFICIENCIES],
  'armor-proficiencies': [RACE_TRAIT_PROFICIENCIES, ROLE_PROFICIENCIES],
  'tool-proficiencies': [RACE_TRAIT_PROFICIENCIES, ROLE_PROFICIENCIES]
};

/**
 * Every field that stores a Skill id. Saving a system's skills refuses to
 * remove skills still referenced here.
 */
export const SKILL_REFERENCES: ItemReference[] = [
  RACE_TRAIT_PROFICIENCIES,
  ROLE_PROFICIENCIES
];

/**
 * Every field that stores an Ability id. Saving a system's abilities refuses
 * to remove abilities still referenced here.
 */
export const ABILITY_REFERENCES: ItemReference[] = [
  { modelName: 'Role', path: 'primaryAbilities.abilities', usedBy: 'roles (primary abilities)' },
  { modelName: 'Role', path: 'savingThrows', usedBy: 'roles (saving throws)' },
  { modelName: 'Skill', path: 'relatedAbility', usedBy: 'skills' },
  { modelName: 'System', path: 'gameplay.hitPointAbility', usedBy: 'the system (hit point ability)' },
  // Retired from races but kept for future Backgrounds (not shown in the UI)
  { modelName: 'Race', path: 'abilityScoreBonuses.ability', usedBy: 'races (stored ability score bonuses)' }
];

/**
 * Returns one message per removed list item that something still references,
 * e.g. `"Humanoid" is used by races: Human, Elf`.
 */
export const findListItemsInUse = (
  kind: SystemListKind,
  items: Array<{ _id: Types.ObjectId; name: string }>
): Promise<string[]> => findItemsInUse(SYSTEM_LIST_REFERENCES[kind], items);

/**
 * Returns one message per item that one of the references still points at.
 */
export const findItemsInUse = async (
  references: ItemReference[],
  items: Array<{ _id: Types.ObjectId; name: string }>
): Promise<string[]> => {
  const messages: string[] = [];

  for (const { modelName, path, usedBy } of references) {
    const referencing: Array<Record<string, unknown> & { name: string }> = await mongoose
      .model(modelName)
      .find({ [path]: { $in: items.map((item) => item._id) } }, `name ${path}`)
      .setOptions({ skipPopulation: true })
      .lean();

    // The referenced id(s) at a dotted path. Arrays can appear at any step:
    // 'size.options' is a list of ids, 'senses.sense' a list of objects.
    const referencedIds = (doc: Record<string, unknown>): Types.ObjectId[] =>
      path
        .split('.')
        .reduce<unknown[]>(
          (values, key) =>
            values
              .flatMap((value) => (Array.isArray(value) ? value : [value]))
              .map((value) => (value as Record<string, unknown> | null | undefined)?.[key]),
          [doc]
        )
        .flatMap((value) => (Array.isArray(value) ? value : [value]))
        .filter(Boolean) as Types.ObjectId[];

    for (const item of items) {
      const users = referencing.filter((doc) =>
        referencedIds(doc).some((id) => item._id.equals(id))
      );
      if (users.length) {
        messages.push(`"${item.name}" is used by ${usedBy}: ${users.map((doc) => doc.name).join(', ')}`);
      }
    }
  }

  return messages;
};

/**
 * Throws a 400 unless itemId is an item of the given kind in the given system.
 */
export const assertSystemListItem = async (
  systemId: Types.ObjectId,
  kind: SystemListKind,
  itemId: unknown,
  fieldLabel: string
): Promise<void> => {
  const valid =
    typeof itemId === 'string' &&
    Types.ObjectId.isValid(itemId) &&
    (await SystemListItem.exists({ _id: itemId, system: systemId, kind }));
  if (!valid) {
    throw new AppError(`${fieldLabel} must be one of this system's ${kind}`, 400);
  }
};

/**
 * Throws a 400 unless itemIds is a list of distinct items of the given kind in
 * the given system.
 */
export const assertSystemListItems = async (
  systemId: Types.ObjectId,
  kind: SystemListKind,
  itemIds: unknown,
  fieldLabel: string
): Promise<void> => {
  const ids = Array.isArray(itemIds) ? itemIds : null;
  const valid =
    ids !== null &&
    ids.every((id) => typeof id === 'string' && Types.ObjectId.isValid(id)) &&
    new Set(ids).size === ids.length &&
    (await SystemListItem.countDocuments({ _id: { $in: ids }, system: systemId, kind })) === ids.length;
  if (!valid) {
    throw new AppError(`${fieldLabel} must be distinct items from this system's ${kind}`, 400);
  }
};

/**
 * Id of a system's list item by slug (e.g. the 'humanoid' creature type),
 * or null when the system has no such item.
 */
export const findSystemListItemId = async (
  systemId: Types.ObjectId,
  kind: SystemListKind,
  slug: string
): Promise<Types.ObjectId | null> => {
  const item = await SystemListItem.findOne({ system: systemId, kind, slug }, '_id');
  return item?._id ?? null;
};
