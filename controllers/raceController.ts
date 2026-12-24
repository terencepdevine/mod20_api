import { Request, Response, NextFunction } from 'express';
import { Types } from 'mongoose';
import {
  RaceSenseInput,
  RaceSenseLink,
  RaceTraitInput,
  RaceLoreSectionInput,
  SystemListKind,
  TraitRecharge
} from '@mod20/types';
import { findSystemId, systemSlugFilter } from '../utils/systemScope';
import { assertSystemListItem, assertSystemListItems, findSystemListItemId } from '../utils/systemListRefs';
import { parseCharacterSheets, parseOrderedImages } from '../utils/mediaInput';
import { parseProficiencyGrants } from '../utils/proficiencyGrants';
import { parseFeatGrants } from '../utils/featGrants';
import { parsePowerGrants, StoredPowerGrant } from '../utils/powerGrants';
import { hasRichText } from '../utils/richText';
import { findMovementProblem } from '../utils/raceMovement';

// New races are Humanoid unless the request says otherwise
const DEFAULT_CREATURE_TYPE_SLUG = 'humanoid';

const Race = require('../models/raceModel');
const System = require('../models/systemModel');
const SystemCharacter = require('../models/systemCharacterModel');
const SystemListItem = require('../models/systemListItemModel');
const Trait = require('../models/traitModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');

// Race routes are nested under /api/v1/systems/:systemSlug/races

const TRAIT_RECHARGES: readonly TraitRecharge[] = ['shortRest', 'longRest'];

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
  if (typeof id !== 'string' || !Types.ObjectId.isValid(id)) throw new AppError(`${label} has an invalid id`, 400);
  return { _id: id };
};

/**
 * Validates lineage choices (RaceLineageInput) and returns them ready to store.
 * A race has at most 5 lineages with distinct names. Each lineage has 2 to 12
 * options with distinct names; each option's levels are distinct whole levels
 * from 1 to the system's max level, sorted, each with text.
 */
const parseRaceLineages = async (raw: unknown, systemId: Types.ObjectId) => {
  if (!Array.isArray(raw)) throw new AppError('lineages must be a list', 400);
  if (raw.length > MAX_LINEAGES) throw new AppError(`A race can have at most ${MAX_LINEAGES} lineages`, 400);
  const maxLevel = await findMaxLevel(systemId);

  const distinct = (names: string[], message: string) => {
    if (new Set(names.map((name) => name.toLowerCase())).size !== names.length) {
      throw new AppError(message, 400);
    }
  };

  const lineages = await Promise.all(raw.map(async (entry: unknown, lineageIndex: number) => {
    const { id, name, description, options } = (entry ?? {}) as Record<string, unknown>;
    const lineageLabel = `Lineage ${lineageIndex + 1}`;
    const lineageName = requireText(name, 80, `${lineageLabel} needs a name`);

    if (!Array.isArray(options) || options.length < 2 || options.length > MAX_LINEAGE_OPTIONS) {
      throw new AppError(`"${lineageName}" needs 2 to ${MAX_LINEAGE_OPTIONS} options to choose from`, 400);
    }
    const parsedOptions = await Promise.all(options.map(async (option: unknown, optionIndex: number) => {
      const fields = (option ?? {}) as Record<string, unknown>;
      const optionLabel = `"${lineageName}" option ${optionIndex + 1}`;
      const optionName = requireText(fields.name, 80, `${optionLabel} needs a name`);
      if (!Array.isArray(fields.levels)) throw new AppError(`${optionLabel}: levels must be a list`, 400);

      // Each level's text, and the powers it grants (no class table columns to count)
      const levels = (
        await Promise.all(
          fields.levels.map(async (entry: unknown) => {
            const { level, text, powerGrants } = (entry ?? {}) as Record<string, unknown>;
            if (!Number.isInteger(level) || (level as number) < 1 || (level as number) > maxLevel) {
              throw new AppError(`"${optionName}": each level must be a whole number from 1 to ${maxLevel}`, 400);
            }
            return {
              level: level as number,
              text: requireText(text, 1000, `"${optionName}" level ${level} needs text`),
              powerGrants: await parsePowerGrants(powerGrants, {
                systemId,
                columnIds: [],
                label: `"${optionName}" level ${level}`,
                maxLevel
              })
            };
          })
        )
      ).sort((a, b) => a.level - b.level);
      if (new Set(levels.map((entry) => entry.level)).size !== levels.length) {
        throw new AppError(`"${optionName}": each level can appear only once`, 400);
      }

      const optionDescription = optionalText(fields.description, 500, `"${optionName}" description`);
      return {
        ...keepId(fields.id, optionLabel),
        name: optionName,
        ...(optionDescription && { description: optionDescription }),
        levels
      };
    }));
    distinct(parsedOptions.map((option) => option.name), `"${lineageName}" has two options with the same name`);

    // Rich text; an empty editor means no description
    const lineageDescription = optionalText(description, 20000, `"${lineageName}" description`);
    return {
      ...keepId(id, lineageLabel),
      name: lineageName,
      ...(hasRichText(lineageDescription) && { description: lineageDescription }),
      options: parsedOptions
    };
  }));
  distinct(lineages.map((lineage) => lineage.name), 'Two lineages have the same name');

  return lineages;
};

