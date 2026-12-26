import { Types } from 'mongoose';
import {
  FeatGrantInput,
  FeatureUsesInput,
  FeatureWeaponMasteryInput,
  ProficiencyGrantInput,
  ScalingAmountInput,
  WeaponKind
} from '@mod20/types';
import { parseRichText } from './richText';
import { parseProficiencyGrants } from './proficiencyGrants';
import { parseScalingAmount, AmountColumn } from './scalingAmount';
import { assertSystemListItems } from './systemListRefs';
import { parseFeatGrants } from './featGrants';
import { parsePowerGrants, StoredPowerGrant } from './powerGrants';
import { isHexId } from './objectId';
import { atField } from './fieldErrors';

const AppError = require('./appError');

export const MAX_FEATURE_CHOICES = 5;
export const MAX_CHOICE_OPTIONS = 60;
export const CHOICE_NAME_MAX_LENGTH = 80;
export const PREREQUISITE_MAX_LENGTH = 200;
const OPTION_DESCRIPTION_MAX_LENGTH = 20000;
const WEAPON_KINDS: WeaponKind[] = ['melee', 'ranged'];

/**
 * A choice ready to store. Choices and options sent with an id keep it as
 * _id; new ones get one from Mongoose.
 */
export interface FeatureChoiceSaveData {
  _id?: string;
  name: string;
  count: ScalingAmountInput;
  options: Array<{
    _id?: string;
    name: string;
    description?: string;
    minLevel?: number;
    prerequisite?: string;
    proficiencies: ProficiencyGrantInput[];
    featGrants: FeatGrantInput[];
    powerGrants: StoredPowerGrant[];
  }>;
}

/**
 * A feature's level: a whole number from minLevel (1 for role features, the
 * role's subrole level for subrole features) to the system's max level.
 * Create, update and reorder all use this check.
 */
export const parseLevel = (level: unknown, maxLevel: number, label = 'Feature level', minLevel = 1): number => {
  if (level === undefined || level === null || level === '') {
    throw new AppError('Role and subrole features must have a level', 400);
  }
  if (!Number.isInteger(level) || (level as number) < minLevel || (level as number) > maxLevel) {
    throw new AppError(`${label} must be a whole number from ${minLevel} to ${maxLevel}`, 400);
  }
  return level as number;
};

export const parseOrder = (order: unknown, label = 'Feature order'): number => {
  if (!Number.isInteger(order) || (order as number) < 0) {
    throw new AppError(`${label} must be a whole number of 0 or more`, 400);
  }
  return order as number;
};

export interface FeatureChanges {
  $set: {
    name?: string;
    description?: string;
    level?: number;
    order?: number;
    uses?: FeatureUsesInput;
    proficiencies?: ProficiencyGrantInput[];
    improves?: string;
    showInTable?: boolean;
    choices?: FeatureChoiceSaveData[];
    weaponMastery?: FeatureWeaponMasteryInput;
    featGrants?: FeatGrantInput[];
    powerGrants?: StoredPowerGrant[];
  };
  $unset: { description?: ''; uses?: ''; improves?: ''; weaponMastery?: '' };
}

export interface FeatureOwnerContext {
  systemId: Types.ObjectId;
  maxLevel: number;
  // Whether the owner's features are gained at a level (roles, subroles).
  // A feat's features have no level and improve nothing.
  levelled: boolean;
  ownerLabel: string; // For messages: "role", "subrole", "feat"
  // The lowest level a feature can have: 1 for a role, the role's subrole
  // level for a subrole
  minLevel: number;
  // Ids of the owning role's class table columns (column amounts)
  columns: AmountColumn[];
}

/** Throws a 400 at field unless id is an item of the system's recharges list */
export const assertRecharge = async (systemId: Types.ObjectId, id: unknown, field: string): Promise<string> => {
  const SystemListItem = require('../models/systemListItemModel');
  const valid = typeof id === 'string' && isHexId(id) && (await SystemListItem.exists({ _id: id, system: systemId, kind: 'recharges' }));
  if (!valid) throw new AppError(`${field} must be one of this system's recharges`, 400, field);
  return id as string;
};

/**
 * Validates FeatureUses: an amount restored by a recharge (an item of the
 * system's recharges list), and optionally some uses restored by another
 * recharge (partialRegain: Rage regains 1 on a Short Rest). Amounts are
 * ScalingAmounts of the owner's system and columns. Also used by power
 * grants' casting.
 */
