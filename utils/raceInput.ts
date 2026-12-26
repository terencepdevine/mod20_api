import { Types } from 'mongoose';
import {
  RaceSenseInput,
  RaceSenseLink,
  RaceLoreSectionInput,
  SystemListKind
} from '@mod20/types';
import { assertSystemListItem, assertSystemListItems, findDefaultListItemId } from './systemListRefs';
import { parseCharacterSheets, parseOrderedImages } from './mediaInput';
import { assertMediaInSystem } from './mediaRefs';
import { parseProficiencyGrants } from './proficiencyGrants';
import { parseFeatGrants } from './featGrants';
import { parsePowerGrants } from './powerGrants';
import { parseRichText } from './richText';
import { findMovementProblem } from './raceMovement';
import { AmountColumn } from './scalingAmount';
import { isHexId } from './objectId';

const Race = require('../models/raceModel');
const System = require('../models/systemModel');
const SystemListItem = require('../models/systemListItemModel');
const Trait = require('../models/traitModel');
import { atField, FieldError, FieldErrors } from './fieldErrors';
import { parseFeatureChoices, parseFeatureUses } from './featureInput';

const AppError = require('./appError');

/**
 * The highest character level in a system. The system exists (findSystemId
 * resolved it), and maxLevel has a schema default.
 */
const findMaxLevel = async (systemId: Types.ObjectId): Promise<number> => {
  const system = await System.findById(systemId, 'gameplay.maxLevel', { skipPopulation: true });
  return system.gameplay.maxLevel;
};

const MAX_LINEAGES = 5;
const MAX_LINEAGE_OPTIONS = 12;

// Trimmed text, or a 400 unless it's text of 1 to max characters
const requireText = (value: unknown, max: number, message: string): string => {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > max) throw new AppError(`${message} (1 to ${max} characters)`, 400);
  return text;
};

// Trimmed optional text (undefined when empty), or a 400 when too long or not text
const optionalText = (value: unknown, max: number, label: string): string | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new AppError(`${label} must be text`, 400);
  const text = value.trim();
  if (text.length > max) throw new AppError(`${label} must have ${max} characters or fewer`, 400);
  return text || undefined;
};

// A subdocument id sent to keep an existing entry, as _id
const keepId = (id: unknown, label: string): { _id?: string } => {
  if (id === undefined || id === null || id === '') return {};
  if (typeof id !== 'string' || !isHexId(id)) throw new AppError(`${label} has an invalid id`, 400);
  return { _id: id };
};

// The fields a lineage option may have; any other is refused
const LINEAGE_OPTION_FIELDS = ['id', 'name', 'description', 'levels', 'resistances', 'senses', 'movement', 'proficiencies'];

/**
 * A lineage option's resistances: distinct damage types of the system's
 * list, each with an optional short note
 */
const parseOptionResistances = async (raw: unknown, systemId: Types.ObjectId) => {
  if (!Array.isArray(raw)) throw new AppError('resistances must be a list', 400);
  const entries = raw.map((entry: unknown, index: number) => {
    const { damageType, note } = (entry ?? {}) as Record<string, unknown>;
    return { damageType: damageType as string, note: atField(`${index}.note`, () => parseNote(note, `Resistance ${index + 1}`)) };
  });
  const ids = entries.map((entry) => entry.damageType);
  if (new Set(ids).size !== ids.length) throw new AppError('A damage type can only be resisted once', 400);
  await assertSystemListItems(systemId, 'damage-types', ids, 'Resistances');
  return entries.map(({ damageType, note }) => ({ damageType, ...(note && { note }) }));
};

/**
 * Validates lineage choices (RaceLineageInput) and returns them ready to store.
 * A race has at most 5 lineages with distinct names. A lineage can list the
 * abilities its spellcasting ability is picked from (castingAbilities:
 * distinct abilities of the system), and has 2 to 12 options with distinct
 * names. Each option's levels are distinct whole levels from 1 to the
 * system's max level, sorted, each with text; its resistances, senses,
 * movement and proficiencies follow the race's own rules. A level's power
 * grant with a casting ability uses "choice" or one of the lineage's
 * casting abilities, when it lists them. Unknown option fields are refused.
 * Problems are at their paths ("0.options.2.senses").
 */
