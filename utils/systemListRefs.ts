import mongoose, { Types } from 'mongoose';
import { SystemListKind } from '@mod20/types';
import { powerGrantReferences } from './powerGrantRefs';
import { amountPaths } from './scalingAmount';
import { isHexId } from './objectId';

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
const ROLE_MULTICLASS_PROFICIENCIES: ItemReference = {
  modelName: 'Role',
  path: 'multiclass.proficiencies.options',
  usedBy: 'roles (multiclassing)'
};
const SUBROLE_PROFICIENCIES: ItemReference = {
  modelName: 'Subrole',
  path: 'proficiencies.options',
  usedBy: 'subroles'
};
const FEATURE_PROFICIENCIES: ItemReference = {
  modelName: 'Feature',
  path: 'proficiencies.options',
  usedBy: 'features'
};
const FEAT_PROFICIENCIES: ItemReference = {
  modelName: 'Feat',
  path: 'proficiencies.options',
  usedBy: 'feats'
};
const BACKGROUND_PROFICIENCIES: ItemReference = {
  modelName: 'Background',
  path: 'proficiencies.options',
  usedBy: 'backgrounds'
};
// Choice options and lineage options grant proficiencies too
const OPTION_PROFICIENCY_PLACES = [
  { modelName: 'Feature', prefix: 'choices.options.proficiencies', usedBy: 'feature options' },
  { modelName: 'Race', prefix: 'traits.choices.options.proficiencies', usedBy: 'race trait options' },
  { modelName: 'Race', prefix: 'lineages.options.proficiencies', usedBy: 'race lineage options' }
];
// Everything that grants proficiencies
const PROFICIENCY_GRANTS: ItemReference[] = [
  ...OPTION_PROFICIENCY_PLACES.map(({ modelName, prefix, usedBy }) => ({ modelName, path: `${prefix}.options`, usedBy })),
  RACE_TRAIT_PROFICIENCIES,
  ROLE_PROFICIENCIES,
  ROLE_MULTICLASS_PROFICIENCIES,
  SUBROLE_PROFICIENCIES,
  FEATURE_PROFICIENCIES,
  FEAT_PROFICIENCIES,
  BACKGROUND_PROFICIENCIES
];
// The languages every character of the system knows
const SYSTEM_STARTING_LANGUAGES: ItemReference = {
  modelName: 'System',
  path: 'gameplay.startingLanguages.options',
  usedBy: 'the system (starting languages)'
};
// Groups proficiency choices offer instead of options: tool groups and
// language categories
const PROFICIENCY_GRANT_GROUPS: ItemReference[] = [
  { modelName: 'Race', path: 'traits.proficiencies.group', usedBy: 'race traits' },
  { modelName: 'Role', path: 'proficiencies.group', usedBy: 'roles' },
  { modelName: 'Role', path: 'multiclass.proficiencies.group', usedBy: 'roles (multiclassing)' },
  { modelName: 'Subrole', path: 'proficiencies.group', usedBy: 'subroles' },
  { modelName: 'Feature', path: 'proficiencies.group', usedBy: 'features' },
  { modelName: 'Feat', path: 'proficiencies.group', usedBy: 'feats' },
  { modelName: 'Background', path: 'proficiencies.group', usedBy: 'backgrounds' },
  { modelName: 'System', path: 'gameplay.startingLanguages.group', usedBy: 'the system (starting languages)' },
  ...OPTION_PROFICIENCY_PLACES.map(({ modelName, prefix, usedBy }) => ({ modelName, path: `${prefix}.group`, usedBy }))
];
// Everywhere feat grants are stored, by the query path to the grants
const FEAT_GRANT_PLACES = [
  { modelName: 'Feature', prefix: 'featGrants', usedBy: 'features (feat grants)' },
  { modelName: 'Feature', prefix: 'choices.options.featGrants', usedBy: 'feature options (feat grants)' },
  { modelName: 'Race', prefix: 'traits.featGrants', usedBy: 'race traits (feat grants)' },
  { modelName: 'Race', prefix: 'traits.choices.options.featGrants', usedBy: 'race trait options (feat grants)' },
  { modelName: 'Background', prefix: 'featGrants', usedBy: 'backgrounds (feat grants)' }
];
const featGrantReferences = (field: string): ItemReference[] =>
  FEAT_GRANT_PLACES.map(({ modelName, prefix, usedBy }) => ({ modelName, path: `${prefix}.${field}`, usedBy }));
