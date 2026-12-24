import { Types } from 'mongoose';
import { DownloadableFileType, PowerCastingInput, ProficiencyGrantInput } from '@mod20/types';
import { parseProficiencyGrants } from './proficiencyGrants';
import { OrderedImage, parseCharacterSheets, parseOrderedImages } from './mediaInput';
import { assertMediaInSystem } from './mediaRefs';
import { parseRichText } from './richText';
import { parseCasting } from './castingInput';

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
  casting?: PowerCastingInput[];
}

export interface ParseSubroleOptions {
  // An update: every field is optional. A create needs a name.
  partial: boolean;
  // The parent role: its columns are what column amounts count, and
  // casting starts no earlier than its subroleLevel
  role: { columns: Array<{ _id: Types.ObjectId }>; subroleLevel: number };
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
  const data: SubroleSaveData = {};

  if (has('name')) {
    if (typeof input.name !== 'string') throw new AppError('name must be text', 400);
    data.name = input.name;
  } else if (!partial) {
    throw new AppError('A subrole must have a name', 400);
  }

  if (has('introduction')) data.introduction = parseRichText(input.introduction, 'introduction') ?? '';

  // Skills, weapons, armor and tools, from the system's skills and lists
  if (has('proficiencies')) {
    data.proficiencies = await parseProficiencyGrants(input.proficiencies, systemId, 'Subrole');
  }

  if (has('images')) data.images = parseOrderedImages(input.images);

  if (has('backgroundImageId')) {
    const id = input.backgroundImageId;
    if (id !== null && typeof id !== 'string') {
      throw new AppError('backgroundImageId must be an image id or null', 400);
    }
    data.backgroundImageId = id || null;
  }

  if (has('characterSheets')) data.characterSheets = parseCharacterSheets(input.characterSheets);
  await assertMediaInSystem(systemId, data);

  // Power systems the subrole adds; the controller checks the role doesn't
  // already use them
  if (has('casting')) {
    data.casting = await parseCasting(input.casting, {
      systemId,
      columnIds: role.columns.map((column) => column._id.toString()),
      label: 'Subrole',
      maxLevel,
      minLevel: role.subroleLevel
    });
  }

  return data;
};