const parseRaceLineages = async (raw: unknown, systemId: Types.ObjectId) => {
  if (!Array.isArray(raw)) throw new AppError('lineages must be a list', 400);
  if (raw.length > MAX_LINEAGES) throw new AppError(`A race can have at most ${MAX_LINEAGES} lineages`, 400);
  const maxLevel = await findMaxLevel(systemId);
  const Ability = require('../models/abilityModel');

  const distinct = (names: string[], message: string) => {
    if (new Set(names.map((name) => name.toLowerCase())).size !== names.length) {
      throw new AppError(message, 400);
    }
  };

  const lineages = [];
  for (const [lineageIndex, entry] of raw.entries()) {
    lineages.push(
      await atField(lineageIndex, async () => {
        const { id, name, description, options, castingAbilities } = (entry ?? {}) as Record<string, unknown>;
        const lineageLabel = `Lineage ${lineageIndex + 1}`;
        const lineageName = atField('name', () => requireText(name, 80, `${lineageLabel} needs a name`));

        // The abilities the player picks the lineage's spellcasting ability from
        const abilityIds: string[] = await atField('castingAbilities', async () => {
          if (castingAbilities === undefined || castingAbilities === null) return [];
          const found: Array<{ _id: Types.ObjectId }> =
            Array.isArray(castingAbilities) && castingAbilities.every(isHexId) && new Set(castingAbilities).size === castingAbilities.length
              ? await Ability.find({ _id: { $in: castingAbilities }, system: systemId }, '_id').sort({ order: 1 }).lean()
              : [];
          if (!Array.isArray(castingAbilities) || found.length !== castingAbilities.length) {
            throw new AppError(`"${lineageName}": castingAbilities must be distinct abilities of this system`, 400);
          }
          // In the system's order
          return found.map((ability) => ability._id.toString());
        });

        if (!Array.isArray(options) || options.length < 2 || options.length > MAX_LINEAGE_OPTIONS) {
          throw new AppError(`"${lineageName}" needs 2 to ${MAX_LINEAGE_OPTIONS} options to choose from`, 400, 'options');
        }
        const parsedOptions = [];
        for (const [optionIndex, option] of options.entries()) {
          parsedOptions.push(
            await atField(`options.${optionIndex}`, async () => {
              const fields = (option ?? {}) as Record<string, unknown>;
              const optionLabel = `"${lineageName}" option ${optionIndex + 1}`;
              const unknown = Object.keys(fields).filter((field) => !LINEAGE_OPTION_FIELDS.includes(field));
              if (unknown.length) {
                throw new AppError(`${optionLabel}: unknown field${unknown.length > 1 ? 's' : ''} ${unknown.join(', ')}`, 400, unknown[0]);
              }
              const optionName = atField('name', () => requireText(fields.name, 80, `${optionLabel} needs a name`));
              if (!Array.isArray(fields.levels)) throw new AppError(`${optionLabel}: levels must be a list`, 400, 'levels');

              // Each level's text, and the powers it grants (no class table columns to count)
              const levels = [];
              for (const [levelIndex, levelEntry] of fields.levels.entries()) {
                levels.push(
                  await atField(`levels.${levelIndex}`, async () => {
                    const { level, text, powerGrants } = (levelEntry ?? {}) as Record<string, unknown>;
                    if (!Number.isInteger(level) || (level as number) < 1 || (level as number) > maxLevel) {
                      throw new AppError(`"${optionName}": each level must be a whole number from 1 to ${maxLevel}`, 400, 'level');
                    }
                    return {
                      level: level as number,
                      text: atField('text', () => requireText(text, 1000, `"${optionName}" level ${level} needs text`)),
                      powerGrants: await atField('powerGrants', () =>
                        parsePowerGrants(powerGrants, {
                          systemId,
                          columns: [],
                          label: `"${optionName}" level ${level}`,
                          maxLevel,
                          castingAbilities: abilityIds
                        })
                      )
                    };
                  })
                );
              }
              levels.sort((a, b) => a.level - b.level);
              if (new Set(levels.map((levelEntry) => levelEntry.level)).size !== levels.length) {
                throw new AppError(`"${optionName}": each level can appear only once`, 400, 'levels');
              }

              const optionDescription = atField('description', () =>
                optionalText(fields.description, 500, `"${optionName}" description`)
              );
              // The option's mechanics; its senses and movement replace the race's own of the same type
              const none = (value: unknown) => value === undefined || value === null;
              return {
                ...keepId(fields.id, optionLabel),
                name: optionName,
                ...(optionDescription && { description: optionDescription }),
                levels,
                resistances: none(fields.resistances) ? [] : await atField('resistances', () => parseOptionResistances(fields.resistances, systemId)),
                senses: none(fields.senses) ? [] : await atField('senses', () => parseRaceSenses(fields.senses, systemId)),
                movement: none(fields.movement) ? [] : await atField('movement', () => parseRaceMovement(fields.movement, systemId)),
                proficiencies: await atField('proficiencies', () => parseProficiencyGrants(fields.proficiencies, systemId, optionLabel))
              };
            })
          );
        }
        distinct(parsedOptions.map((option) => option.name), `"${lineageName}" has two options with the same name`);

        // Rich text; null or an empty editor means no description
        const lineageDescription = atField('description', () => {
          const text = description === null ? undefined : parseRichText(description, `"${lineageName}" description`);
          if (text && text.length > 20000) throw new AppError(`"${lineageName}" description must have 20000 characters or fewer`, 400);
          return text;
        });
        return {
          ...keepId(id, lineageLabel),
          name: lineageName,
          ...(lineageDescription && { description: lineageDescription }),
          castingAbilities: abilityIds,
          options: parsedOptions
        };
      })
    );
  }
  distinct(lineages.map((lineage) => lineage.name), 'Two lineages have the same name');

  return lineages;
};

