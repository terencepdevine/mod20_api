import mongoose, { Types } from 'mongoose';
import { isHexId } from './objectId';

const AppError = require('./appError');
const Image = require('../models/imageModel');
const Pdf = require('../models/pdfModel');

/** A field that holds media library ids (stored as strings) */
interface MediaReference {
  modelName: string;
  path: string;
  usedBy: string;
}

// Model names and how messages name them
const PLURALS: Record<string, string> = {
  Race: 'races',
  Role: 'roles',
  Subrole: 'subroles',
  Background: 'backgrounds',
  Equipment: 'equipment',
  Feat: 'feats',
  Power: 'powers',
  System: 'systems'
};

const references = (modelNames: string[], path: string, what: string): MediaReference[] =>
  modelNames.map((modelName) => ({ modelName, path, usedBy: `${PLURALS[modelName]} (${what})` }));

/** Everywhere a record keeps an image id */
export const IMAGE_REFERENCES: MediaReference[] = [
  ...references(['Race', 'Role', 'Subrole', 'Background', 'Equipment', 'Feat', 'Power'], 'images.imageId', 'gallery'),
  ...references(['Race', 'Role', 'Subrole', 'Background', 'System'], 'backgroundImageId', 'background image'),
  { modelName: 'System', path: 'introduction.featuredImageId', usedBy: 'systems (featured image)' },
  { modelName: 'System', path: 'introduction.thumbnailImageId', usedBy: 'systems (thumbnail image)' }
];

/** Everywhere a record keeps a PDF, by its filename (the download link is built from it) */
export const PDF_REFERENCES: MediaReference[] = references(
  ['Race', 'Role', 'Subrole', 'Background'],
  'characterSheets.fileId',
  'character sheets'
);

/** The media fields a record can save; any left out or empty are skipped */
export interface MediaFields {
  images?: Array<{ imageId: string }>;
  backgroundImageId?: string | null;
  featuredImageId?: string | null;
  thumbnailImageId?: string | null;
  characterSheets?: Array<{ fileId: string }>;
}

const assertImagesOwned = async (ids: string[], systemId: Types.ObjectId | string): Promise<void> => {
  const distinct = [...new Set(ids)];
  if (!distinct.length) return;
  const malformed = distinct.find((id) => !isHexId(id));
  if (malformed !== undefined) throw new AppError(`"${malformed}" is not an image id`, 400);
  const found: Array<{ _id: Types.ObjectId }> = await Image.find({ _id: { $in: distinct }, system: systemId }, '_id').lean();
  const missing = distinct.filter((id) => !found.some((doc) => doc._id.equals(id)));
  if (missing.length) throw new AppError(`No image with id ${missing.join(', ')} in this system`, 400);
};

const assertPdfsOwned = async (filenames: string[], systemId: Types.ObjectId | string): Promise<void> => {
  const distinct = [...new Set(filenames)];
  if (!distinct.length) return;
  const found: Array<{ filename: string }> = await Pdf.find({ filename: { $in: distinct }, system: systemId }, 'filename').lean();
  const missing = distinct.filter((filename) => !found.some((doc) => doc.filename === filename));
  if (missing.length) throw new AppError(`No PDF ${missing.join(', ')} in this system`, 400);
};

/**
 * Checks that every image and PDF a record is saving exists in the media
 * library and belongs to the record's system. Throws a 400 naming the
 * first problem.
 */
export const assertMediaInSystem = async (systemId: Types.ObjectId | string, fields: MediaFields): Promise<void> => {
  const imageIds = [
    ...(fields.images ?? []).map((image) => image.imageId),
    fields.backgroundImageId,
    fields.featuredImageId,
    fields.thumbnailImageId
  ].filter((id): id is string => !!id);
  await assertImagesOwned(imageIds, systemId);
  await assertPdfsOwned((fields.characterSheets ?? []).map((sheet) => sheet.fileId), systemId);
};

/**
 * What still points at a media library item (an image id, or a PDF's
 * filename), e.g. "races (gallery): High
 * Elf, Drow"; empty when nothing does.
 */
export const findMediaUsers = async (references: MediaReference[], key: string): Promise<string[]> => {
  const found: string[] = [];
  for (const { modelName, path, usedBy } of references) {
    const docs: Array<{ name: string }> = await mongoose
      .model(modelName)
      .find({ [path]: key }, 'name')
      .setOptions({ skipPopulation: true })
      .lean();
    if (docs.length) found.push(`${usedBy}: ${docs.map((doc) => doc.name).join(', ')}`);
  }
  return found;
};