// Weapon, armor or tool proficiencies a feat needs ("Medium Armor training")
const FEAT_PREREQUISITE_PROFICIENCIES: ItemReference = {
  modelName: 'Feat',
  path: 'prerequisites.proficiencies',
  usedBy: 'feats (prerequisites)'
};

/**
 * Every field that stores an id from a system list, by list kind. Saving a
 * list refuses to remove items still referenced here. Keyed by every
 * SystemListKind, so a new kind must state its references (even if none).
 */
export const SYSTEM_LIST_REFERENCES: Record<SystemListKind, ItemReference[]> = {
  'creature-types': [{ modelName: 'Race', path: 'creatureType', usedBy: 'races' }],
  sizes: [{ modelName: 'Race', path: 'size.options', usedBy: 'races' }],
  'movement-types': [
    { modelName: 'Race', path: 'movement.movementType', usedBy: 'races' },
    { modelName: 'Race', path: 'lineages.options.movement.movementType', usedBy: 'race lineage options (movement)' }
  ],
  'sense-types': [
    { modelName: 'Race', path: 'senses.sense', usedBy: 'races' },
    { modelName: 'Race', path: 'lineages.options.senses.sense', usedBy: 'race lineage options (senses)' }
  ],
  'damage-types': [
    { modelName: 'Equipment', path: 'weapon.damage.damageType', usedBy: 'weapons' },
    { modelName: 'Race', path: 'resistances.damageType', usedBy: 'race resistances' },
    { modelName: 'Race', path: 'immunities.damageType', usedBy: 'race immunities' },
    { modelName: 'Race', path: 'vulnerabilities.damageType', usedBy: 'race vulnerabilities' },
    { modelName: 'Race', path: 'lineages.options.resistances.damageType', usedBy: 'race lineage options (resistances)' },
    { modelName: 'Power', path: 'damageTypes', usedBy: 'powers' },
    { modelName: 'Power', path: 'effects.damageTypes', usedBy: 'powers (damage)' }
  ],
  conditions: [
    { modelName: 'Race', path: 'conditionAdvantages.condition', usedBy: 'race condition advantages' },
    { modelName: 'Race', path: 'conditionImmunities.condition', usedBy: 'race condition immunities' },
    { modelName: 'Track', path: 'thresholds.conditions', usedBy: 'track thresholds' },
    { modelName: 'Power', path: 'conditions', usedBy: 'powers' }
  ],
  'weapon-categories': [
    { modelName: 'SystemListItem', path: 'weaponCategory', usedBy: 'weapon proficiencies' },
    { modelName: 'Equipment', path: 'weapon.category', usedBy: 'weapons' },
    { modelName: 'Feature', path: 'weaponMastery.categories', usedBy: 'features (weapon mastery)' }
  ],
  'weapon-properties': [{ modelName: 'Equipment', path: 'weapon.properties.property', usedBy: 'weapons' }],
  'mastery-properties': [{ modelName: 'Equipment', path: 'weapon.mastery', usedBy: 'weapons (mastery)' }],
  'weapon-proficiencies': [...PROFICIENCY_GRANTS, FEAT_PREREQUISITE_PROFICIENCIES],
  'armor-categories': [
    { modelName: 'SystemListItem', path: 'armorCategory', usedBy: 'armor proficiencies' },
    { modelName: 'Equipment', path: 'armor.category', usedBy: 'armor' }
  ],
  'armor-proficiencies': [...PROFICIENCY_GRANTS, FEAT_PREREQUISITE_PROFICIENCIES],
  'tool-groups': [
    { modelName: 'SystemListItem', path: 'group', usedBy: 'tool proficiencies' },
    ...PROFICIENCY_GRANT_GROUPS
  ],
  'tool-proficiencies': [
    ...PROFICIENCY_GRANTS,
    FEAT_PREREQUISITE_PROFICIENCIES,
    { modelName: 'Equipment', path: 'tool.proficiency', usedBy: 'tools' }
  ],
  'gear-categories': [
    { modelName: 'Equipment', path: 'gear.category', usedBy: 'gear' },
    { modelName: 'Role', path: 'casting.focus', usedBy: 'roles (casting focus)' },
    { modelName: 'Subrole', path: 'casting.focus', usedBy: 'subroles (casting focus)' }
  ],
  'feat-categories': [
    { modelName: 'Feat', path: 'category', usedBy: 'feats' },
    ...featGrantReferences('categories')
  ],
  'language-categories': [{ modelName: 'Language', path: 'category', usedBy: 'languages' }, ...PROFICIENCY_GRANT_GROUPS],
  'time-units': [
    { modelName: 'Power', path: 'castingTime.unit', usedBy: 'powers (casting time)' },
    { modelName: 'Power', path: 'duration.unit', usedBy: 'powers (duration)' }
  ],
  'area-shapes': [{ modelName: 'Power', path: 'area.shape', usedBy: 'powers (area)' }],
  // Uses (and their partial regains), resource tables and prepared changes
  recharges: [
    { modelName: 'Feature', path: 'uses.recharge', usedBy: 'features (uses)' },
    { modelName: 'Feature', path: 'uses.partialRegain.recharge', usedBy: 'features (partial regain)' },
    { modelName: 'Race', path: 'traits.uses.recharge', usedBy: 'race traits (uses)' },
    { modelName: 'Race', path: 'traits.uses.partialRegain.recharge', usedBy: 'race traits (partial regain)' },
    ...powerGrantReferences('casting.uses.recharge'),
    ...powerGrantReferences('casting.uses.partialRegain.recharge'),
    { modelName: 'PowerSystem', path: 'resourceTables.recharge', usedBy: 'power systems (resource tables)' },
    { modelName: 'Role', path: 'casting.changePrepared.recharge', usedBy: 'roles (changing prepared powers)' },
    { modelName: 'Subrole', path: 'casting.changePrepared.recharge', usedBy: 'subroles (changing prepared powers)' }
  ]
};