/**
 * Validates RaceTraitInput links and returns them ready to store: each trait
 * belongs to the race's system and appears once, and level is a whole number
 * from 1 to the system's max level. uses are a feature's uses and choices a
 * feature's choices (parseFeatureUses, parseFeatureChoices), with no class
 * table columns to count; a choice option's minLevel is at least the trait's
 * level. Proficiency, feat and power grants follow a feature's rules.
 * Problems are at their paths ("2.uses.amount").
 */
const parseRaceTraits = async (raw: unknown, systemId: Types.ObjectId) => {
  if (!Array.isArray(raw)) throw new AppError('traits must be a list', 400);

  const maxLevel = await findMaxLevel(systemId);
  // A race has no class table: no amount counts a column
  const context = { systemId, maxLevel, columns: [] as AmountColumn[] };

  const links = [];
  for (const [index, link] of raw.entries()) {
    links.push(
      await atField(index, async () => {
        const { trait, level, uses, proficiencies, featGrants, powerGrants, choices } = (link ?? {}) as Record<string, unknown>;
        const position = `Trait ${index + 1}`;

        if (typeof trait !== 'string' || !isHexId(trait)) throw new AppError(`${position} needs a trait`, 400, 'trait');
        const hasLevel = level !== undefined && level !== null;
        if (hasLevel && (!Number.isInteger(level) || (level as number) < 1 || (level as number) > maxLevel)) {
          throw new AppError(`${position}: level must be a whole number from 1 to ${maxLevel}`, 400, 'level');
        }

        const parsedChoices =
          choices === undefined || choices === null ? [] : await atField('choices', () => parseFeatureChoices(choices, context));
        // Options can't be picked before the trait is gained
        parsedChoices.forEach((choice, choiceIndex) =>
          choice.options.forEach((option, optionIndex) => {
            if (hasLevel && option.minLevel !== undefined && option.minLevel < (level as number)) {
              throw new AppError(
                `${position}: option "${option.name}" of "${choice.name}" has a minimum level (${option.minLevel}) below the trait's (${level})`,
                400,
                `choices.${choiceIndex}.options.${optionIndex}.minLevel`
              );
            }
          })
        );

        return {
          trait,
          ...(hasLevel && { level: level as number }),
          ...(uses !== undefined && uses !== null && { uses: await atField('uses', () => parseFeatureUses(uses, context)) }),
          proficiencies: await atField('proficiencies', () => parseProficiencyGrants(proficiencies, systemId, position)),
          featGrants: await atField('featGrants', () => parseFeatGrants(featGrants, systemId, position)),
          powerGrants: await atField('powerGrants', () => parsePowerGrants(powerGrants, { ...context, label: position })),
          choices: parsedChoices
        };
      })
    );
  }

  const ids = links.map((link) => link.trait);
  const inSystem = await Trait.countDocuments({ _id: { $in: ids }, system: systemId });
  if (new Set(ids).size !== ids.length || inSystem !== ids.length) {
    throw new AppError('Traits must be distinct traits from this system', 400);
  }

  return links;
};

