import { Request, Response } from 'express';
import { Types } from 'mongoose';

const Media = require('../models/mediaModel');
const System = require('../models/systemModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');
import { singleFileUpload, formatBytes } from '../utils/fileUpload';
import { IMAGE_MAX_BYTES, inspectImage, looksLikePdf, PDF_MAX_BYTES } from '../utils/uploadChecks';
import { mediaStorage, removeStoredFiles, StoredFile } from '../utils/mediaStorage';
import { IMAGE_SIZES } from '../utils/mediaRules';
import {
  imageKeys,
  parseMediaChanges,
  pdfKey,
  renderImageSize,
  systemSpelling,
  systemTags,
  titleFromName
} from '../utils/mediaLibrary';
import { describeMediaUsage, findMediaUsage } from '../utils/mediaRefs';
import { isHexId } from '../utils/objectId';
import { sendDeleted, sendItem, sendList } from '../utils/respond';
import { escapeRegex, findList, ListOptions, parseListQuery, queryText, sendListResult } from '../utils/listQuery';

/**
 * A system's media library (/media, admins only): images and PDFs, their
 * files kept by utils/mediaStorage.ts. The old /images and /pdfs routes keep
 * working beside it until they're removed.
 */

interface RequestWithFile extends Request {
  file?: Express.Multer.File;
}

// One file per request, in memory until every check passes. The larger
// limit is the PDFs'; images are held to theirs once recognised.
exports.readUpload = singleFileUpload('file', PDF_MAX_BYTES);

const NOT_ACCEPTED = 'Not an accepted file: upload a JPEG, PNG, WebP, GIF or AVIF image, or a PDF';

// The system a request names, which must exist
const requireSystem = async (systemId: unknown): Promise<string> => {
  if (!isHexId(systemId) || !(await System.exists({ _id: systemId }))) throw new AppError('No System found with that ID', 404, 'system');
  return systemId;
};

// A file to write: its key, content and who may load it
interface Upload extends StoredFile {
  body: Buffer;
  contentType: string;
}

/**
 * POST /media: one file (as "file") and its system. Images are saved as
 * WebP thumbnail, large and hero sizes, with the untouched original kept
 * private; PDFs are saved as sent. Every check and image size is done
 * before anything is written, and if a write or the save fails, the files
 * already written are removed and no record is saved.
 */
exports.uploadMedia = catchAsync(async (req: RequestWithFile, res: Response) => {
  if (!req.file) throw new AppError('Upload one file, as "file"', 400, 'file');
  const systemId = await requireSystem(req.body.system);
  const { buffer, originalname } = req.file;
  const id = new Types.ObjectId();

  const base = { _id: id, system: systemId, title: titleFromName(originalname), originalName: originalname, fileSize: buffer.length, tags: [] };
  let media;
  let uploads: Upload[];
  if (looksLikePdf(buffer)) {
    const key = pdfKey(systemId, id.toString(), originalname);
    media = new Media({ ...base, type: 'pdf', mimetype: 'application/pdf', storageKeys: { file: key } });
    uploads = [{ key, visibility: 'public', body: buffer, contentType: 'application/pdf' }];
  } else {
    let image;
    try {
      image = await inspectImage(buffer);
    } catch {
      throw new AppError(NOT_ACCEPTED, 400, 'file');
    }
    if (buffer.length > IMAGE_MAX_BYTES) {
      throw new AppError(`The file is larger than the ${formatBytes(IMAGE_MAX_BYTES)} limit for images`, 413, 'file');
    }
    const keys = imageKeys(systemId, id.toString(), image.ext);
    media = new Media({
      ...base,
      type: 'image',
      mimetype: image.mimetype,
      alt: '',
      dimensions: { width: image.width, height: image.height },
      storageKeys: keys
    });
    const sizes = await Promise.all(IMAGE_SIZES.map((size) => renderImageSize(buffer, image, size)));
    uploads = [
      ...IMAGE_SIZES.map((size, index): Upload => ({ key: keys[size], visibility: 'public', body: sizes[index], contentType: 'image/webp' })),
      { key: keys.original, visibility: 'private', body: buffer, contentType: image.mimetype }
    ];
  }
  await media.validate();

  const written: StoredFile[] = [];
  try {
    for (const { key, visibility, body, contentType } of uploads) {
      await mediaStorage().put(key, body, visibility, contentType);
      written.push({ key, visibility });
    }
    await media.save();
  } catch (error) {
    // The first failure is the one reported; clean-up problems are only logged
    await removeStoredFiles(written).catch((cleanup: Error) =>
      console.error(`Couldn't remove the files of a failed upload (${written.map((file) => file.key).join(', ')}): ${cleanup.message}`)
    );
    throw error;
  }

  sendItem(res, media, 201);
});

