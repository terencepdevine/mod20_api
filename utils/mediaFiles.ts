import path from 'path';
import fs from 'fs';
import { Types } from 'mongoose';

const Image = require('../models/imageModel');
const Pdf = require('../models/pdfModel');

// Where media library uploads are stored
export const IMAGE_MEDIA_DIR = 'public/img/media';
export const PDF_LIBRARY_DIR = 'public/pdf/library';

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

// Removes a file if it exists
const removeFile = (filePath: string) => fs.promises.rm(filePath, { force: true });

/**
 * Removes an image's original file and all of its resized versions.
 */
export const removeImageFiles = async (filename: string): Promise<void> => {
  const ext = path.extname(filename);
  const baseName = path.basename(filename, ext);
  const versions = Object.values(IMAGE_RESIZE_CONFIG).map(
    ({ suffix }) => `${baseName}${suffix}${ext}`
  );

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
