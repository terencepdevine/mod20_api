import { Types } from 'mongoose';
import {
  AbilityScoreIncreaseInput,
  FeatPrerequisites,
  PrimaryAbilityMode,
  ProficiencyGrantInput,
  SystemListKind
} from '@mod20/types';
import { parseAbilityScoreIncrease } from './abilityScoreIncrease';
import { parseProficiencyGrants } from './proficiencyGrants';
import { assertSystemListItem } from './systemListRefs';
import { OrderedImage, parseOrderedImages } from './mediaInput';
import { assertMediaInSystem } from './mediaRefs';
import { parseRichText } from './richText';
import { isHexId } from './objectId';

import { FieldErrors } from './fieldErrors';

const AppError = require('./appError');

export const FEAT_NAME_MIN_LENGTH = 2;
export const FEAT_NAME_MAX_LENGTH = 60;
export const MAX_ABILITY_SCORE_MINIMUM = 30;
export const PREREQUISITE_FEATURE_MAX_LENGTH = 200;
export const PREREQUISITE_TEXT_MAX_LENGTH = 500;
const MAX_PREREQUISITE_FEATS = 10;
const MAX_PREREQUISITE_PROFICIENCIES = 10;
const ABILITY_MODES: PrimaryAbilityMode[] = ['all', 'any'];
// The lists a feat's proficiency prerequisites come from
const PREREQUISITE_PROFICIENCY_KINDS: SystemListKind[] = [
  'weapon-proficiencies',
  'armor-proficiencies',
  'tool-proficiencies'
];

type StoredPrerequisites = FeatPrerequisites<string, string, string>;

/**
 * What a feat create or update may save, as a Mongo update: fields left out
 * of the request are left out, so an update keeps their stored values.
 * abilityScoreIncrease: null unsets it.
 */
export interface FeatChanges {
  $set: {
    name?: string;
    category?: string;
    introduction?: string;
    repeatable?: boolean;
    abilityScoreIncrease?: AbilityScoreIncreaseInput;
    proficiencies?: ProficiencyGrantInput[];
    prerequisites?: StoredPrerequisites;
    images?: OrderedImage[];
  };
  $unset: { abilityScoreIncrease?: '' };
}

export interface FeatSystemContext {
  id: Types.ObjectId;
  maxLevel: number;
}

type Fields = Record<string, unknown>;

const isId = (value: unknown): value is string => typeof value === 'string' && isHexId(value);

const wholeNumber = (value: unknown, min: number, max: number, label: string): number => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new AppError(`${label} must be a whole number from ${min} to ${max}`, 400);
  }
  return value;
};

// Trimmed text of at most max characters; undefined when empty
const optionalText = (value: unknown, max: number, label: string): string | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new AppError(`${label} must be text`, 400);
  const text = value.trim();
  if (text.length > max) throw new AppError(`${label} must have ${max} characters or fewer`, 400);
  return text || undefined;
};

// A list of distinct ids, at most max
const idList = (value: unknown, max: number, label: string): string[] => {
  if (!Array.isArray(value) || !value.every(isId)) throw new AppError(`${label} must be a list of ids`, 400);
  if (new Set(value).size !== value.length) throw new AppError(`${label} lists something twice`, 400);
  if (value.length > max) throw new AppError(`${label} can have at most ${max} entries`, 400);
  return value;
};

/**
 * Throws a 400 when the feat's prerequisite feats would lead back to it
 * (A needs B, B needs A). Follows the stored prerequisites of the system's
 * other feats.
 */