export const parseFeatureUses = async (
  raw: unknown,
  { systemId, columns }: Pick<FeatureOwnerContext, 'systemId' | 'columns'>
): Promise<FeatureUsesInput> => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new AppError('uses must be { amount, recharge, partialRegain? } or null', 400);
  }
  const { amount, recharge, partialRegain } = raw as Record<string, unknown>;
  const uses: FeatureUsesInput = {
    amount: await parseScalingAmount(amount, { systemId, columns, label: 'uses.amount' }),
    recharge: await assertRecharge(systemId, recharge, 'uses.recharge')
  };
  if (partialRegain !== undefined && partialRegain !== null) {
    if (typeof partialRegain !== 'object' || Array.isArray(partialRegain)) {
      throw new AppError('uses.partialRegain must be { recharge, amount } or null', 400, 'uses.partialRegain');
    }
    const regain = partialRegain as Record<string, unknown>;
    const regainRecharge = await assertRecharge(systemId, regain.recharge, 'uses.partialRegain.recharge');
    if (regainRecharge === uses.recharge) {
      throw new AppError(
        'uses.partialRegain needs a different recharge from uses.recharge, which already restores every use',
        400,
        'uses.partialRegain.recharge'
      );
    }
    uses.partialRegain = {
      recharge: regainRecharge,
      amount: await parseScalingAmount(regain.amount, { systemId, columns, label: 'uses.partialRegain.amount' })
    };
  }
  return uses;
};

// A trimmed name of 1 to CHOICE_NAME_MAX_LENGTH characters, or a 400
const requireName = (value: unknown, label: string): string => {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > CHOICE_NAME_MAX_LENGTH) {
    throw new AppError(`${label} needs a name of 1 to ${CHOICE_NAME_MAX_LENGTH} characters`, 400);
  }
  return name;
};

// A subdocument id sent to keep an existing entry, as _id
const keepId = (id: unknown, label: string): { _id?: string } => {
  if (id === undefined || id === null || id === '') return {};
  if (typeof id !== 'string' || !isHexId(id)) throw new AppError(`${label} has an invalid id`, 400);
  return { _id: id };
};

// Throws a 400 unless names are distinct, ignoring case
const assertDistinct = (names: string[], message: (name: string) => string) => {
  const seen = new Set<string>();
  for (const name of names) {
    if (seen.has(name.toLowerCase())) throw new AppError(message(name), 400);
    seen.add(name.toLowerCase());
  }
};

// The fields an option may have; any other is refused
const CHOICE_OPTION_FIELDS = ['id', 'name', 'description', 'minLevel', 'prerequisite', 'proficiencies', 'featGrants', 'powerGrants'];

/** What a choice's options are checked against: the owner's system, levels and columns */
export type ChoiceContext = Pick<FeatureOwnerContext, 'systemId' | 'maxLevel' | 'columns'>;

/**
 * Validates choices (FeatureChoiceInput) of a feature or a race trait: at
 * most MAX_FEATURE_CHOICES, each with a name unique in its owner, a count (a
 * ScalingAmount; a fixed count is no more than the options) and 1 to
 * MAX_CHOICE_OPTIONS options. Options have names unique in their choice, an
 * optional rich text description and plain text prerequisite, an optional
 * minLevel from 1 to maxLevel, and what picking them grants: proficiencies,
 * feats and powers, with the same rules as on the owner itself. Any other
 * field is refused. That minLevel is at least the owner's level is checked
 * by the caller, which knows it. Problems are at their paths
 * ("0.options.2.proficiencies").
 */
