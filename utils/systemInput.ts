import { Types } from 'mongoose';
import { SystemLabels } from '@mod20/types';
import { GameplaySettings, parseGameplaySettings, StoredGameplaySettings } from './systemGameplay';
import { parseSystemLabels } from './systemLabels';
import { assertMediaInSystem } from './mediaRefs';
import { parseRichText } from './richText';
import { atField, FieldErrors } from './fieldErrors';
import { NewItem } from './proficiencyGrants';
import { assignTempKeys, resolveTempKey, TempKeys } from './tempKeys';

const AppError = require('./appError');

// The gameplay settings a request may set (SystemGameplayInput). The
// language list is read separately: it's saved in the update's transaction.
const GAMEPLAY_FIELDS = [
  'maxLevel',
  'proficiencyBonus',
  'hitPointAbility',
  'hitDice',
  'hitPoints',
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
  // New languages' keys, with the ids they get (with languages)
  languageKeys?: TempKeys;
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
  // Every part is checked, and their problems reported together
  const problems = new FieldErrors();

  if (input.name !== undefined) {
    await problems.check('name', () => {
      if (typeof input.name !== 'string') throw new AppError('name must be text', 400);
      set.name = input.name;
    });
  } else if (!stored) {
    problems.add('name', 'A system needs a name');
  }

  if (input.backgroundImageId !== undefined) {
    await problems.check('backgroundImageId', () => {
      set.backgroundImageId = imageId(input.backgroundImageId, 'backgroundImageId');
    });
  }

  // Display names replace the stored ones; none set removes them
  if (input.labels !== undefined) {
    await problems.check('labels', () => {
      const labels = parseSystemLabels(input.labels);
      if (labels) set.labels = labels;
      else unsetLabels = true;
    });
  }

  if (input.introduction !== undefined) {
    await problems.check('introduction', async () => {
      if (!isObject(input.introduction)) throw new AppError('introduction must be an object', 400);
      const { excerpt, introduction, featuredImageId, thumbnailImageId } = input.introduction;
      const section: Record<string, unknown> = { ...stored?.introduction };
      const parts = new FieldErrors();
      if (excerpt !== undefined) {
        await parts.check('excerpt', () => {
          if (typeof excerpt !== 'string') throw new AppError('introduction.excerpt must be text', 400);
          section.excerpt = excerpt.trim();
        });
      }
      if (introduction !== undefined) {
        // Rich text; null or an empty editor stores it empty
        await parts.check('introduction', () => {
          section.introduction =
            (introduction === null ? undefined : parseRichText(introduction, 'introduction.introduction')) ?? '';
        });
      }
      if (featuredImageId !== undefined) {
        await parts.check('featuredImageId', () => (section.featuredImageId = imageId(featuredImageId, 'introduction.featuredImageId')));
      }
      if (thumbnailImageId !== undefined) {
        await parts.check('thumbnailImageId', () => (section.thumbnailImageId = imageId(thumbnailImageId, 'introduction.thumbnailImageId')));
      }
      parts.throwIfAny();
      set.introduction = section;
    });
  }

  // Images it shows must be in its own media library
  await problems.check('', () =>
    assertMediaInSystem(systemId, {
      backgroundImageId: set.backgroundImageId,
      featuredImageId: set.introduction?.featuredImageId as string | null | undefined,
      thumbnailImageId: set.introduction?.thumbnailImageId as string | null | undefined
    })
  );

  if (input.gameplay !== undefined && !isObject(input.gameplay)) problems.add('gameplay', 'gameplay must be an object');
  const gameplay = isObject(input.gameplay) ? input.gameplay : {};

  // New languages may carry a key ({ key: "new-1", name }), and starting
  // languages in the same update may grant them by it: each gets its id now
  let languageKeys: TempKeys = new Map();
  const newLanguages: NewItem[] = [];
  if (stored && Array.isArray(gameplay.languages)) {
    await problems.check('gameplay.languages', () => {
      languageKeys = assignTempKeys(gameplay.languages, 'language');
      for (const entry of gameplay.languages as Array<{ key?: unknown; name?: unknown }>) {
        const id = typeof entry?.key === 'string' ? languageKeys.get(entry.key) : undefined;
        if (id) newLanguages.push({ _id: id, name: String(entry.name ?? '') });
      }
    });
  }
  const startingLanguages = await problems.check('gameplay.startingLanguages', () =>
    Array.isArray(gameplay.startingLanguages)
      ? gameplay.startingLanguages.map((grant: unknown, index: number) => {
          if (!isObject(grant) || !Array.isArray(grant.options)) return grant;
          return {
            ...grant,
            options: grant.options.map((option: unknown, optionIndex: number) =>
              atField(`${index}.options.${optionIndex}`, () => resolveTempKey(option, languageKeys, 'language'))
            )
          };
        })
      : gameplay.startingLanguages
  );

  const settings = Object.fromEntries(
    GAMEPLAY_FIELDS.filter((field) => gameplay[field] !== undefined).map((field) => [
      field,
      field === 'startingLanguages' ? startingLanguages : gameplay[field]
    ])
  );
  // The hit point ability and starting languages need the system's own
  // abilities and languages, so a new system gets them from seeding
  const settingsMerged = await problems.check('gameplay', () =>
    parseGameplaySettings(settings, stored?.gameplay ?? {}, stored ? systemId : undefined, newLanguages)
  );

  problems.throwIfAny();
  return {
    set,
    unsetLabels,
    gameplay: settingsMerged as GameplaySettings,
    ...(stored && gameplay.languages !== undefined && { languages: gameplay.languages, languageKeys })
  };
};