// Notes on a race's senses and defenses are short plain text
const NOTE_MAX_LENGTH = 200;

/**
 * An optional note, trimmed (undefined when empty); a 400 unless it's short text.
 */
const parseNote = (note: unknown, position: string): string | undefined => {
  if (note !== undefined && note !== null && typeof note !== 'string') {
    throw new AppError(`${position}: note must be text`, 400);
  }
  const trimmed = (note as string | null | undefined)?.trim();
  if (trimmed && trimmed.length > NOTE_MAX_LENGTH) {
    throw new AppError(`${position}: note must have ${NOTE_MAX_LENGTH} characters or fewer`, 400);
  }
  return trimmed || undefined;
};

/**
 * Validates RaceSenseInput entries and returns them ready to store: each sense
 * is a distinct item of the system's sense-types list, with a range of at least
 * 1 foot and an optional short note.
 */
const parseRaceSenses = async (
  raw: unknown,
  systemId: Types.ObjectId
): Promise<Array<RaceSenseLink & { sense: string }>> => {
  if (!Array.isArray(raw)) throw new AppError('senses must be a list', 400);

  const senses = raw.map((entry: unknown, index: number) => {
    const { sense, range, note } = (entry ?? {}) as Partial<RaceSenseInput>;
    const position = `Sense ${index + 1}`;

    if (!Number.isInteger(range) || (range as number) < 1) {
      throw new AppError(`${position}: range must be a whole number of feet, at least 1`, 400);
    }
    const trimmedNote = parseNote(note, position);

    return {
      sense: sense as string,
      range: range as number,
      ...(trimmedNote && { note: trimmedNote })
    };
  });

  await assertSystemListItems(systemId, 'sense-types', senses.map((entry) => entry.sense), 'Senses');
  return senses;
};

/**
 * Validates lore sections (RaceLoreSectionInput) and returns them sorted by
 * order and renumbered from 0. Each needs a text title and a numeric order;
 * an id, when sent, keeps the existing section's id. Title length and the
 * section limit are checked by the schema.
 */
const parseRaceLore = (raw: unknown): RaceLoreSectionInput[] => {
  if (!Array.isArray(raw)) throw new AppError('lore must be a list of sections', 400);

  // Every section's problems, each at its path ("2.title")
  const problems: FieldError[] = [];
  const sections = raw.map((entry: unknown, index: number) => {
    const { id, title, body, order } = (entry ?? {}) as Partial<RaceLoreSectionInput>;
    const position = `Lore section ${index + 1}`;
    if (typeof title !== 'string' || !title.trim()) problems.push({ field: `${index}.title`, message: `${position} needs a title` });
    if (typeof order !== 'number' || !Number.isFinite(order)) {
      problems.push({ field: `${index}.order`, message: `${position} needs a numeric order` });
    }
    // Rich text; null or an empty editor means no body
    let cleanBody: string | undefined;
    try {
      cleanBody = body === null ? undefined : parseRichText(body, `${position} body`);
    } catch (error) {
      problems.push({ field: `${index}.body`, message: (error as Error).message });
    }
    if (id !== undefined && (typeof id !== 'string' || !isHexId(id))) {
      problems.push({ field: `${index}.id`, message: `${position} has an invalid id` });
    }
    return { id, title: title as string, body: cleanBody ?? '', order: order as number };
  });
  if (problems.length === 1) throw new AppError(problems[0].message, 400, problems[0].field);
  if (problems.length) throw AppError.fromFieldErrors(problems);

  return sections
    .sort((a, b) => a.order - b.order)
    .map(({ id, ...section }, order) => ({ ...section, order, ...(id && { _id: id }) }));
};

