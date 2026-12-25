import { Types } from 'mongoose';
import { SystemLabels } from '@mod20/types';
import { GameplaySettings, parseGameplaySettings, StoredGameplaySettings } from './systemGameplay';
import { parseSystemLabels } from './systemLabels';
import { assertMediaInSystem } from './mediaRefs';
import { parseRichText } from './richText';

const AppError = require('./appError');

// The gameplay settings a request may set (SystemGameplayInput). The
// language list is read separately: it's saved in the update's transaction.
const GAMEPLAY_FIELDS = [
  'maxLevel',
  'proficiencyBonus',
  'hitPointAbility',
  'multiclassing',
  'currencies',
  'units',
  'startingLanguages'
] as const;

/** What parseSystemInput needs of a stored system (null for a new one) */
export interface StoredSystemInput {
  introduction?: Record<string, unknown>; // As a plain object
  gameplay?: StoredGameplaySettings;
}

/** A checked system create or update */
export interface SystemChanges {
  set: {
    name?: string;
    backgroundImageId?: string | null;
    labels?: SystemLabels;
    introduction?: Record<string, unknown>; // Merged over the stored one
  };
  unsetLabels: boolean; // Labels sent with none set
  gameplay: GameplaySettings; // Merged over the stored settings
  languages?: unknown; // The whole language list when sent, for prepareLanguages
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

// An image id, or null to clear it ("" counts as null)
const imageId = (value: unknown, label: string): string | null => {
  if (value === null || value === '') return null;
  if (typeof value !== 'string') throw new AppError(`${label} must be an image id or null`, 400);
  return value;
};

/**
 * Validates a system create (stored = null) or update body (SystemInput).
 * Only name, backgroundImageId, labels, introduction (excerpt, introduction,
 * featuredImageId, thumbnailImageId) and the gameplay settings are read; the
 * character data, slug, ids and timestamps never come from a request. A
 * create needs a name. Images must be in the system's media library (a new
 * system has none). systemId is the system's id (pre-made for a new one).
 */
export const parseSystemInput = async (
  body: unknown,
  systemId: Types.ObjectId,
  stored: StoredSystemInput | null
): Promise<SystemChanges> => {
  const input = isObject(body) ? body : {};
  const set: SystemChanges['set'] = {};
  let unsetLabels = false;

  if (input.name !== undefined) {
    if (typeof input.name !== 'string') throw new AppError('name must be text', 400);
    set.name = input.name;
  } else if (!stored) {
    throw new AppError('A system needs a name', 400);
  }

  if (input.backgroundImageId !== undefined) {
    set.backgroundImageId = imageId(input.backgroundImageId, 'backgroundImageId');
  }

  // Display names replace the stored ones; none set removes them
  if (input.labels !== undefined) {
    const labels = parseSystemLabels(input.labels);
    if (labels) set.labels = labels;
    else unsetLabels = true;
  }

  if (input.introduction !== undefined) {
    if (!isObject(input.introduction)) throw new AppError('introduction must be an object', 400);
    const { excerpt, introduction, featuredImageId, thumbnailImageId } = input.introduction;
    const section: Record<string, unknown> = { ...stored?.introduction };
    if (excerpt !== undefined) {
      if (typeof excerpt !== 'string') throw new AppError('introduction.excerpt must be text', 400);
      section.excerpt = excerpt.trim();
    }
    if (introduction !== undefined) {
      // Rich text; null or an empty editor stores it empty
      section.introduction =
        (introduction === null ? undefined : parseRichText(introduction, 'introduction.introduction')) ?? '';
    }
    if (featuredImageId !== undefined) section.featuredImageId = imageId(featuredImageId, 'introduction.featuredImageId');
    if (thumbnailImageId !== undefined) section.thumbnailImageId = imageId(thumbnailImageId, 'introduction.thumbnailImageId');
    set.introduction = section;
  }

  // Images it shows must be in its own media library
  await assertMediaInSystem(systemId, {
    backgroundImageId: set.backgroundImageId,
    featuredImageId: set.introduction?.featuredImageId as string | null | undefined,
    thumbnailImageId: set.introduction?.thumbnailImageId as string | null | undefined
  });

  if (input.gameplay !== undefined && !isObject(input.gameplay)) throw new AppError('gameplay must be an object', 400);
  const gameplay = isObject(input.gameplay) ? input.gameplay : {};
  const settings = Object.fromEntries(
    GAMEPLAY_FIELDS.filter((field) => gameplay[field] !== undefined).map((field) => [field, gameplay[field]])
  );
  // The hit point ability and starting languages need the system's own
  // abilities and languages, so a new system gets them from seeding
  const settingsMerged = await parseGameplaySettings(settings, stored?.gameplay ?? {}, stored ? systemId : undefined);

  return {
    set,
    unsetLabels,
    gameplay: settingsMerged,
    ...(stored && gameplay.languages !== undefined && { languages: gameplay.languages })
  };
};
