import { Request, Response, NextFunction } from 'express';
import path from 'path';
import fs from 'fs';
import sharp from 'sharp';

const Image = require('../models/imageModel');
const System = require('../models/systemModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');
import {
  IMAGE_MEDIA_DIR,
  IMAGE_RESIZE_CONFIG,
  imageVersionName,
  removeImageFiles,
  uploadBaseName
} from '../utils/mediaFiles';
import { findMediaUsers, IMAGE_REFERENCES } from '../utils/mediaRefs';
import { isHexId } from '../utils/objectId';
import { singleFileUpload } from '../utils/fileUpload';
import { IMAGE_FORMATS, IMAGE_MAX_BYTES, inspectImage } from '../utils/uploadChecks';
import { sendItem, sendDeleted } from '../utils/respond';
import { findList, ListOptions, parseListQuery, queryText, sendListResult } from '../utils/listQuery';

interface RequestWithFile extends Request {
  file?: Express.Multer.File;
}

/** Parses tags sent as a JSON array or comma-separated text */
const parseTags = (tags: unknown): string[] => {
  if (Array.isArray(tags)) return tags.map(String);
  if (typeof tags !== 'string' || !tags.trim()) return [];
  try {
    const parsed = JSON.parse(tags);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return tags.split(',').map((tag) => tag.trim()).filter(Boolean);
  }
};

// Uploads stay in memory until every check passes
exports.uploadImageFile = singleFileUpload('image', IMAGE_MAX_BYTES);

/**
 * Uploads an image to a system's media library. The file is checked with
 * sharp and the system must exist before anything is written; then the
 * original and its resized versions (rotated upright) are saved under the
 * detected format's extension.
 */
exports.uploadImage = catchAsync(
  async (req: RequestWithFile, res: Response, next: NextFunction) => {
    if (!req.file) {
      return next(new AppError('Please provide an image file', 400));
    }
    const { description, alt, tags, system } = req.body;
    if (!isHexId(system) || !(await System.exists({ _id: system }))) {
      return next(new AppError('No System found with that ID', 404));
    }
    const { buffer, originalname } = req.file;
    const detected = await inspectImage(buffer);

    const filename = `${uploadBaseName(originalname)}.${detected.ext}`;
    const image = new Image({
      filename,
      originalName: originalname,
      description: description || '',
      alt: alt || originalname,
      fileSize: buffer.length,
      mimetype: detected.mimetype,
      dimensions: { width: detected.width, height: detected.height },
      tags: parseTags(tags),
      system,
      uploadedAt: new Date()
    });
    await image.validate();

    // The original as sent, then each resized version
    await fs.promises.mkdir(IMAGE_MEDIA_DIR, { recursive: true });
    try {
      await fs.promises.writeFile(path.join(IMAGE_MEDIA_DIR, filename), buffer);
      for (const config of Object.values(IMAGE_RESIZE_CONFIG)) {
        await sharp(buffer)
          .autoOrient()
          .resize(config.width, config.height, { fit: 'cover', position: 'center' })
          .toFile(path.join(IMAGE_MEDIA_DIR, imageVersionName(filename, config.suffix)));
      }
      await image.save();
    } catch (error) {
      await removeImageFiles(filename);
      throw error;
    }

    sendItem(res, image, 201);
  }
);

const IMAGE_LIST: ListOptions = {
  sortFields: { uploadedAt: 'uploadedAt', originalName: 'originalName' },
  defaultSort: { uploadedAt: -1 },
  // An image has no name: its file names, alt text and description
  searchFields: ['originalName', 'filename', 'alt', 'description']
};

// ?name= as a whole number, or undefined
const pixels = (query: Record<string, unknown>, name: string): number | undefined => {
  const value = queryText(query, name);
  if (value === undefined) return undefined;
  if (!/^\d+$/.test(value)) throw new AppError(`${name} must be a whole number of pixels`, 400);
  return Number(value);
};

/**
 * GET /images: the media library, newest first. Filters: ?systemId=,
 * ?tags= (comma-separated, any of them), ?mimetype=, ?minWidth=,
 * ?maxWidth=, ?minHeight= and ?maxHeight=, beside ?search= (file names, alt
 * text and description), ?sort=, ?limit= and ?page=.
 */
exports.getAllImages = catchAsync(async (req: Request, res: Response) => {
  const query = req.query as Record<string, unknown>;
  const list = parseListQuery(query, IMAGE_LIST);
  const filter: Record<string, unknown> = {};

  const systemId = queryText(query, 'systemId');
  if (systemId !== undefined) {
    if (!isHexId(systemId)) throw new AppError('systemId must be a system id', 400);
    filter.system = systemId;
  }
  const tags = queryText(query, 'tags');
  if (tags !== undefined) filter.tags = { $in: tags.split(',').map((tag) => tag.trim()).filter(Boolean) };
  const mimetype = queryText(query, 'mimetype');
  if (mimetype !== undefined) {
    const mimetypes = Object.values(IMAGE_FORMATS).map((format) => format.mimetype);
    if (!mimetypes.includes(mimetype)) throw new AppError(`mimetype must be one of ${mimetypes.join(', ')}`, 400);
    filter.mimetype = mimetype;
  }
  for (const side of ['width', 'height'] as const) {
    const label = side.charAt(0).toUpperCase() + side.slice(1);
    const min = pixels(query, `min${label}`);
    const max = pixels(query, `max${label}`);
    if (min !== undefined || max !== undefined) {
      filter[`dimensions.${side}`] = { ...(min !== undefined && { $gte: min }), ...(max !== undefined && { $lte: max }) };
    }
  }

  const result = await findList(Image, filter, list, (where) => Image.find(where));

  sendListResult(res, result);
});

// Get single image
exports.getImage = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const image = await Image.findById(req.params.id);

    if (!image) {
      return next(new AppError('No image found with that ID', 404));
    }

    sendItem(res, image);
  }
);

// Update image metadata (description, alt, tags)
exports.updateImage = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    // Only allow updating certain fields
    const allowedFields = ['description', 'alt', 'tags'];
    const updateData: any = {};

    allowedFields.forEach(field => {
      if (req.body[field] !== undefined) {
        updateData[field] = req.body[field];
      }
    });

    // Parse tags if provided as string
    if (updateData.tags && typeof updateData.tags === 'string') {
      try {
        updateData.tags = JSON.parse(updateData.tags);
      } catch (e) {
        updateData.tags = updateData.tags
          .split(',')
          .map((tag: string) => tag.trim());
      }
    }

    const image = await Image.findByIdAndUpdate(req.params.id, updateData, {
      returnDocument: 'after',
      runValidators: true
    });

    if (!image) {
      return next(new AppError('No image found with that ID', 404));
    }

    sendItem(res, image);
  }
);

// Delete image (removes both DB record and all file versions)
exports.deleteImage = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const image = await Image.findById(req.params.id);

    if (!image) {
      return next(new AppError('No image found with that ID', 404));
    }

    // Refused while anything still shows it
    const users = await findMediaUsers(IMAGE_REFERENCES, image.id);
    if (users.length) {
      return next(new AppError(`"${image.originalName}" can't be deleted: it is used by ${users.join('; ')}`, 400));
    }

    // The record first: if that fails, the files it points at are still there
    await Image.findByIdAndDelete(req.params.id);
    // Then the original and all resized versions
    await removeImageFiles(image.filename);

    sendDeleted(res);
  }
);