/**
 * Validates movement entries (RaceMovementInput) and returns them sorted by
 * order and renumbered from 0. Types come from the system's movement-types
 * list; each entry has a whole speed of 0 or more, or is equal to another
 * entry's speed (see findMovementProblem).
 */
const parseRaceMovement = async (raw: unknown, systemId: Types.ObjectId) => {
  if (!Array.isArray(raw)) throw new AppError('movement must be a list', 400);

  const entries = raw.map((entry: unknown, index: number) => {
    const { id, movementType, speed, equalTo, note, order } = (entry ?? {}) as Record<string, unknown>;
    const position = `Movement ${index + 1}`;
    if (typeof movementType !== 'string' || !isHexId(movementType)) {
      throw new AppError(`${position} needs a movement type`, 400);
    }
    if (speed != null && (!Number.isInteger(speed) || (speed as number) < 0)) {
      throw new AppError(`${position}: speed must be a whole number of feet, 0 or more`, 400);
    }
    const target = equalTo == null || equalTo === '' ? undefined : equalTo;
    if (target !== undefined && (typeof target !== 'string' || !isHexId(target))) {
      throw new AppError(`${position}: "equal to" must be another movement type`, 400);
    }
    if (typeof order !== 'number' || !Number.isFinite(order)) {
      throw new AppError(`${position} needs a numeric order`, 400);
    }
    const trimmedNote = parseNote(note, position);
    return {
      ...keepId(id, position),
      movementType,
      ...(speed != null && { speed: speed as number }),
      ...(target && { equalTo: target as string }),
      ...(trimmedNote && { note: trimmedNote }),
      order
    };
  });

  const typeIds = entries.map((entry) => entry.movementType);
  await assertSystemListItems(systemId, 'movement-types', typeIds, 'Movement types');

  // Names for messages, including types only named by equalTo
  const referencedIds = [...typeIds, ...entries.map((entry) => entry.equalTo).filter(Boolean)];
  const names = await SystemListItem.find({ _id: { $in: referencedIds }, system: systemId }, 'name');
  const nameOf = (id: string) =>
    names.find((item: { _id: Types.ObjectId; name: string }) => item._id.equals(id))?.name ?? 'A movement';
  const problem = findMovementProblem(entries, nameOf);
  if (problem) throw new AppError(problem, 400);

  return entries.sort((a, b) => a.order - b.order).map((entry, order) => ({ ...entry, order }));
};

interface StoredRace {
  _id: Types.ObjectId;
  name: string;
  creatureType: Types.ObjectId;
  parentRace: Types.ObjectId | null;
  hiddenParentTraits: Types.ObjectId[];
  traits: Array<{ trait: Types.ObjectId }>;
}

const toIds = (values: Array<Types.ObjectId | string>) => values.map((value) => value.toString());

type DefenseField =
  | 'resistances'
  | 'immunities'
  | 'vulnerabilities'
  | 'conditionAdvantages'
  | 'conditionImmunities';
type DefenseRefKey = 'damageType' | 'condition';

/**
 * Defense lists by group. Each group's lists pick from one system list, and an
 * item can be in only one list of its group (a race can't both resist and be
 * vulnerable to Fire).
 */
const DEFENSE_GROUPS: Array<{
  kind: SystemListKind;
  refKey: DefenseRefKey;
  lists: Array<{ field: DefenseField; label: string; entryLabel: string }>;
}> = [
  {
    kind: 'damage-types',
    refKey: 'damageType',
    lists: [
      { field: 'resistances', label: 'Resistances', entryLabel: 'Resistance' },
      { field: 'immunities', label: 'Immunities', entryLabel: 'Immunity' },
      { field: 'vulnerabilities', label: 'Vulnerabilities', entryLabel: 'Vulnerability' }
    ]
  },
  {
    kind: 'conditions',
    refKey: 'condition',
    lists: [
      { field: 'conditionAdvantages', label: 'Condition advantages', entryLabel: 'Condition advantage' },
      { field: 'conditionImmunities', label: 'Condition immunities', entryLabel: 'Condition immunity' }
    ]
  }
];