const assertNoPrerequisiteLoop = async (systemId: Types.ObjectId, selfId: Types.ObjectId, featIds: string[]) => {
  const Feat = require('../models/featModel');
  const feats: Array<{ _id: Types.ObjectId; name: string; prerequisites?: { feats?: Types.ObjectId[] } }> =
    await Feat.find({ system: systemId }, 'name prerequisites.feats', { skipPopulation: true }).lean();
  const byId = new Map(feats.map((feat) => [feat._id.toString(), feat]));
  const self = selfId.toString();
  const name = (id: string) => byId.get(id)?.name ?? 'Unknown';

  // Depth first from each new prerequisite. path is the feats walked so far,
  // ending with id: "Grappler needs Boon needs Grappler" when id is the feat.
  const visit = (id: string, path: string[], seen: Set<string>): void => {
    if (id === self) {
      throw new AppError(`Prerequisites can't loop: ${[self, ...path].map(name).join(' needs ')}`, 400);
    }
    if (seen.has(id)) return;
    seen.add(id);
    for (const next of byId.get(id)?.prerequisites?.feats ?? []) visit(next.toString(), [...path, next.toString()], seen);
  };
  const seen = new Set<string>();
  for (const id of featIds) visit(id, [id], seen);
};

/**
 * Validates a feat's prerequisites (FeatPrerequisites). Every part is
 * optional; parts left out or empty aren't stored. Ability scores need 1 or
 * more distinct abilities of the system, a mode and a minimum from 1 to 30;
 * feats must be other feats of the system without a loop; proficiencies must
 * be weapon, armor or tool proficiency list items of the system.
 */
const parsePrerequisites = async (
  raw: unknown,
  system: FeatSystemContext,
  selfId?: Types.ObjectId
): Promise<StoredPrerequisites> => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError('prerequisites must be an object', 400);
  }
  const input = raw as Fields;
  const prerequisites: StoredPrerequisites = {};

  if (input.minLevel !== undefined && input.minLevel !== null) {
    prerequisites.minLevel = wholeNumber(input.minLevel, 1, system.maxLevel, 'prerequisites.minLevel');
  }

  if (input.abilityScores !== undefined && input.abilityScores !== null) {
    if (typeof input.abilityScores !== 'object' || Array.isArray(input.abilityScores)) {
      throw new AppError('prerequisites.abilityScores must be { abilities, mode, minimum }', 400);
    }
    const { abilities, mode, minimum } = input.abilityScores as Fields;
    const ids = idList(abilities, Number.MAX_SAFE_INTEGER, 'prerequisites.abilityScores.abilities');
    if (!ids.length) throw new AppError('prerequisites.abilityScores needs at least one ability', 400);
    const Ability = require('../models/abilityModel');
    if ((await Ability.countDocuments({ _id: { $in: ids }, system: system.id })) !== ids.length) {
      throw new AppError("prerequisites.abilityScores.abilities must be this system's abilities", 400);
    }
    if (!ABILITY_MODES.includes(mode as PrimaryAbilityMode)) {
      throw new AppError('prerequisites.abilityScores.mode must be "all" or "any"', 400);
    }
    prerequisites.abilityScores = {
      abilities: ids,
      mode: mode as PrimaryAbilityMode,
      minimum: wholeNumber(minimum, 1, MAX_ABILITY_SCORE_MINIMUM, 'prerequisites.abilityScores.minimum')
    };
  }

  if (input.feats !== undefined && input.feats !== null) {
    const ids = idList(input.feats, MAX_PREREQUISITE_FEATS, 'prerequisites.feats');
    if (ids.length) {
      if (selfId && ids.some((id) => selfId.equals(id))) {
        throw new AppError("A feat can't be its own prerequisite", 400);
      }
      const Feat = require('../models/featModel');
      if ((await Feat.countDocuments({ _id: { $in: ids }, system: system.id })) !== ids.length) {
        throw new AppError("prerequisites.feats must be this system's feats", 400);
      }
      // A new feat isn't anyone's prerequisite yet, so only an update can loop
      if (selfId) await assertNoPrerequisiteLoop(system.id, selfId, ids);
      prerequisites.feats = ids;
    }
  }

  const feature = optionalText(input.feature, PREREQUISITE_FEATURE_MAX_LENGTH, 'prerequisites.feature');
  if (feature) prerequisites.feature = feature;

  if (input.proficiencies !== undefined && input.proficiencies !== null) {
    const ids = idList(input.proficiencies, MAX_PREREQUISITE_PROFICIENCIES, 'prerequisites.proficiencies');
    if (ids.length) {
      const SystemListItem = require('../models/systemListItemModel');
      const found = await SystemListItem.countDocuments({
        _id: { $in: ids },
        system: system.id,
        kind: { $in: PREREQUISITE_PROFICIENCY_KINDS }
      });
      if (found !== ids.length) {
        throw new AppError("prerequisites.proficiencies must be this system's weapon, armor or tool proficiencies", 400);
      }
      prerequisites.proficiencies = ids;
    }
  }

  const text = optionalText(input.text, PREREQUISITE_TEXT_MAX_LENGTH, 'prerequisites.text');
  if (text) prerequisites.text = text;

  return prerequisites;
};

