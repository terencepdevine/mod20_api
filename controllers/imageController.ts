import { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import sharp from 'sharp';

const Image = require('../models/imageModel');
const System = require('../models/systemModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');
const APIFeatures = require('../utils/apiFeatures');
import {
  IMAGE_MEDIA_DIR,
  IMAGE_RESIZE_CONFIG,
  imageVersionName,
  removeImageFiles,
  uploadBaseName
} from '../utils/mediaFiles';
import { findMediaUsers, IMAGE_REFERENCES } from '../utils/mediaRefs';
import { isHexId } from '../utils/objectId';
import { sendItem, sendList, sendDeleted } from '../utils/respond';

interface RequestWithFile extends Request {
  file?: Express.Multer.File;
}

// The formats accepted, by what sharp detects: the file's extension and
// mimetype come from here, never from the name or type the browser sent.
// SVG is refused: it can carry scripts.
const IMAGE_FORMATS: Record<string, { ext: string; mimetype: string }> = {
  jpeg: { ext: 'jpg', mimetype: 'image/jpeg' },
  png: { ext: 'png', mimetype: 'image/png' },
  webp: { ext: 'webp', mimetype: 'image/webp' },
  gif: { ext: 'gif', mimetype: 'image/gif' },
  avif: { ext: 'avif', mimetype: 'image/avif' }
};

const NOT_AN_IMAGE = 'Not an accepted image: upload a JPEG, PNG, WebP, GIF or AVIF file';

/**
 * Reads an upload with sharp: its format (refusing anything not in
 * IMAGE_FORMATS, or that sharp can't read) and its size as displayed, after
 * EXIF rotation
 */
const inspectImage = async (buffer: Buffer) => {
  let metadata: sharp.Metadata;
  try {
    metadata = await sharp(buffer).metadata();
  } catch {
    throw new AppError(NOT_AN_IMAGE, 400);
  }
  // sharp reports AVIF as HEIF with AV1 compression; other HEIF (HEIC) isn't accepted
  const format = metadata.format === 'heif' && metadata.compression === 'av1' ? 'avif' : metadata.format;
  const accepted = IMAGE_FORMATS[format];
  const { width, height } = metadata.autoOrient ?? {};
  if (!accepted || !width || !height) throw new AppError(NOT_AN_IMAGE, 400);
  return { ...accepted, width, height };
};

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
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024 // 10MB limit
  }
});

exports.uploadImageFile = upload.single('image');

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

// Get all images for media library (with pagination, search, filtering)
exports.getAllImages = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const { systemId, ...otherQuery } = req.query;

    // Build base query - filter by system if provided
    let baseQuery = systemId ? Image.find({ system: systemId }) : Image.find();

    // Build query with features (excluding systemId from query params to avoid conflicts)
    const features = new APIFeatures(baseQuery, otherQuery)
      .filter()
      .sort()
      .limitFields()
      .paginate();

    const images = await features.query;

    sendList(res, images);
  }
);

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
      new: true,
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

    // Remove the original and all resized versions from the filesystem
    await removeImageFiles(image.filename);

    // Remove from database
    await Image.findByIdAndDelete(req.params.id);

    sendDeleted(res);
  }
);

// Search images (additional endpoint for advanced search)
exports.searchImages = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const {
      q,
      tags,
      mimetype,
      minWidth,
      maxWidth,
      minHeight,
      maxHeight,
      systemId
    } = req.query;

    const searchQuery: any = {};

    // Filter by system if provided
    if (systemId) {
      searchQuery.system = systemId;
    }

    // Text search across filename, originalName, description, alt
    if (q) {
      searchQuery.$or = [
        { filename: { $regex: q, $options: 'i' } },
        { originalName: { $regex: q, $options: 'i' } },
        { description: { $regex: q, $options: 'i' } },
        { alt: { $regex: q, $options: 'i' } }
      ];
    }

    // Tag search
    if (tags) {
      const tagArray = typeof tags === 'string' ? tags.split(',') : tags;
      searchQuery.tags = { $in: tagArray };
    }

    // Mimetype filter
    if (mimetype) {
      searchQuery.mimetype = { $regex: mimetype, $options: 'i' };
    }

    // Dimension filters
    if (minWidth || maxWidth) {
      searchQuery['dimensions.width'] = {};
      if (minWidth)
        searchQuery['dimensions.width'].$gte = parseInt(minWidth as string);
      if (maxWidth)
        searchQuery['dimensions.width'].$lte = parseInt(maxWidth as string);
    }

    if (minHeight || maxHeight) {
      searchQuery['dimensions.height'] = {};
      if (minHeight)
        searchQuery['dimensions.height'].$gte = parseInt(minHeight as string);
      if (maxHeight)
        searchQuery['dimensions.height'].$lte = parseInt(maxHeight as string);
    }

    const images = await Image.find(searchQuery)
      .sort({ uploadedAt: -1 })
      .limit(50);

    sendList(res, images);
  }
);