// References to the ability of an amount at path and of its plus
const amountAbilityReferences = (modelName: string, path: string, usedBy: string): ItemReference[] =>
  amountPaths(path).map((amountPath) => ({ modelName, path: `${amountPath}.ability`, usedBy }));
const powerGrantAmountAbilities = (path: string): ItemReference[] =>
  amountPaths(path).flatMap((amountPath) => powerGrantReferences(`${amountPath}.ability`));

/**
 * Every field that stores a Language id. Saving a system's languages, or
 * deleting one, refuses while something here still uses it.
 */
export const LANGUAGE_REFERENCES: ItemReference[] = [...PROFICIENCY_GRANTS, SYSTEM_STARTING_LANGUAGES];

/**
 * Every field that stores a Feat id. Deleting a feat refuses while another
 * still points at it.
 */
export const FEAT_REFERENCES: ItemReference[] = [
  { modelName: 'Feat', path: 'prerequisites.feats', usedBy: 'feats (prerequisites)' },
  ...featGrantReferences('feats')
];

/**
 * Every field that stores an Equipment id. Deleting an item refuses while
 * another item still points at it.
 */
export const EQUIPMENT_REFERENCES: ItemReference[] = [
  { modelName: 'Equipment', path: 'weapon.properties.ammunition', usedBy: 'weapons (ammunition)' },
  { modelName: 'Equipment', path: 'tool.craft', usedBy: 'tools (craft)' },
  { modelName: 'Equipment', path: 'pack.contents.item', usedBy: 'packs' },
  { modelName: 'Role', path: 'startingEquipment.options.items.item', usedBy: 'roles (starting equipment)' },
  { modelName: 'Background', path: 'startingEquipment.options.items.item', usedBy: 'backgrounds (starting equipment)' }
];

/**
 * Every field that stores a Skill id. Saving a system's skills refuses to
 * remove skills still referenced here.
 */
export const SKILL_REFERENCES: ItemReference[] = [
  ...PROFICIENCY_GRANTS,
  { modelName: 'Equipment', path: 'armor.disadvantageSkill', usedBy: 'armor (disadvantage)' }
];

/**
 * Every field that stores an Ability id. Saving a system's abilities refuses
 * to remove abilities still referenced here.
 */