/**
 * Validates a feat create or update body (FeatInput) against its system.
 * Only the fields below are read; anything else (slug, system, _id,
 * timestamps, features) is ignored. A create needs a name and a category.
 * Prerequisites are replaced whole; abilityScoreIncrease: null removes it.
 * The controller checks the name is free.
 */
export const parseFeatInput = async (
  body: unknown,
  system: FeatSystemContext,
  stored?: { id: Types.ObjectId }
): Promise<FeatChanges> => {
  const input = (body ?? {}) as Fields;
  const has = (field: string) => input[field] !== undefined;
  const problems = new FieldErrors();
  const changes: FeatChanges = { $set: {}, $unset: {} };

  if (has('name')) {
    await problems.check('name', () => {
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (name.length < FEAT_NAME_MIN_LENGTH || name.length > FEAT_NAME_MAX_LENGTH) {
        throw new AppError(`A feat name must have ${FEAT_NAME_MIN_LENGTH} to ${FEAT_NAME_MAX_LENGTH} characters`, 400);
      }
      changes.$set.name = name;
    });
  } else if (!stored) {
    problems.add('name', 'A feat must have a name');
  }

  if (has('category')) {
    await problems.check('category', async () => {
      await assertSystemListItem(system.id, 'feat-categories', input.category, 'category');
      changes.$set.category = input.category as string;
    });
  } else if (!stored) {
    problems.add('category', 'A feat must have a category');
  }

  if (has('introduction')) await problems.check('introduction', () => { changes.$set.introduction = parseRichText(input.introduction, 'introduction') ?? ''; });

  if (has('repeatable')) {
    await problems.check('repeatable', () => {
      if (typeof input.repeatable !== 'boolean') throw new AppError('repeatable must be true or false', 400);
      changes.$set.repeatable = input.repeatable;
    });
  }

  if (input.abilityScoreIncrease === null) {
    changes.$unset.abilityScoreIncrease = '';
  } else if (has('abilityScoreIncrease')) {
    await problems.check('abilityScoreIncrease', async () => {
      changes.$set.abilityScoreIncrease = await parseAbilityScoreIncrease(
        input.abilityScoreIncrease,
        system.id,
        'abilityScoreIncrease'
      );
    });
  }

  if (has('proficiencies')) {
    await problems.check('proficiencies', async () => {
      changes.$set.proficiencies = await parseProficiencyGrants(input.proficiencies, system.id, 'Feat');
    });
  }

  if (has('prerequisites')) {
    await problems.check('prerequisites', async () => {
      changes.$set.prerequisites = await parsePrerequisites(input.prerequisites, system, stored?.id);
    });
  }

  if (has('images')) await problems.check('images', () => { changes.$set.images = parseOrderedImages(input.images); });
  await problems.check('', () => assertMediaInSystem(system.id, changes.$set));

  problems.throwIfAny();
  return changes;
};