export const DEFENSE_FIELDS = DEFENSE_GROUPS.flatMap(({ lists }) => lists.map(({ field }) => field));

// A stored race with its defense lists, for updates
export type StoredRaceWithDefenses = StoredRace &
  Record<DefenseField, Array<Partial<Record<DefenseRefKey, Types.ObjectId>>>>;

/**
 * Validates the defense lists in a create (current = null) or update request
 * and normalises them in body: entries are items of the group's system list
 * with an optional short note. Lists the request leaves out keep their stored
 * entries, and count when checking each item is in only one list of its group.
 */
const applyRaceDefenses = async (
  body: Record<string, unknown>,
  systemId: Types.ObjectId,
  current: StoredRaceWithDefenses | null
): Promise<void> => {
  for (const { kind, refKey, lists } of DEFENSE_GROUPS) {
    if (lists.every(({ field }) => body[field] === undefined)) continue;

    const groupIds: Array<{ label: string; ids: string[] }> = [];
    for (const { field, label, entryLabel } of lists) {
      const raw = body[field];
      if (raw === undefined) {
        const stored = current?.[field] ?? [];
        groupIds.push({ label, ids: toIds(stored.map((entry) => entry[refKey] as Types.ObjectId)) });
        continue;
      }
      if (!Array.isArray(raw)) throw new AppError(`${label} must be a list`, 400);

      const entries = raw.map((entry: unknown, index: number) => {
        const { [refKey]: item, note } = (entry ?? {}) as Record<string, unknown>;
        return { item, note: parseNote(note, `${entryLabel} ${index + 1}`) };
      });
      const ids = entries.map(({ item }) => item as string);
      await assertSystemListItems(systemId, kind, ids, label);

      body[field] = entries.map(({ item, note }) => ({ [refKey]: item, ...(note && { note }) }));
      groupIds.push({ label, ids });
    }

    // Each item in at most one list of the group
    const inLists = new Map<string, string[]>();
    for (const { label, ids } of groupIds) {
      for (const id of ids) inLists.set(id, [...(inLists.get(id) ?? []), label]);
    }
    const conflicts = [...inLists].filter(([, labels]) => labels.length > 1);
    if (conflicts.length) {
      const names = await SystemListItem.find({ _id: { $in: conflicts.map(([id]) => id) } }, 'name');
      const nameOf = (id: string) =>
        names.find((item: { _id: Types.ObjectId; name: string }) => item._id.equals(id))?.name ?? id;
      throw new AppError(
        conflicts
          .map(([id, labels]) => `"${nameOf(id)}" can only be in one of ${labels.join(' and ')}`)
          .join('; '),
        400
      );
    }
  }
};

const traitNames = async (ids: string[]) =>
  (await Trait.find({ _id: { $in: ids } }, 'name')).map((trait: { name: string }) => trait.name).join(', ');

/**
 * Applies the subrace rules to a create (current = null) or update request and
 * normalises req.body.parentRace / hiddenParentTraits:
 * - the parent is a race in the same system, not the race itself, and not a
 *   subrace; a race that has subraces can't become one (one level deep)
 * - hiddenParentTraits are distinct traits of the parent (none without a parent;
 *   cleared when the parent changes and the request doesn't send new ones)
 * - the race's own traits don't repeat a trait the parent still shows
 * - when a parent race's traits change, its subraces' own traits don't repeat
 *   one of the new parent traits they show
 * Returns the parent race, if any.
 */
