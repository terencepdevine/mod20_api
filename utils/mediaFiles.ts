import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { Types } from 'mongoose';

const Image = require('../models/imageModel');
const Pdf = require('../models/pdfModel');

// The public folder: PUBLIC_DIR when set, else public/ in the working
// directory the server starts in (__dirname would point at dist/ in the
// compiled build). Resolved once: uploads are written here and app.ts serves
// it, so the two always agree.
export const PUBLIC_DIR = path.resolve(process.env.PUBLIC_DIR || 'public');

// Where media library uploads are stored
export const IMAGE_MEDIA_DIR = path.join(PUBLIC_DIR, 'img/media');
export const PDF_LIBRARY_DIR = path.join(PUBLIC_DIR, 'pdf/library');

// Resized versions generated for every uploaded image (stored next to the original)
export const IMAGE_RESIZE_CONFIG = {
  background: {
    width: 1160,
    height: 320,
    suffix: '-bg'
  },
  gallery: {
    width: 1200,
    height: 1200,
    suffix: '-gallery'
  },
  thumbnail: {
    width: 300,
    height: 300,
    suffix: '-thumb'
  }
};

/** A resized version's filename: "drow-123.png" -> "drow-123-thumb.png" */
export const imageVersionName = (filename: string, suffix: string): string => {
  const ext = path.extname(filename);
  return `${path.basename(filename, ext)}${suffix}${ext}`;
};

/**
 * A unique filename base for an upload, from its original name: letters and
 * digits only, then the time and a random part ("High Elf.png" ->
 * "high-elf-1766000000000-a1b2c3"). The caller adds the extension of the
 * detected format.
 */
export const uploadBaseName = (originalName: string): string => {
  const base =
    path
      .basename(originalName, path.extname(originalName))
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 60) || 'file';
  return `${base}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
};

// Removes a file if it exists
const removeFile = (filePath: string) => fs.promises.rm(filePath, { force: true });

/**
 * Removes an image's original file and all of its resized versions.
 */
export const removeImageFiles = async (filename: string): Promise<void> => {
  const versions = Object.values(IMAGE_RESIZE_CONFIG).map(({ suffix }) => imageVersionName(filename, suffix));

  await Promise.all(
    [filename, ...versions].map((file) => removeFile(path.join(IMAGE_MEDIA_DIR, file)))
  );
};

/**
 * Removes a PDF library file.
 */
export const removePdfFile = (filename: string): Promise<void> =>
  removeFile(path.join(PDF_LIBRARY_DIR, filename));

/**
 * Deletes a system's media library: every Image and Pdf record that belongs
 * to the system, and their files on disk.
 */
export const deleteSystemMedia = async (systemId: Types.ObjectId | string): Promise<void> => {
  const [images, pdfs]: [Array<{ filename: string }>, Array<{ filename: string }>] =
    await Promise.all([
      Image.find({ system: systemId }, 'filename'),
      Pdf.find({ system: systemId }, 'filename')
    ]);

  await Promise.all([
    ...images.map((image) => removeImageFiles(image.filename)),
    ...pdfs.map((pdf) => removePdfFile(pdf.filename))
  ]);

  await Promise.all([
    Image.deleteMany({ system: systemId }),
    Pdf.deleteMany({ system: systemId })
  ]);
};
