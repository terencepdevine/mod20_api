import sharp, { type Metadata } from 'sharp';

const AppError = require('./appError');

/**
 * What an upload really is, from its content, never from the name or type
 * the browser sent. Shared by the media library and the old /images and
 * /pdfs routes.
 */

export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const PDF_MAX_BYTES = 50 * 1024 * 1024;

// The image formats accepted, by what sharp detects: the extension and
// mimetype come from here. SVG is refused: it can carry scripts.
export const IMAGE_FORMATS: Record<string, { ext: string; mimetype: string }> = {
  jpeg: { ext: 'jpg', mimetype: 'image/jpeg' },
  png: { ext: 'png', mimetype: 'image/png' },
  webp: { ext: 'webp', mimetype: 'image/webp' },
  gif: { ext: 'gif', mimetype: 'image/gif' },
  avif: { ext: 'avif', mimetype: 'image/avif' }
};

export const NOT_AN_IMAGE = 'Not an accepted image: upload a JPEG, PNG, WebP, GIF or AVIF file';

export interface DetectedImage {
  ext: string;
  mimetype: string;
  // As displayed, after EXIF rotation
  width: number;
  height: number;
  // More than one frame (an animated GIF or WebP)
  animated: boolean;
}

/**
 * Reads an upload with sharp: its format (a 400 for anything not in
 * IMAGE_FORMATS, or that sharp can't read) and its size as displayed
 */
export const inspectImage = async (buffer: Buffer): Promise<DetectedImage> => {
  let metadata: Metadata;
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
  return { ...accepted, width, height, animated: (metadata.pages ?? 1) > 1 };
};

// Every PDF starts with this
const PDF_SIGNATURE = Buffer.from('%PDF-');

/** Whether the content starts like a PDF */
export const looksLikePdf = (buffer: Buffer): boolean =>
  buffer.subarray(0, PDF_SIGNATURE.length).equals(PDF_SIGNATURE);