const MEDIA_LIST: ListOptions = {
  sortFields: { uploadedAt: 'uploadedAt', title: 'title' },
  defaultSort: { uploadedAt: -1 },
  searchFields: ['title', 'originalName', 'alt', 'tags', 'credit.name']
};

// ?systemId=, which every library route needs
const querySystemId = (query: Record<string, unknown>): string => {
  const systemId = queryText(query, 'systemId');
  if (!isHexId(systemId)) throw new AppError('systemId must be a system id', 400, 'systemId');
  return systemId;
};

/**
 * GET /media?systemId=: a system's library, newest first. Filters: ?type=
 * (image or pdf) and ?tags= (comma-separated, any of them, any capitals),
 * beside ?search= (title, file name, alt text, tags, credit name), ?sort=
 * (uploadedAt, title), ?limit= and ?page=.
 */
exports.getAllMedia = catchAsync(async (req: Request, res: Response) => {
  const query = req.query as Record<string, unknown>;
  const filter: Record<string, unknown> = { system: querySystemId(query) };
  const list = parseListQuery(query, MEDIA_LIST);

  const type = queryText(query, 'type');
  if (type !== undefined) {
    if (type !== 'image' && type !== 'pdf') throw new AppError('type must be image or pdf', 400, 'type');
    filter.type = type;
  }
  const tags = queryText(query, 'tags')
    ?.split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);
  if (tags?.length) filter.tags = { $in: tags.map((tag) => new RegExp(`^${escapeRegex(tag)}$`, 'i')) };

  // Titles sort as people read them, whatever their capitals
  const result = await findList(Media, filter, list, (where) => Media.find(where).collation({ locale: 'en', strength: 2 }));
  sendListResult(res, result);
});

/** GET /media/tags?systemId=: the tags a system's library uses, alphabetically */
exports.getTags = catchAsync(async (req: Request, res: Response) => {
  sendList(res, await systemTags(querySystemId(req.query as Record<string, unknown>)));
});

const findMedia = async (id: string) => {
  const media = await Media.findById(id);
  if (!media) throw new AppError('No file found with that ID', 404);
  return media;
};

/** GET /media/:id: the file, and every entry field that uses it (usedIn) */
exports.getMedia = catchAsync(async (req: Request, res: Response) => {
  const media = await findMedia(req.params.id as string);
  const usedIn = await findMediaUsage({ id: media.id, type: media.type });
  sendItem(res, { ...media.toJSON(), usedIn });
});

/** PATCH /media/:id: title, alt (images), tags and credit (null removes it) */
exports.updateMedia = catchAsync(async (req: Request, res: Response) => {
  const media = await findMedia(req.params.id as string);
  const changes = await parseMediaChanges(req.body, media.type);
  if (changes.tags) changes.tags = await systemSpelling(media.system, changes.tags, media._id);
  const { credit, ...rest } = changes;
  media.set(rest);
  if (credit === null) media.credit = undefined;
  else if (credit) media.credit = credit;
  await media.save();
  sendItem(res, media);
});

/**
 * DELETE /media/:id: refused while any entry uses the file, naming them.
 * The record goes first, then its files: a failed delete keeps both.
 */
exports.deleteMedia = catchAsync(async (req: Request, res: Response) => {
  const media = await findMedia(req.params.id as string);
  const usedIn = await findMediaUsage({ id: media.id, type: media.type });
  if (usedIn.length) throw new AppError(`"${media.title}" can't be deleted: it is used by ${describeMediaUsage(usedIn)}`, 400);

  const files: StoredFile[] = media.storedFiles();
  await Media.deleteOne({ _id: media._id });
  // The record is gone, so the delete stands; files that couldn't be removed are only logged
  await removeStoredFiles(files).catch((error: Error) =>
    console.error(`Couldn't remove the files of a deleted file (${files.map((file) => file.key).join(', ')}): ${error.message}`)
  );
  sendDeleted(res);
});