export const parseFeatureChoices = async (raw: unknown, context: ChoiceContext): Promise<FeatureChoiceSaveData[]> => {
  if (!Array.isArray(raw)) throw new AppError('choices must be a list', 400);
  if (raw.length > MAX_FEATURE_CHOICES) {
    throw new AppError(`At most ${MAX_FEATURE_CHOICES} choices`, 400);
  }

  const choices: FeatureChoiceSaveData[] = [];
  for (const [choiceIndex, entry] of raw.entries()) {
    choices.push(
      await atField(choiceIndex, async (): Promise<FeatureChoiceSaveData> => {
        const { id, name, count, options } = (entry ?? {}) as Record<string, unknown>;
        const choiceName = atField('name', () => requireName(name, `Choice ${choiceIndex + 1}`));
        const label = `Choice "${choiceName}"`;

        if (!Array.isArray(options) || options.length < 1 || options.length > MAX_CHOICE_OPTIONS) {
          throw new AppError(`${label} needs 1 to ${MAX_CHOICE_OPTIONS} options`, 400, 'options');
        }
        const parsedOptions: FeatureChoiceSaveData['options'] = [];
        for (const [optionIndex, option] of options.entries()) {
          parsedOptions.push(
            await atField(`options.${optionIndex}`, () => parseChoiceOption(option, `${label}, option ${optionIndex + 1}`, context))
          );
        }
        assertDistinct(
          parsedOptions.map((option) => option.name),
          (optionName) => `${label} has two options named "${optionName}"`
        );

        const parsedCount = await atField('count', () => parseScalingAmount(count, { ...context, label: `${label}: count` }));
        if (parsedCount.type === 'fixed' && parsedCount.value > parsedOptions.length) {
          throw new AppError(`${label}: can't choose ${parsedCount.value} of ${parsedOptions.length} options`, 400, 'count');
        }

        return { ...keepId(id, label), name: choiceName, count: parsedCount, options: parsedOptions };
      })
    );
  }
  assertDistinct(
    choices.map((choice) => choice.name),
    (choiceName) => `Two choices are named "${choiceName}"`
  );

  return choices;
};

// One option of a choice: its text, level and prerequisite, and its grants
const parseChoiceOption = async (option: unknown, position: string, context: ChoiceContext) => {
  if (typeof option !== 'object' || option === null || Array.isArray(option)) {
    throw new AppError(`${position} must be an object`, 400);
  }
  const fields = option as Record<string, unknown>;
  const unknown = Object.keys(fields).filter((field) => !CHOICE_OPTION_FIELDS.includes(field));
  if (unknown.length) {
    throw new AppError(`${position}: unknown field${unknown.length > 1 ? 's' : ''} ${unknown.join(', ')}`, 400, unknown[0]);
  }
  const optionName = atField('name', () => requireName(fields.name, position));
  const optionLabel = position.replace(/option \d+$/, `option "${optionName}"`);

  const { minLevel, prerequisite } = fields;
  // Rich text; null clears it
  const description = atField('description', () => {
    const text = fields.description === null ? undefined : parseRichText(fields.description, `${optionLabel}: description`);
    if (text && text.length > OPTION_DESCRIPTION_MAX_LENGTH) throw new AppError(`${optionLabel}: description is too long`, 400);
    return text;
  });
  const prerequisiteText = atField('prerequisite', () => {
    if (prerequisite !== undefined && prerequisite !== null && typeof prerequisite !== 'string') {
      throw new AppError(`${optionLabel}: prerequisite must be text`, 400);
    }
    const text = typeof prerequisite === 'string' ? prerequisite.trim() : '';
    if (text.length > PREREQUISITE_MAX_LENGTH) {
      throw new AppError(`${optionLabel}: prerequisite must have ${PREREQUISITE_MAX_LENGTH} characters or fewer`, 400);
    }
    return text;
  });
  const hasMinLevel = minLevel !== undefined && minLevel !== null;

  // What picking it grants, as on the owner itself
  const proficiencies = await atField('proficiencies', () => parseProficiencyGrants(fields.proficiencies, context.systemId, optionLabel));
  const featGrants = await atField('featGrants', () => parseFeatGrants(fields.featGrants, context.systemId, optionLabel, context.columns));
  const powerGrants = await atField('powerGrants', () =>
    parsePowerGrants(fields.powerGrants, { systemId: context.systemId, columns: context.columns, label: optionLabel, maxLevel: context.maxLevel })
  );

  return {
    ...keepId(fields.id, optionLabel),
    name: optionName,
    ...(description && { description }),
    ...(hasMinLevel && { minLevel: atField('minLevel', () => parseLevel(minLevel, context.maxLevel, `${optionLabel}: minLevel`)) }),
    ...(prerequisiteText && { prerequisite: prerequisiteText }),
    proficiencies,
    featGrants,
    powerGrants
  };
};

/**
 * Validates the Weapon Mastery a feature grants: a count (a ScalingAmount,
 * such as a Weapon Mastery column), 1 or more distinct weapon categories of
 * the system, and optionally only melee or only ranged weapons
 */
