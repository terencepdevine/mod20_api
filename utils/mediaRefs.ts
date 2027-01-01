import mongoose, { Types } from 'mongoose';
import { MediaUsage, MediaUsageEntry, MediaUsageField } from '@mod20/types';
import { isHexId } from './objectId';

const AppError = require('./appError');
const Image = require('../models/imageModel');
const Pdf = require('../models/pdfModel');
const Media = require('../models/mediaModel');

/**
 * Where entries point at media: image fields hold an image id from the old
 * /images library or the media library; character sheets hold an old PDF's
 * file name (fileId) or a media library PDF's id (mediaId).
 */

/** A field that holds media ids (stored as strings) */
interface MediaReference {
  modelName: string;
  path: string;
  usedBy: string;
  entry: MediaUsageEntry;
  field: MediaUsageField;
}

// Model names: what messages call them, and the entry type usedIn gives
const MODELS: Record<string, { plural: string; entry: MediaUsageEntry }> = {
  Race: { plural: 'races', entry: 'race' },
  Role: { plural: 'roles', entry: 'role' },
  Subrole: { plural: 'subroles', entry: 'subrole' },
  Background: { plural: 'backgrounds', entry: 'background' },
  Equipment: { plural: 'equipment', entry: 'equipment' },
  Feat: { plural: 'feats', entry: 'feat' },
  Power: { plural: 'powers', entry: 'power' },
  System: { plural: 'systems', entry: 'system' }
};

const references = (modelNames: string[], path: string, what: string, field: MediaUsageField): MediaReference[] =>
  modelNames.map((modelName) => ({
    modelName,
    path,
    usedBy: `${MODELS[modelName].plural} (${what})`,
    entry: MODELS[modelName].entry,
    field
  }));

/** Everywhere a record keeps an image id */
export const IMAGE_REFERENCES: MediaReference[] = [
  ...references(['Race', 'Role', 'Subrole', 'Background', 'Equipment', 'Feat', 'Power'], 'images.imageId', 'gallery', 'gallery'),
  ...references(['Race', 'Role', 'Subrole', 'Background', 'System'], 'backgroundImageId', 'background image', 'backgroundImage'),
  ...references(['System'], 'introduction.featuredImageId', 'featured image', 'featuredImage'),
  ...references(['System'], 'introduction.thumbnailImageId', 'thumbnail image', 'thumbnailImage')
];

const SHEET_MODELS = ['Race', 'Role', 'Subrole', 'Background'];

/** Everywhere a record keeps an old library PDF, by its filename (the download link is built from it) */
export const PDF_REFERENCES: MediaReference[] = references(SHEET_MODELS, 'characterSheets.fileId', 'character sheets', 'characterSheets');

/** Everywhere a record keeps a media library PDF, by its id */
export const MEDIA_PDF_REFERENCES: MediaReference[] = references(SHEET_MODELS, 'characterSheets.mediaId', 'character sheets', 'characterSheets');

/** The media fields a record can save; any left out or empty are skipped */
export interface MediaFields {
  images?: Array<{ imageId: string }>;
  backgroundImageId?: string | null;
  featuredImageId?: string | null;
  thumbnailImageId?: string | null;
  characterSheets?: Array<{ fileId?: string; mediaId?: string }>;
}

type SystemId = Types.ObjectId | string;

// Media library records among ids, by id, with their type
const findMedia = async (ids: string[], systemId: SystemId): Promise<Map<string, string>> => {
  const found: Array<{ _id: Types.ObjectId; type: string }> = await Media.find({ _id: { $in: ids }, system: systemId }, 'type').lean();
  return new Map(found.map((doc) => [doc._id.toString(), doc.type]));
};

const assertImagesOwned = async (ids: string[], systemId: SystemId): Promise<void> => {
  const distinct = [...new Set(ids)];
  if (!distinct.length) return;
  const malformed = distinct.find((id) => !isHexId(id));
  if (malformed !== undefined) throw new AppError(`"${malformed}" is not an image id`, 400);
  const media = await findMedia(distinct, systemId);
  const pdf = distinct.find((id) => media.get(id) === 'pdf');
  if (pdf) throw new AppError(`${pdf} is a PDF: an image field needs an image`, 400);
  const old: Array<{ _id: Types.ObjectId }> = await Image.find({ _id: { $in: distinct }, system: systemId }, '_id').lean();
  const missing = distinct.filter((id) => !media.has(id) && !old.some((doc) => doc._id.equals(id)));
  if (missing.length) throw new AppError(`No image with id ${missing.join(', ')} in this system`, 400);
};

