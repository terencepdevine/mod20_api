import { Types } from 'mongoose';
import { DownloadableFileType, ProficiencyGrantInput, RoleColumnFormat } from '@mod20/types';
import { parseProficiencyGrants } from './proficiencyGrants';
import { OrderedImage, parseCharacterSheets, parseOrderedImages } from './mediaInput';
import { assertMediaInSystem } from './mediaRefs';
import { parseRichText } from './richText';
import { parseCasting, StoredCastingEntry } from './castingInput';

import { FieldErrors } from './fieldErrors';

const AppError = require('./appError');

/**
 * What a subrole create or update may save. Fields left out of the request
 * are left out here, so an update keeps their stored values.
 */
export interface SubroleSaveData {
  name?: string;
  introduction?: string;
  proficiencies?: ProficiencyGrantInput[];
  images?: OrderedImage[];
  backgroundImageId?: string | null;
  characterSheets?: DownloadableFileType[];
  casting?: StoredCastingEntry[];
}

export interface ParseSubroleOptions {
  // An update: every field is optional. A create needs a name.
  partial: boolean;
  // The parent role: its columns are what column amounts count, and
  // casting starts no earlier than its subroleLevel
  role: { columns: Array<{ _id: Types.ObjectId; name: string; format: RoleColumnFormat }>; subroleLevel: number };
  maxLevel: number; // The system's
}

/**
 * Validates a subrole create or update body (SubroleInput) against its
 * system. Only the fields below are read; anything else in the body (slug,
 * role, system, _id, timestamps, features, ...) is ignored, so a subrole
 * can't move to another role. A create needs a name; name length is checked
 * by the model.
 */
export const parseSubroleInput = async (
  body: unknown,
  systemId: Types.ObjectId,
  { partial, role, maxLevel }: ParseSubroleOptions
): Promise<SubroleSaveData> => {
  const input = (body ?? {}) as Record<string, unknown>;
  const has = (field: string) => input[field] !== undefined;
  const problems = new FieldErrors();
  const data: SubroleSaveData = {};

  if (has('name')) {
    await problems.check('name', () => {
      if (typeof input.name !== 'string') throw new AppError('name must be text', 400);
      data.name = input.name;
    });
  } else if (!partial) {
    problems.add('name', 'A subrole must have a name');
  }

  if (has('introduction')) await problems.check('introduction', () => { data.introduction = parseRichText(input.introduction, 'introduction') ?? ''; });

  // Skills, weapons, armor and tools, from the system's skills and lists
  if (has('proficiencies')) {
    await problems.check('proficiencies', async () => {
      data.proficiencies = await parseProficiencyGrants(input.proficiencies, systemId, 'Subrole');
    });
  }

  if (has('images')) await problems.check('images', () => { data.images = parseOrderedImages(input.images); });

  if (has('backgroundImageId')) {
    await problems.check('backgroundImageId', () => {
      const id = input.backgroundImageId;
      if (id !== null && typeof id !== 'string') {
        throw new AppError('backgroundImageId must be an image id or null', 400);
      }
      data.backgroundImageId = id || null;
    });
  }

  if (has('characterSheets')) await problems.check('characterSheets', () => { data.characterSheets = parseCharacterSheets(input.characterSheets); });
  await problems.check('', () => assertMediaInSystem(systemId, data));

  // Power systems the subrole adds; the controller checks the role doesn't
  // already use them
  if (has('casting')) {
    await problems.check('casting', async () => {
      data.casting = await parseCasting(input.casting, {
        systemId,
        columns: role.columns.map((column) => ({ id: column._id.toString(), name: column.name, format: column.format })),
        label: 'Subrole',
        maxLevel,
        minLevel: role.subroleLevel
      });
    });
  }

  problems.throwIfAny();
  return data;
};