const applyRaceHierarchy = async (
  body: Record<string, unknown>,
  systemId: Types.ObjectId,
  current: StoredRace | null
): Promise<StoredRace | null> => {
  if (body.parentRace === '') body.parentRace = null;
  const parentChanged = body.parentRace !== undefined;
  const parentId = parentChanged
    ? (body.parentRace as string | null)
    : current?.parentRace?.toString() ?? null;

  const ownTraitIds = body.traits !== undefined
    ? (body.traits as Array<{ trait: string }>).map((link) => link.trait)
    : toIds(current?.traits.map((link) => link.trait) ?? []);

  // A parent race whose traits change must stay consistent with its subraces
  if (current && body.traits !== undefined) {
    const subraces: StoredRace[] = await Race.find(
      { parentRace: current._id },
      'name traits hiddenParentTraits',
      { skipPopulation: true }
    );
    for (const subrace of subraces) {
      const hidden = new Set(toIds(subrace.hiddenParentTraits));
      const shown = ownTraitIds.filter((id) => !hidden.has(id));
      const subraceOwn = new Set(toIds(subrace.traits.map((link) => link.trait)));
      const clashes = shown.filter((id) => subraceOwn.has(id));
      if (clashes.length) {
        throw new AppError(
          `Subrace "${subrace.name}" already has ${await traitNames(clashes)}. Remove it from the subrace (or hide the parent's) first.`,
          400
        );
      }
    }
  }

  if (!parentId) {
    const hidden = body.hiddenParentTraits;
    if (Array.isArray(hidden) && hidden.length) {
      throw new AppError('Only subraces can hide parent traits', 400);
    }
    if (parentChanged || hidden !== undefined) body.hiddenParentTraits = [];
    return null;
  }

  if (!isHexId(parentId)) {
    throw new AppError('Parent race must be a race in this system', 400);
  }
  if (current && current._id.equals(parentId)) {
    throw new AppError("A race can't be its own parent", 400);
  }
  const parent: StoredRace | null = await Race.findOne(
    { _id: parentId, system: systemId },
    'name creatureType parentRace traits',
    { skipPopulation: true }
  );
  if (!parent) throw new AppError('Parent race must be a race in this system', 400);
  if (parent.parentRace) {
    throw new AppError(`"${parent.name}" is a subrace, and subraces can't have subraces`, 400);
  }
  if (current && parentChanged && (await Race.exists({ parentRace: current._id }))) {
    throw new AppError(`"${current.name}" has subraces, so it can't become a subrace`, 400);
  }

  // Hidden traits: sent, kept from before, or cleared when the parent changes
  const hiddenIds: string[] =
    body.hiddenParentTraits !== undefined
      ? (body.hiddenParentTraits as string[])
      : parentChanged
        ? []
        : toIds(current?.hiddenParentTraits ?? []);
  const parentTraitIds = toIds(parent.traits.map((link) => link.trait));
  if (
    !Array.isArray(hiddenIds) ||
    new Set(hiddenIds).size !== hiddenIds.length ||
    hiddenIds.some((id) => typeof id !== 'string' || !parentTraitIds.includes(id))
  ) {
    throw new AppError("Hidden parent traits must be distinct traits of the parent race", 400);
  }
  body.hiddenParentTraits = hiddenIds;

  // Own traits can't repeat a trait the parent still shows
  const shownParentTraits = parentTraitIds.filter((id) => !hiddenIds.includes(id));
  const repeated = ownTraitIds.filter((id) => shownParentTraits.includes(id));
  if (repeated.length) {
    throw new AppError(
      `${await traitNames(repeated)} already comes from "${parent.name}". Hide the parent's to give this subrace its own version.`,
      400
    );
  }

  return parent;
};

// The RaceInput fields a request may set. Everything else (slug, system,
// _id, timestamps, ...) is ignored: the slug comes from the name, the system
// from the URL.
const RACE_FIELDS = [
  'name',
  'introduction',
  'features_description',
  'images',
  'backgroundImageId',
  'characterSheets',
  'creatureType',
  'size',
  'traits',
  'senses',
  'movement',
  ...DEFENSE_FIELDS,
  'lore',
  'lineages',
  'parentRace',
  'hiddenParentTraits'
] as const;

export type RaceField = (typeof RACE_FIELDS)[number];

/** A checked race create or update, ready to store */
export type RaceSaveData = Partial<Record<RaceField, unknown>>;

const SIZE_DESCRIPTION_MAX_LENGTH = 500;