export const ABILITY_REFERENCES: ItemReference[] = [
  { modelName: 'Role', path: 'primaryAbilities.abilities', usedBy: 'roles (primary abilities)' },
  { modelName: 'Role', path: 'savingThrows', usedBy: 'roles (saving throws)' },
  { modelName: 'Role', path: 'multiclass.prerequisites.abilities', usedBy: 'roles (multiclass prerequisites)' },
  // Ability modifier amounts (ScalingAmount)
  ...amountAbilityReferences('Feature', 'uses.amount', 'features (uses)'),
  ...amountAbilityReferences('Feature', 'uses.partialRegain.amount', 'features (partial regain)'),
  ...amountAbilityReferences('Feature', 'choices.count', 'features (choice counts)'),
  ...amountAbilityReferences('Feature', 'weaponMastery.count', 'features (weapon mastery)'),
  ...amountPaths('count').flatMap((path) => featGrantReferences(`${path}.ability`)),
  // Race traits: uses and choice counts (a feature's), lineages: casting abilities
  ...amountAbilityReferences('Race', 'traits.uses.amount', 'race traits (uses)'),
  ...amountAbilityReferences('Race', 'traits.uses.partialRegain.amount', 'race traits (partial regain)'),
  ...amountAbilityReferences('Race', 'traits.choices.count', 'race traits (choice counts)'),
  { modelName: 'Race', path: 'lineages.castingAbilities', usedBy: 'race lineages (casting abilities)' },
  { modelName: 'Skill', path: 'relatedAbility', usedBy: 'skills' },
  { modelName: 'Feat', path: 'abilityScoreIncrease.abilities', usedBy: 'feats (ability score increases)' },
  { modelName: 'Feat', path: 'prerequisites.abilityScores.abilities', usedBy: 'feats (prerequisites)' },
  { modelName: 'Background', path: 'abilityScoreIncrease.abilities', usedBy: 'backgrounds (ability score increases)' },
  { modelName: 'Equipment', path: 'tool.ability', usedBy: 'tools' },
  { modelName: 'Equipment', path: 'armor.armorClass.ability.ability', usedBy: 'armor (Armor Class)' },
  { modelName: 'Equipment', path: 'armor.requirement.ability', usedBy: 'armor (requirements)' },
  { modelName: 'System', path: 'gameplay.hitPointAbility', usedBy: 'the system (hit point ability)' },
  // Casting abilities, and ability modifier amounts of tier 0 and prepared counts
  { modelName: 'Role', path: 'casting.ability', usedBy: 'roles (casting)' },
  ...amountAbilityReferences('Role', 'casting.tierZero', 'roles (casting)'),
  ...amountAbilityReferences('Role', 'casting.prepared', 'roles (casting)'),
  { modelName: 'Subrole', path: 'casting.ability', usedBy: 'subroles (casting)' },
  ...amountAbilityReferences('Subrole', 'casting.tierZero', 'subroles (casting)'),
  ...amountAbilityReferences('Subrole', 'casting.prepared', 'subroles (casting)'),
  { modelName: 'Power', path: 'savingThrow', usedBy: 'powers (saving throws)' },
  // Power grants: choice counts and their own casting
  ...powerGrantAmountAbilities('count'),
  ...powerGrantReferences('casting.ability'),
  ...powerGrantAmountAbilities('casting.uses.amount'),
  ...powerGrantAmountAbilities('casting.uses.partialRegain.amount')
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
    isHexId(itemId) &&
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
    ids.every((id) => typeof id === 'string' && isHexId(id)) &&
    new Set(ids).size === ids.length &&
    (await SystemListItem.countDocuments({ _id: { $in: ids }, system: systemId, kind })) === ids.length;
  if (!valid) {
    throw new AppError(`${fieldLabel} must be distinct items from this system's ${kind}`, 400);
  }
};

/**
 * Id of the default item of a system's list (SYSTEM_LIST_KINDS_WITH_DEFAULT:
 * the Humanoid creature type), or null when the list has none.
 */
export const findDefaultListItemId = async (systemId: Types.ObjectId, kind: SystemListKind): Promise<Types.ObjectId | null> => {
  const item = await SystemListItem.findOne({ system: systemId, kind, isDefault: true }, '_id');
  return item?._id ?? null;
};
