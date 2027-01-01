import { DownloadableFileType } from '@mod20/types';

const AppError = require('./appError');

export const MAX_GALLERY_IMAGES = 9;

export interface OrderedImage {
  imageId: string;
  orderby: number;
}

/**
 * Validates an entity's gallery: at most MAX_GALLERY_IMAGES media library
 * ids, each with a position. Returns them sorted by position, without any
 * other keys.
 */
export const parseOrderedImages = (raw: unknown): OrderedImage[] => {
  const images = Array.isArray(raw) ? raw : null;
  const valid = images?.every(
    (image) => image && typeof image.imageId === 'string' && typeof image.orderby === 'number'
  );
  if (!images || !valid) {
    throw new AppError('Invalid images structure. Expected array of {imageId: string, orderby: number}', 400);
  }
  if (images.length > MAX_GALLERY_IMAGES) {
    throw new AppError(`Cannot have more than ${MAX_GALLERY_IMAGES} images`, 400);
  }

  return images
    .map(({ imageId, orderby }) => ({ imageId, orderby }))
    .sort((a, b) => a.orderby - b.orderby);
};

/**
 * Validates an entity's downloadable character sheets: each has a name, a
 * position and one PDF, either a media library PDF (mediaId) or an old PDF
 * library file (fileId, its file name). Returns them sorted by position,
 * without any other keys.
 */
export const parseCharacterSheets = (raw: unknown): DownloadableFileType[] => {
  const sheets = Array.isArray(raw) ? raw : null;
  const valid = sheets?.every(
    (sheet) =>
      sheet &&
      typeof sheet.name === 'string' &&
      typeof sheet.orderby === 'number' &&
      // Exactly one of the two
      (typeof sheet.fileId === 'string') !== (typeof sheet.mediaId === 'string')
  );
  if (!sheets || !valid) {
    throw new AppError(
      'Invalid character sheets structure. Expected array of {name: string, mediaId or fileId: string, orderby: number}',
      400
    );
  }

  return sheets
    .map(({ name, fileId, mediaId, orderby }) => ({
      name,
      ...(typeof mediaId === 'string' ? { mediaId } : { fileId }),
      orderby
    }))
    .sort((a, b) => a.orderby - b.orderby);
};