/**
 * Validates RaceTraitInput links and returns them ready to store: each trait
 * belongs to the race's system and appears once, level is a whole number from
 * 1 to the system's max level, and uses is a valid amount and recharge.
 */
const parseRaceTraits = async (
  raw: unknown,
  systemId: Types.ObjectId
): Promise<Array<Omit<RaceTraitInput, 'powerGrants'> & { powerGrants: StoredPowerGrant[] }>> => {
  if (!Array.isArray(raw)) throw new AppError('traits must be a list', 400);

  const maxLevel = await findMaxLevel(systemId);

  const links = raw.map((link: unknown, index: number) => {
    const { trait, level, uses } = (link ?? {}) as Partial<RaceTraitInput>;
    const position = `Trait ${index + 1}`;

    if (typeof trait !== 'string' || !Types.ObjectId.isValid(trait)) {
      throw new AppError(`${position} needs a trait`, 400);
    }
    if (level !== undefined && level !== null) {
      if (!Number.isInteger(level) || level < 1 || level > maxLevel) {
        throw new AppError(`${position}: level must be a whole number from 1 to ${maxLevel}`, 400);
      }
    }
    if (uses !== undefined && uses !== null) {
      const amountValid =
        uses.amount === 'proficiencyBonus' || (Number.isInteger(uses.amount) && uses.amount >= 1);
      if (!amountValid || !TRAIT_RECHARGES.includes(uses.recharge)) {
        throw new AppError(
          `${position}: uses need an amount (a whole number of at least 1, or 'proficiencyBonus') and a recharge ('shortRest' or 'longRest')`,
          400
        );
      }
    }

    return {
      trait,
      ...(level !== undefined && level !== null && { level }),
      ...(uses && { uses: { amount: uses.amount, recharge: uses.recharge } }),
      proficiencies: (link as Partial<RaceTraitInput>)?.proficiencies,
      featGrants: (link as Partial<RaceTraitInput>)?.featGrants
    };
  });

  // Proficiency grants (options from this system, for each grant's category)
  // and feat grants (no class table columns to count)
  const parsed: Array<(typeof links)[number] & { powerGrants: StoredPowerGrant[] }> = [];
  for (const [index, link] of links.entries()) {
    link.proficiencies = await parseProficiencyGrants(link.proficiencies, systemId, `Trait ${index + 1}`);
    link.featGrants = await parseFeatGrants(link.featGrants, systemId, `Trait ${index + 1}`);
    // Powers the trait grants on this race (no class table columns to count)
    const powerGrants = await parsePowerGrants((raw[index] as Partial<RaceTraitInput> | null)?.powerGrants, {
      systemId,
      columnIds: [],
      label: `Trait ${index + 1}`,
      maxLevel
    });
    parsed.push({ ...link, powerGrants });
  }

  const ids = links.map((link) => link.trait);
  const inSystem = await Trait.countDocuments({ _id: { $in: ids }, system: systemId });
  if (new Set(ids).size !== ids.length || inSystem !== ids.length) {
    throw new AppError("Traits must be distinct traits from this system", 400);
  }

  return parsed;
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

  const sections = raw.map((entry: unknown, index: number) => {
    const { id, title, body, order } = (entry ?? {}) as Partial<RaceLoreSectionInput>;
    const position = `Lore section ${index + 1}`;
    if (typeof title !== 'string' || !title.trim()) {
      throw new AppError(`${position} needs a title`, 400);
    }
    if (typeof order !== 'number' || !Number.isFinite(order)) {
      throw new AppError(`${position} needs a numeric order`, 400);
    }
    if (body !== undefined && body !== null && typeof body !== 'string') {
      throw new AppError(`${position}: body must be text`, 400);
    }
    if (id !== undefined && (typeof id !== 'string' || !Types.ObjectId.isValid(id))) {
      throw new AppError(`${position} has an invalid id`, 400);
    }
    return { id, title, body: body ?? '', order };
  });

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
    if (typeof movementType !== 'string' || !Types.ObjectId.isValid(movementType)) {
      throw new AppError(`${position} needs a movement type`, 400);
    }
    if (speed != null && (!Number.isInteger(speed) || (speed as number) < 0)) {
      throw new AppError(`${position}: speed must be a whole number of feet, 0 or more`, 400);
    }
    const target = equalTo == null || equalTo === '' ? undefined : equalTo;
    if (target !== undefined && (typeof target !== 'string' || !Types.ObjectId.isValid(target))) {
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

const DEFENSE_FIELDS = DEFENSE_GROUPS.flatMap(({ lists }) => lists.map(({ field }) => field));

// A stored race with its defense lists, for updates
type StoredRaceWithDefenses = StoredRace &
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

  if (!Types.ObjectId.isValid(parentId)) {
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

exports.getAllRaces = catchAsync(
  async (req: Request, res: Response) => {
    const races = await Race.find({ system: await findSystemId(req) }).sort('name');

    res.status(200).json({
      status: 'success',
      results: races.length,
      data: races
    });
  }
);

exports.getRace = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const race = await Race.findOne(await systemSlugFilter(req));
    if (!race) return next(new AppError('No Race found with that Slug', 404));

    res.status(200).json({
      status: 'success',
      data: {
        breadcrumbs: {},
        race: race
      }
    });
  }
);

exports.createRace = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    // The system always comes from the URL, never the request body
    const systemId = await findSystemId(req);

    // Trait links: traits from this system, levels within its max level
    if (req.body.traits !== undefined) {
      req.body.traits = await parseRaceTraits(req.body.traits, systemId);
    }
    // Senses: distinct senses from the system's list, each with a range
    if (req.body.senses !== undefined) {
      req.body.senses = await parseRaceSenses(req.body.senses, systemId);
    }
    // Damage and condition defenses from the system's lists
    await applyRaceDefenses(req.body, systemId, null);
    // Lore sections, in order
    if (req.body.lore !== undefined) req.body.lore = parseRaceLore(req.body.lore);
    // Movements, with types from the system's list
    if (req.body.movement !== undefined) {
      req.body.movement = await parseRaceMovement(req.body.movement, systemId);
    }
    // In-page lineage choices
    if (req.body.lineages !== undefined) {
      req.body.lineages = await parseRaceLineages(req.body.lineages, systemId);
    }

    // Subrace rules (parent, hidden parent traits)
    const parent = await applyRaceHierarchy(req.body, systemId, null);

    // Creature type comes from the system's list. A subrace defaults to its
    // parent's, any other race to Humanoid.
    if (!req.body.creatureType) {
      req.body.creatureType = parent
        ? parent.creatureType
        : await findSystemListItemId(systemId, 'creature-types', DEFAULT_CREATURE_TYPE_SLUG);
    }
    if (req.body.creatureType) {
      await assertSystemListItem(systemId, 'creature-types', String(req.body.creatureType), 'Creature type');
    }
    if (req.body.size !== undefined) {
      await assertSystemListItems(systemId, 'sizes', req.body.size?.options, 'Size options');
    }

    // Gallery images and character sheets, sorted by position (as on update)
    if (req.body.images !== undefined) req.body.images = parseOrderedImages(req.body.images);
    if (req.body.characterSheets !== undefined) {
      req.body.characterSheets = parseCharacterSheets(req.body.characterSheets);
    }

    const newRace = await Race.create({ ...req.body, system: systemId });

    // Add the race to the SystemCharacter's races array
    const system = await System.findById(systemId, null, { skipPopulation: true });
    if (system && system.character) {
      await SystemCharacter.findByIdAndUpdate(
        system.character, 
        { $addToSet: { races: newRace._id } }, 
        { new: true }
      );
    }

    // Re-fetch so the response is the populated RaceType shape
    const populatedRace = await Race.findById(newRace._id);

    res.status(201).json({
      status: 'success',
      data: {
        race: populatedRace
      }
    });
  }
);