/**
 * Validates a race create (current = null) or update body (RaceInput)
 * against its system. Only RACE_FIELDS are read; a create needs a name.
 * References must come from the system (traits, list items, media, the
 * parent race), rich text is cleaned and the subrace rules hold. Returns the
 * fields to store and the parent race, if any.
 */
export const parseRaceInput = async (
  body: unknown,
  systemId: Types.ObjectId,
  current: StoredRaceWithDefenses | null
): Promise<{ data: RaceSaveData; parent: StoredRace | null }> => {
  const input = (body ?? {}) as Record<string, unknown>;
  const data: Record<string, unknown> = Object.fromEntries(
    RACE_FIELDS.filter((field) => input[field] !== undefined).map((field) => [field, input[field]])
  );
  const has = (field: RaceField) => data[field] !== undefined;
  // Every field is checked, and their problems reported together
  const problems = new FieldErrors();
  // Parses one field in place
  const field = (name: RaceField, parse: (value: unknown) => unknown) =>
    problems.check(name, async () => {
      data[name] = await parse(data[name]);
    });

  if (has('name')) await field('name', (value) => requireText(value, 40, 'A race needs a name'));
  else if (!current) problems.add('name', 'A race needs a name');

  for (const name of ['introduction', 'features_description'] as const) {
    if (has(name)) await field(name, (value) => parseRichText(value, name) ?? '');
  }

  // Media: gallery images and character sheets sorted by position, all from the system
  if (has('images')) await field('images', parseOrderedImages);
  if (has('characterSheets')) await field('characterSheets', parseCharacterSheets);
  if (has('backgroundImageId') && data.backgroundImageId !== null && typeof data.backgroundImageId !== 'string') {
    problems.add('backgroundImageId', 'backgroundImageId must be an image id or null');
  }
  await problems.check('', () => assertMediaInSystem(systemId, data));

  // Trait links: traits from this system, levels within its max level
  if (has('traits')) await field('traits', (value) => parseRaceTraits(value, systemId));
  // Senses: distinct senses from the system's list, each with a range
  if (has('senses')) await field('senses', (value) => parseRaceSenses(value, systemId));
  // Damage and condition defenses; on update, lists left out keep their entries
  await problems.check('', () => applyRaceDefenses(data, systemId, current));
  // Lore sections, in order; sections sent with an id keep it
  if (has('lore')) await field('lore', parseRaceLore);
  // Movements, with types from the system's list; entries sent with an id keep it
  if (has('movement')) await field('movement', (value) => parseRaceMovement(value, systemId));
  // In-page lineage choices; lineages and options sent with an id keep it
  if (has('lineages')) await field('lineages', (value) => parseRaceLineages(value, systemId));
  // The rules below compare fields with each other and the parent race
  problems.throwIfAny();

  // Subrace rules (parent, hidden parent traits). An update that leaves
  // parentRace out keeps the existing parent.
  const parent = await applyRaceHierarchy(data, systemId, current);

  // Creature type from the system's list. A new subrace defaults to its
  // parent's, any other new race to the list's default item (Humanoid).
  if (!current && !data.creatureType) {
    data.creatureType = parent ? parent.creatureType : await findDefaultListItemId(systemId, 'creature-types');
    if (!data.creatureType) {
      throw new AppError(
        "A race needs a creature type (creatureType), since this system's creature types have no default",
        400,
        'creatureType'
      );
    }
  }
  if (data.creatureType) {
    await assertSystemListItem(systemId, 'creature-types', String(data.creatureType), 'Creature type');
  }

  // Size choices from the system's list, with an optional plain text note.
  // The note can stand alone ("Your size depends on your form"); null
  // clears both.
  if (has('size')) {
    if (data.size === null) {
      data.size = { options: [] };
    } else {
      if (typeof data.size !== 'object' || Array.isArray(data.size)) {
        throw new AppError('size must be { options, description } or null', 400, 'size');
      }
      const { options = [], description } = data.size as Record<string, unknown>;
      await assertSystemListItems(systemId, 'sizes', options, 'Size options');
      const note = optionalText(description, SIZE_DESCRIPTION_MAX_LENGTH, 'Size description');
      data.size = { options, ...(note && { description: note }) };
    }
  }

  return { data, parent };
};
