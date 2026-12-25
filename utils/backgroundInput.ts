import { Types } from 'mongoose';
import { AbilityScoreIncreaseInput, DownloadableFileType, FeatGrantInput, ProficiencyGrantInput } from '@mod20/types';
import { parseAbilityScoreIncrease } from './abilityScoreIncrease';
import { parseFeatGrants } from './featGrants';
import { parseProficiencyGrants } from './proficiencyGrants';
import { parseStartingEquipment, StartingEquipmentSaveData } from './startingEquipment';
import { OrderedImage, parseCharacterSheets, parseOrderedImages } from './mediaInput';
import { assertMediaInSystem } from './mediaRefs';
import { parseRichText } from './richText';

import { FieldErrors } from './fieldErrors';

const AppError = require('./appError');

export const BACKGROUND_NAME_MIN_LENGTH = 2;
export const BACKGROUND_NAME_MAX_LENGTH = 60;

/**
 * What a background create or update may save, as a Mongo update: fields left
 * out of the request are left out, so an update keeps their stored values.
 * abilityScoreIncrease, startingEquipment and backgroundImageId: null unsets
 * them.
 */
export interface BackgroundChanges {
  $set: {
    name?: string;
    introduction?: string;
    abilityScoreIncrease?: AbilityScoreIncreaseInput;
    featGrants?: FeatGrantInput[];
    proficiencies?: ProficiencyGrantInput[];
    startingEquipment?: StartingEquipmentSaveData;
    images?: OrderedImage[];
    backgroundImageId?: string;
    characterSheets?: DownloadableFileType[];
  };
  $unset: { abilityScoreIncrease?: ''; startingEquipment?: ''; backgroundImageId?: '' };
}

type Fields = Record<string, unknown>;

/**
 * Validates a background create or update body (BackgroundInput) against its
 * system. Only the fields below are read; anything else (slug, system, _id,
 * timestamps, features) is ignored. A create needs a name. Feat grant counts
 * can't count class table columns (a background has none). The controller
 * checks the name is free.
 */
export const parseBackgroundInput = async (
  body: unknown,
  systemId: Types.ObjectId,
  // The stored background, for an update: its starting equipment options are
  // the ones a request can keep by id
  stored?: { startingEquipmentOptionIds: string[] }
): Promise<BackgroundChanges> => {
  const input = (body ?? {}) as Fields;
  const has = (field: string) => input[field] !== undefined;
  const problems = new FieldErrors();
  const changes: BackgroundChanges = { $set: {}, $unset: {} };

  if (has('name')) {
    await problems.check('name', () => {
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (name.length < BACKGROUND_NAME_MIN_LENGTH || name.length > BACKGROUND_NAME_MAX_LENGTH) {
        throw new AppError(
          `A background name must have ${BACKGROUND_NAME_MIN_LENGTH} to ${BACKGROUND_NAME_MAX_LENGTH} characters`,
          400
        );
      }
      changes.$set.name = name;
    });
  } else if (!stored) {
    problems.add('name', 'A background must have a name');
  }

  if (has('introduction')) await problems.check('introduction', () => { changes.$set.introduction = parseRichText(input.introduction, 'introduction') ?? ''; });

  // 2024: three listed abilities, 3 points, at most 2 per ability, up to 20
  if (input.abilityScoreIncrease === null) {
    changes.$unset.abilityScoreIncrease = '';
  } else if (has('abilityScoreIncrease')) {
    await problems.check('abilityScoreIncrease', async () => {
      changes.$set.abilityScoreIncrease = await parseAbilityScoreIncrease(
        input.abilityScoreIncrease,
        systemId,
        'abilityScoreIncrease'
      );
    });
  }

  // 2024: one fixed Origin feat
  if (has('featGrants')) {
    await problems.check('featGrants', async () => {
      changes.$set.featGrants = await parseFeatGrants(input.featGrants, systemId, 'Background');
    });
  }

  // 2024: two fixed skills and a tool (fixed, or a choice from a tool group)
  if (has('proficiencies')) {
    await problems.check('proficiencies', async () => {
      changes.$set.proficiencies = await parseProficiencyGrants(input.proficiencies, systemId, 'Background');
    });
  }

  // 2024: "(A) items and some GP; or (B) 50 GP"
  if (input.startingEquipment === null) {
    changes.$unset.startingEquipment = '';
  } else if (has('startingEquipment')) {
    await problems.check('startingEquipment', async () => {
      changes.$set.startingEquipment = await parseStartingEquipment(
        input.startingEquipment,
        systemId,
        stored?.startingEquipmentOptionIds
      );
    });
  }

  if (has('images')) await problems.check('images', () => { changes.$set.images = parseOrderedImages(input.images); });

  if (input.backgroundImageId === null || input.backgroundImageId === '') {
    changes.$unset.backgroundImageId = '';
  } else if (has('backgroundImageId')) {
    await problems.check('backgroundImageId', () => {
      if (typeof input.backgroundImageId !== 'string') {
        throw new AppError('backgroundImageId must be an image id or null', 400);
      }
      changes.$set.backgroundImageId = input.backgroundImageId;
    });
  }

  if (has('characterSheets')) await problems.check('characterSheets', () => { changes.$set.characterSheets = parseCharacterSheets(input.characterSheets); });
  await problems.check('', () => assertMediaInSystem(systemId, changes.$set));

  problems.throwIfAny();
  return changes;
};