exports.updateRace = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    // Gallery images and character sheets, sorted by position
    if (req.body.images !== undefined) req.body.images = parseOrderedImages(req.body.images);
    if (req.body.characterSheets !== undefined) {
      req.body.characterSheets = parseCharacterSheets(req.body.characterSheets);
    }

    const systemId = await findSystemId(req);
    const current: StoredRaceWithDefenses | null = await Race.findOne(
      { slug: req.params.sectionSlug, system: systemId },
      ['name creatureType parentRace hiddenParentTraits traits', ...DEFENSE_FIELDS].join(' '),
      { skipPopulation: true }
    );
    if (!current) return next(new AppError('No Race found with that slug', 404));

    // Trait links: traits from this system, levels within its max level
    if (req.body.traits !== undefined) {
      req.body.traits = await parseRaceTraits(req.body.traits, systemId);
    }
    // Senses: distinct senses from the system's list, each with a range
    if (req.body.senses !== undefined) {
      req.body.senses = await parseRaceSenses(req.body.senses, systemId);
    }
    // Damage and condition defenses; lists left out keep their entries
    await applyRaceDefenses(req.body, systemId, current);
    // Lore sections, in order; sections sent with an id keep it
    if (req.body.lore !== undefined) req.body.lore = parseRaceLore(req.body.lore);
    // Movements, with types from the system's list; entries sent with an id keep it
    if (req.body.movement !== undefined) {
      req.body.movement = await parseRaceMovement(req.body.movement, systemId);
    }
    // In-page lineage choices; lineages and options sent with an id keep it
    if (req.body.lineages !== undefined) {
      req.body.lineages = await parseRaceLineages(req.body.lineages, systemId);
    }

    // Subrace rules. An update that leaves parentRace out keeps the existing parent.
    await applyRaceHierarchy(req.body, systemId, current);

    // A creature type, when changed, must come from the system's list
    if (req.body.creatureType !== undefined) {
      await assertSystemListItem(systemId, 'creature-types', req.body.creatureType, 'Creature type');
    }
    // Size choices, when changed, must come from the system's list
    if (req.body.size !== undefined) {
      await assertSystemListItems(systemId, 'sizes', req.body.size?.options, 'Size options');
    }

    // Remove system field from updates to preserve existing system association
    const updateData = { ...req.body };
    delete updateData.system;

    // Manually set updatedAt timestamp
    updateData.updatedAt = new Date();

    const race = await Race.findOneAndUpdate(
      { _id: current._id },
      updateData,
      { new: true, runValidators: true }
    );

    // Subraces can only hide traits the parent still has
    if (req.body.traits !== undefined) {
      const traitIds = (req.body.traits as Array<{ trait: string }>).map((link) => link.trait);
      await Race.updateMany(
        { parentRace: current._id },
        { $pull: { hiddenParentTraits: { $nin: traitIds } } }
      );
    }

    res.status(200).json({
      status: 'success',
      data: {
        race: race
      }
    });
  }
);

exports.deleteRace = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const filter = await systemSlugFilter(req);
    const existing = await Race.findOne(filter, 'name', { skipPopulation: true });
    if (!existing) return next(new AppError('No Race found with that slug', 404));

    // A race with subraces can't be deleted until they're deleted or moved
    const subraces = await Race.find({ parentRace: existing._id }, 'name', { skipPopulation: true });
    if (subraces.length) {
      return next(new AppError(
        `"${existing.name}" still has subraces (${subraces.map((subrace: { name: string }) => subrace.name).join(', ')}). Delete them or give them another parent first.`,
        400
      ));
    }

    const race = await Race.findOneAndDelete({ _id: existing._id });

    // Remove the race from the SystemCharacter's races array
    const system = await System.findById(race.system, null, { skipPopulation: true });
    if (system && system.character) {
      await SystemCharacter.findByIdAndUpdate(
        system.character,
        { $pull: { races: race._id } }
      );
    }

    res.status(204).json({
      status: 'success',
      data: null
    });
  }
);