const assertPdfsOwned = async (sheets: Array<{ fileId?: string; mediaId?: string }>, systemId: SystemId): Promise<void> => {
  // Old library PDFs, by file name
  const filenames = [...new Set(sheets.map((sheet) => sheet.fileId).filter((id): id is string => !!id))];
  if (filenames.length) {
    const found: Array<{ filename: string }> = await Pdf.find({ filename: { $in: filenames }, system: systemId }, 'filename').lean();
    const missing = filenames.filter((filename) => !found.some((doc) => doc.filename === filename));
    if (missing.length) throw new AppError(`No PDF ${missing.join(', ')} in this system`, 400);
  }

  // Media library PDFs, by id
  const ids = [...new Set(sheets.map((sheet) => sheet.mediaId).filter((id): id is string => !!id))];
  if (ids.length) {
    const malformed = ids.find((id) => !isHexId(id));
    if (malformed !== undefined) throw new AppError(`"${malformed}" is not a media id`, 400);
    const media = await findMedia(ids, systemId);
    const image = ids.find((id) => media.get(id) === 'image');
    if (image) throw new AppError(`${image} is an image: character sheets need a PDF`, 400);
    const missing = ids.filter((id) => !media.has(id));
    if (missing.length) throw new AppError(`No PDF with id ${missing.join(', ')} in this system`, 400);
  }
};

/**
 * Checks that every image and PDF a record is saving exists in a media
 * library of the record's own system, and is the right kind of file. Throws
 * a 400 naming the first problem.
 */
export const assertMediaInSystem = async (systemId: SystemId, fields: MediaFields): Promise<void> => {
  const imageIds = [
    ...(fields.images ?? []).map((image) => image.imageId),
    fields.backgroundImageId,
    fields.featuredImageId,
    fields.thumbnailImageId
  ].filter((id): id is string => !!id);
  await assertImagesOwned(imageIds, systemId);
  await assertPdfsOwned(fields.characterSheets ?? [], systemId);
};

/**
 * What still points at an old library item (an image id, or a PDF's
 * filename), e.g. "races (gallery): High Elf, Drow"; empty when nothing does.
 */
export const findMediaUsers = async (references: MediaReference[], key: string): Promise<string[]> => {
  const found: string[] = [];
  for (const { modelName, path, usedBy } of references) {
    const docs = await mongoose
      .model(modelName)
      .find({ [path]: key }, 'name')
      .setOptions({ skipPopulation: true })
      .lean<Array<{ name: string }>>();
    if (docs.length) found.push(`${usedBy}: ${docs.map((doc) => doc.name).join(', ')}`);
  }
  return found;
};

/**
 * Every entry field that uses a media library record, with what the client
 * needs to link to the entry (a subrole also gives its role's slug)
 */
export const findMediaUsage = async (media: { id: string; type: string }): Promise<MediaUsage[]> => {
  const references = media.type === 'image' ? IMAGE_REFERENCES : MEDIA_PDF_REFERENCES;
  const usage: MediaUsage[] = [];
  for (const { modelName, path, entry, field } of references) {
    const docs = await mongoose
      .model(modelName)
      .find({ [path]: media.id }, 'name slug role')
      .setOptions({ skipPopulation: true })
      .lean<Array<{ _id: Types.ObjectId; name: string; slug: string; role?: Types.ObjectId }>>();
    const roleSlugs = new Map<string, string>();
    if (modelName === 'Subrole' && docs.length) {
      const roles = await mongoose
        .model('Role')
        .find({ _id: { $in: docs.map((doc) => doc.role) } }, 'slug')
        .setOptions({ skipPopulation: true })
        .lean<Array<{ _id: Types.ObjectId; slug: string }>>();
      for (const role of roles) roleSlugs.set(role._id.toString(), role.slug);
    }
    for (const doc of docs) {
      usage.push({
        type: entry,
        id: doc._id.toString(),
        name: doc.name,
        slug: doc.slug,
        field,
        ...(doc.role && { roleSlug: roleSlugs.get(doc.role.toString()) })
      });
    }
  }
  return usage;
};

// What messages call each field
const FIELD_WORDS: Record<MediaUsageField, string> = {
  gallery: 'gallery',
  backgroundImage: 'background image',
  featuredImage: 'featured image',
  thumbnailImage: 'thumbnail image',
  characterSheets: 'character sheets'
};

const ENTRY_PLURALS = Object.fromEntries(Object.values(MODELS).map(({ plural, entry }) => [entry, plural])) as Record<MediaUsageEntry, string>;

/** Usage as a message says it: "races (gallery): High Elf, Drow; systems (background image): Shadows" */
export const describeMediaUsage = (usage: MediaUsage[]): string => {
  const groups = new Map<string, string[]>();
  for (const use of usage) {
    const label = `${ENTRY_PLURALS[use.type]} (${FIELD_WORDS[use.field]})`;
    groups.set(label, [...(groups.get(label) ?? []), use.name]);
  }
  return [...groups].map(([label, names]) => `${label}: ${names.join(', ')}`).join('; ');
};
