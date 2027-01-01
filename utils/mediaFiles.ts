import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { ClientSession, Types } from 'mongoose';

const Image = require('../models/imageModel');
const Pdf = require('../models/pdfModel');
const Media = require('../models/mediaModel');

import { PUBLIC_DIR } from './publicDir';
import { removeStoredFiles, StoredFile } from './mediaStorage';

export { PUBLIC_DIR };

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
 * A system's media files: the old image and PDF libraries' by file name,
 * and the media library's by storage key
 */
export interface MediaFiles {
  images: string[];
  pdfs: string[];
  media: StoredFile[];
}

/**
 * Deletes every Image, Pdf and Media record of a system, in the session's
 * transaction, and returns their files. Remove those (removeMediaFiles) once
 * the transaction is saved: a failed one keeps the records, and so needs
 * their files.
 */
export const deleteSystemMediaRecords = async (
  systemId: Types.ObjectId | string,
  session: ClientSession
): Promise<MediaFiles> => {
  const images: Array<{ filename: string }> = await Image.find({ system: systemId }, 'filename', { session });
  const pdfs: Array<{ filename: string }> = await Pdf.find({ system: systemId }, 'filename', { session });
  const media: Array<{ storedFiles(): StoredFile[] }> = await Media.find({ system: systemId }, null, { session });
  await Image.deleteMany({ system: systemId }, { session });
  await Pdf.deleteMany({ system: systemId }, { session });
  await Media.deleteMany({ system: systemId }, { session });
  return {
    images: images.map((image) => image.filename),
    pdfs: pdfs.map((pdf) => pdf.filename),
    media: media.flatMap((record) => record.storedFiles())
  };
};

/**
 * Removes media files: each old image with its resized versions, each old
 * PDF, and the media library's files from its storage
 */
export const removeMediaFiles = async ({ images, pdfs, media }: MediaFiles): Promise<void> => {
  await Promise.all([...images.map(removeImageFiles), ...pdfs.map(removePdfFile), removeStoredFiles(media)]);
};
