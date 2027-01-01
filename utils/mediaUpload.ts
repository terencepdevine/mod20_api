import { Types } from 'mongoose';
import { formatBytes } from './fileUpload';
import { IMAGE_MAX_BYTES, inspectImage, looksLikePdf, NOT_AN_IMAGE } from './uploadChecks';
import { mediaStorage, removeStoredFiles, StoredFile } from './mediaStorage';
import { IMAGE_SIZES } from './mediaRules';
import { imageKeys, pdfKey, renderImageSize, titleFromName } from './mediaLibrary';

const AppError = require('./appError');
const Media = require('../models/mediaModel');

/**
 * Saves a file to a system's media library: POST /media, and the script that
 * moves the old libraries in (scripts/moveMediaLibrary.js). What the file is
 * comes from its content. Images are saved as WebP thumbnail, large and hero
 * sizes, with the untouched original kept private; PDFs are saved as sent.
 * Every check and image size is done before anything is written, and if a
 * write or the save fails, the files already written are removed and no
 * record is saved.
 */

export const NOT_ACCEPTED = 'Not an accepted file: upload a JPEG, PNG, WebP, GIF or AVIF image, or a PDF';

export interface MediaUpload {
  buffer: Buffer;
  originalName: string;
  systemId: string;
  // Set by the move script: the old record's id, so entries keep pointing at it
  id?: Types.ObjectId;
  // Set by the move script; a new upload starts from its file name
  title?: string;
  tags?: string[];
  alt?: string;
  uploadedAt?: Date;
}

// A file to write: its key, content and who may load it
interface Upload extends StoredFile {
  body: Buffer;
  contentType: string;
}

export const storeMediaUpload = async (upload: MediaUpload) => {
  const { buffer, originalName, systemId } = upload;
  const id = upload.id ?? new Types.ObjectId();
  const base = {
    _id: id,
    system: systemId,
    title: upload.title ?? titleFromName(originalName),
    originalName,
    fileSize: buffer.length,
    tags: upload.tags ?? [],
    ...(upload.uploadedAt && { uploadedAt: upload.uploadedAt })
  };

  let media;
  let files: Upload[];
  if (looksLikePdf(buffer)) {
    const key = pdfKey(systemId, id.toString(), originalName);
    media = new Media({ ...base, type: 'pdf', mimetype: 'application/pdf', storageKeys: { file: key } });
    files = [{ key, visibility: 'public', body: buffer, contentType: 'application/pdf' }];
  } else {
    let image;
    try {
      image = await inspectImage(buffer);
    } catch (error) {
      // Not an image (nor a PDF, checked above); other refusals, such as too many pixels, keep their message
      if ((error as Error).message === NOT_AN_IMAGE) throw new AppError(NOT_ACCEPTED, 400, 'file');
      throw error;
    }
    if (buffer.length > IMAGE_MAX_BYTES) {
      throw new AppError(`The file is larger than the ${formatBytes(IMAGE_MAX_BYTES)} limit for images`, 413, 'file');
    }
    const keys = imageKeys(systemId, id.toString(), image.ext);
    media = new Media({
      ...base,
      type: 'image',
      mimetype: image.mimetype,
      alt: upload.alt ?? '',
      dimensions: { width: image.width, height: image.height },
      storageKeys: keys
    });
    const sizes = await Promise.all(IMAGE_SIZES.map((size) => renderImageSize(buffer, image, size)));
    files = [
      ...IMAGE_SIZES.map((size, index): Upload => ({ key: keys[size], visibility: 'public', body: sizes[index], contentType: 'image/webp' })),
      { key: keys.original, visibility: 'private', body: buffer, contentType: image.mimetype }
    ];
  }
  await media.validate();

  const written: StoredFile[] = [];
  try {
    for (const { key, visibility, body, contentType } of files) {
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
  return media;
};
