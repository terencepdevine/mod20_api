import { Types } from 'mongoose';
import { ExpertiseCategory, ProficiencyCategory, ProficiencyGrantInput, SystemListKind } from '@mod20/types';
import { isHexId } from './objectId';
import { isWhole } from './parse';

const Skill = require('../models/skillModel');
const Language = require('../models/languageModel');
const SystemListItem = require('../models/systemListItemModel');
const AppError = require('./appError');

// The system list each list category picks from
const PROFICIENCY_LIST_KINDS: Record<Exclude<ProficiencyCategory, 'skill' | 'language'>, SystemListKind> = {
  weapon: 'weapon-proficiencies',
  armor: 'armor-proficiencies',
  tool: 'tool-proficiencies'
};

// The list a choice can offer a group from instead of options: "Choose 3
// Musical Instruments", "Choose 2 Standard languages"
const GROUP_KINDS: Partial<Record<ProficiencyCategory, { kind: SystemListKind; name: string }>> = {
  tool: { kind: 'tool-groups', name: 'tool groups' },
  language: { kind: 'language-categories', name: 'language categories' }
};

const CATEGORY_NAMES: Record<ProficiencyCategory, string> = {
  skill: 'skills',
  weapon: 'weapon proficiencies',
  armor: 'armor proficiencies',
  tool: 'tool proficiencies',
  language: 'languages'
};

const EXPERTISE_CATEGORIES: readonly ExpertiseCategory[] = ['skill', 'tool'];

const isExpertiseCategory = (category: ProficiencyCategory): category is ExpertiseCategory =>
  (EXPERTISE_CATEGORIES as readonly string[]).includes(category);

const isCategory = (value: unknown): value is ProficiencyCategory =>
  typeof value === 'string' && value in CATEGORY_NAMES;

/**
 * The named options of a category in a system, among the given ids
 */
/** An item the same request creates: its new id (from its key) and name */
export interface NewItem {
  _id: Types.ObjectId;
  name: string;
}

const findOptions = (
  category: ProficiencyCategory,
  systemId: Types.ObjectId,
  ids: string[]
): Promise<Array<{ _id: Types.ObjectId; name: string }>> =>
  category === 'skill'
    ? Skill.find({ _id: { $in: ids }, system: systemId }, 'name', { skipPopulation: true })
    : category === 'language'
      ? Language.find({ _id: { $in: ids }, system: systemId }, 'name')
      : SystemListItem.find({ _id: { $in: ids }, system: systemId, kind: PROFICIENCY_LIST_KINDS[category] }, 'name');

/**
 * Validates a list of ProficiencyGrantInput and returns it ready to store.
 * Options are distinct skills or list items of the system, for the grant's
 * category. A fixed grant has at least one option. A choice has a whole count
 * of at least 1, and with options, fewer than their number (picking all of
 * them is a fixed grant). A tool choice can offer one of the system's tool
 * groups instead of options, and a language choice one of its language
 * categories. Expertise is for skill and tool grants only.
 * An item is granted outright (proficiency or expertise) by at most one
 * fixed grant. position prefixes messages, e.g. "Trait 2".
 */
export const parseProficiencyGrants = async (
  raw: unknown,
  systemId: Types.ObjectId,
  position: string,
  // Languages the same request creates (by key), valid language options too
  newLanguages: NewItem[] = []
): Promise<ProficiencyGrantInput[]> => {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new AppError(`${position}: proficiencies must be a list`, 400);

  // Items granted outright, kept apart for proficiency and expertise: a tool
  // can be granted and then given expertise
  const fixedIds = { proficiency: new Set<string>(), expertise: new Set<string>() };
  const grants: ProficiencyGrantInput[] = [];

  for (const [index, entry] of raw.entries()) {
    const { category, type, count, options, group, expertise } = (entry ?? {}) as Record<string, unknown>;
    const label = `${position}, proficiency ${index + 1}`;

    if (!isCategory(category)) {
      throw new AppError(`${label}: category must be skill, weapon, armor, tool or language`, 400);
    }
    const ids = Array.isArray(options) ? options : null;
    if (
      ids === null ||
      !ids.every((id) => typeof id === 'string' && isHexId(id)) ||
      new Set(ids).size !== ids.length
    ) {
      throw new AppError(`${label}: options must be a list of distinct ids`, 400);
    }
    const found = [
      ...(await findOptions(category, systemId, ids as string[])),
      ...(category === 'language' ? newLanguages.filter((language) => ids.includes(language._id.toString())) : [])
    ];
    if (found.length !== ids.length) {
      throw new AppError(`${label}: options must be this system's ${CATEGORY_NAMES[category]}`, 400);
    }

    if (expertise !== undefined && typeof expertise !== 'boolean') {
      throw new AppError(`${label}: expertise must be true or false`, 400);
    }
    if (expertise && !isExpertiseCategory(category)) {
      throw new AppError(`${label}: expertise is for skill and tool grants only`, 400);
    }
    // Stored only when set
    const extras = { ...(expertise && { expertise: true }) };

    if (group !== undefined && group !== null) {
      const groupKind = GROUP_KINDS[category];
      if (!groupKind || type !== 'choice') {
        throw new AppError(`${label}: only a tool or language choice can offer a group`, 400);
      }
      if (ids.length) throw new AppError(`${label}: offer either options or a group, not both`, 400);
      const isGroup =
        typeof group === 'string' &&
        isHexId(group) &&
        (await SystemListItem.exists({ _id: group, system: systemId, kind: groupKind.kind }));
      if (!isGroup) throw new AppError(`${label}: the group must be one of this system's ${groupKind.name}`, 400);
    }

    if (type === 'fixed') {
      if (!ids.length) throw new AppError(`${label}: a fixed grant needs at least one option`, 400);
      const granted = fixedIds[expertise ? 'expertise' : 'proficiency'];
      const repeated = found.filter((option) => granted.has(option._id.toString()));
      if (repeated.length) {
        const names = repeated.map((option) => `"${option.name}"`).join(', ');
        throw new AppError(`${label}: ${expertise ? 'expertise in ' : ''}${names} is already granted`, 400);
      }
      found.forEach((option) => granted.add(option._id.toString()));
      grants.push({ category, type, options: ids as string[], ...extras });
    } else if (type === 'choice') {
      if (!isWhole(count, 1)) {
        throw new AppError(`${label}: a choice needs a whole count of at least 1`, 400);
      }
      if (ids.length && (count as number) >= ids.length) {
        throw new AppError(
          `${label}: choose fewer than the ${ids.length} options (to grant them all, make it a fixed grant)`,
          400
        );
      }
      grants.push({
        category,
        type,
        count: count as number,
        options: ids as string[],
        ...(group ? { group: group as string } : {}),
        ...extras
      });
    } else {
      throw new AppError(`${label}: type must be 'fixed' or 'choice'`, 400);
    }
  }

  return grants;
};

/**
 * Validates a system's starting languages (gameplay.startingLanguages): the
 * languages every character knows, as language grants only
 */
export const parseStartingLanguages = async (
  raw: unknown,
  systemId: Types.ObjectId,
  newLanguages: NewItem[] = []
): Promise<ProficiencyGrantInput[]> => {
  const grants = await parseProficiencyGrants(raw, systemId, 'Starting languages', newLanguages);
  const other = grants.findIndex((grant) => grant.category !== 'language');
  if (other !== -1) {
    throw new AppError(`Starting languages, proficiency ${other + 1}: starting languages grant languages only`, 400);
  }
  return grants;
};