export const parseFeatureWeaponMastery = async (
  raw: unknown,
  { systemId, columns }: FeatureOwnerContext
): Promise<FeatureWeaponMasteryInput> => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError('weaponMastery must be { count, categories, kind? } or null', 400);
  }
  const { count, categories, kind } = raw as Record<string, unknown>;
  if (!Array.isArray(categories) || categories.length === 0) {
    throw new AppError('Weapon Mastery needs at least one weapon category', 400);
  }
  await assertSystemListItems(systemId, 'weapon-categories', categories, 'weaponMastery.categories');
  if (kind !== undefined && !WEAPON_KINDS.includes(kind as WeaponKind)) {
    throw new AppError('weaponMastery.kind must be "melee" or "ranged"', 400);
  }

  return {
    count: await parseScalingAmount(count, { systemId, columns, label: 'weaponMastery.count' }),
    categories: categories as string[],
    ...(kind !== undefined && { kind: kind as WeaponKind })
  };
};

/**
 * Validates a feature create or update body (FeatureInput). Only the fields
 * below are read (entity, entityType and system come from the URL). A create
 * needs a name, and a level for levelled owners (roles, subroles); feat
 * features take no level and no improves. A description must be rich text; an empty editor
 * ("<p></p>") or null clears it, as null clears uses, improves and weaponMastery. Name
 * length is checked by the model; that improves is an earlier feature of the
 * same owner, and that choice option levels are at least the feature's, are
 * checked by the controller (it needs the owner's stored features).
 */
export const parseFeatureInput = async (
  body: unknown,
  context: FeatureOwnerContext,
  { partial }: { partial: boolean }
): Promise<FeatureChanges> => {
  const input = (body ?? {}) as Record<string, unknown>;
  const changes: FeatureChanges = { $set: {}, $unset: {} };

  if (input.name !== undefined) {
    if (typeof input.name !== 'string') throw new AppError('name must be text', 400);
    changes.$set.name = input.name;
  } else if (!partial) {
    throw new AppError('Feature name is required', 400);
  }

  if (input.description !== undefined) {
    // Rich text; null or an empty editor removes it
    const description = input.description === null ? undefined : parseRichText(input.description, 'description');
    if (description) changes.$set.description = description;
    else changes.$unset.description = '';
  }

  if (!context.levelled) {
    if (input.level !== undefined && input.level !== null) {
      throw new AppError(`A ${context.ownerLabel}'s features have no level`, 400);
    }
  } else if (input.level !== undefined || !partial) {
    changes.$set.level = parseLevel(input.level, context.maxLevel, 'Feature level', context.minLevel);
  }
  if (input.order !== undefined) changes.$set.order = parseOrder(input.order);

  if (input.uses === null) changes.$unset.uses = '';
  else if (input.uses !== undefined) changes.$set.uses = await parseFeatureUses(input.uses, context);

  if (input.proficiencies !== undefined) {
    changes.$set.proficiencies = await parseProficiencyGrants(input.proficiencies, context.systemId, 'Feature');
  }

  if (input.improves === null || input.improves === '') {
    changes.$unset.improves = '';
  } else if (input.improves !== undefined) {
    if (!context.levelled) {
      throw new AppError(`A ${context.ownerLabel}'s features can't improve other features`, 400);
    }
    if (typeof input.improves !== 'string' || !isHexId(input.improves)) {
      throw new AppError('improves must be a feature id or null', 400);
    }
    changes.$set.improves = input.improves;
  }

  if (input.choices !== undefined) changes.$set.choices = await atField('choices', () => parseFeatureChoices(input.choices, context));

  if (input.weaponMastery === null) changes.$unset.weaponMastery = '';
  else if (input.weaponMastery !== undefined) {
    changes.$set.weaponMastery = await parseFeatureWeaponMastery(input.weaponMastery, context);
  }

  // Feats the feature grants; column counts use the owner's columns
  if (input.featGrants !== undefined) {
    changes.$set.featGrants = await parseFeatGrants(input.featGrants, context.systemId, 'Feature', context.columns);
  }

  // Domain Spells, Magic Initiate: fixed powers or a choice
  if (input.powerGrants !== undefined) {
    changes.$set.powerGrants = await parsePowerGrants(input.powerGrants, {
      systemId: context.systemId,
      columns: context.columns,
      label: 'Feature',
      maxLevel: context.maxLevel
    });
  }

  if (input.showInTable !== undefined) {
    if (typeof input.showInTable !== 'boolean') throw new AppError('showInTable must be true or false', 400);
    changes.$set.showInTable = input.showInTable;
  }

  return changes;
};
