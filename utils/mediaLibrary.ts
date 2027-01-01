import path from 'path';
import sharp from 'sharp';
import { Types } from 'mongoose';
import { MediaCredit } from '@mod20/types';
import { DetectedImage, IMAGE_MAX_PIXELS } from './uploadChecks';
import { asObject, isObject } from './parse';
import { FieldErrors } from './fieldErrors';
import { escapeRegex } from './listQuery';
import { ImageSize, isWebLink, MAX_MEDIA_TAGS, MEDIA_ALT_MAX, MEDIA_CREDIT_NAME_MAX, MEDIA_TAG_MAX, MEDIA_TITLE_MAX } from './mediaRules';

const AppError = require('./appError');
const Media = require('../models/mediaModel');

/**
 * The media library's rules: storage keys, image sizes, titles, tags and
 * what PATCH /media/:id may change (controllers/mediaController.ts).
 */

// --- Storage keys ----------------------------------------------------------

/** The folder of a record's files: systems/<system id>/media/<media id> */
const mediaFolder = (systemId: string, mediaId: string): string => `systems/${systemId}/media/${mediaId}`;

/** A file name anyone can read, from the uploaded name: "High Elf Sheet.pdf" -> "high-elf-sheet" */
export const readableName = (originalName: string): string =>
  path
    .basename(originalName, path.extname(originalName))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60) || 'file';

/** An image's keys: each WebP size, and the untouched original (private) */
export const imageKeys = (systemId: string, mediaId: string, originalExt: string) => {
  const folder = mediaFolder(systemId, mediaId);
  return {
    thumbnail: `${folder}/thumbnail.webp`,
    large: `${folder}/large.webp`,
    hero: `${folder}/hero.webp`,
    original: `${folder}/original.${originalExt}`
  };
};

/** A PDF's key, ending in a readable file name */
export const pdfKey = (systemId: string, mediaId: string, originalName: string): string =>
  `${mediaFolder(systemId, mediaId)}/${readableName(originalName)}.pdf`;

// --- Image sizes -----------------------------------------------------------

/**
 * Each size as WebP, turned upright and without metadata (sharp drops it
 * unless asked to keep it):
 * - thumbnail and large fit within their box, never cropped or enlarged,
 *   and an animated image stays animated
 * - hero is exactly 1920 x 530, cropped to the center, from the first frame
 */
export const renderImageSize = (buffer: Buffer, image: DetectedImage, size: ImageSize): Promise<Buffer> => {
  if (size === 'hero') {
    return sharp(buffer, { limitInputPixels: IMAGE_MAX_PIXELS }).autoOrient().resize(1920, 530, { fit: 'cover', position: 'centre' }).webp().toBuffer();
  }
  const box = size === 'thumbnail' ? 400 : 1600;
  return sharp(buffer, { animated: image.animated, limitInputPixels: IMAGE_MAX_PIXELS })
    .autoOrient()
    .resize(box, box, { fit: 'inside', withoutEnlargement: true })
    .webp()
    .toBuffer();
};

// --- Titles and tags -------------------------------------------------------

/** A new file's title: its name without the extension */
export const titleFromName = (originalName: string): string => {
  const title = path.parse(originalName.trim()).name.trim() || originalName.trim() || 'Untitled';
  return title.slice(0, MEDIA_TITLE_MAX);
};

/**
 * Tags as sent: a list of text, each trimmed, empty ones dropped, and each
 * once whatever its capitals; at most MAX_MEDIA_TAGS
 */
export const parseTags = (raw: unknown): string[] => {
  if (!Array.isArray(raw) || !raw.every((tag) => typeof tag === 'string')) throw new AppError('tags must be a list of text', 400);
  const tags: string[] = [];
  for (const tag of (raw as string[]).map((entry) => entry.trim()).filter(Boolean)) {
    if (tag.length > MEDIA_TAG_MAX) throw new AppError(`A tag must have ${MEDIA_TAG_MAX} characters or fewer`, 400);
    if (!tags.some((kept) => kept.toLowerCase() === tag.toLowerCase())) tags.push(tag);
  }
  if (tags.length > MAX_MEDIA_TAGS) throw new AppError(`A file can have at most ${MAX_MEDIA_TAGS} tags`, 400);
  return tags;
};

/**
 * Tags spelled as the system already spells them: tags that differ only in
 * capitals are one tag within a system, so a new "elves" becomes the
 * existing "Elves". The record being changed doesn't count, so renaming a
 * tag only it uses keeps the new spelling.
 */
export const systemSpelling = async (systemId: Types.ObjectId | string, tags: string[], exceptId?: Types.ObjectId): Promise<string[]> => {
  if (!tags.length) return tags;
  const existing: string[] = await Media.distinct('tags', {
    system: systemId,
    ...(exceptId && { _id: { $ne: exceptId } }),
    tags: { $in: tags.map((tag) => new RegExp(`^${escapeRegex(tag)}$`, 'i')) }
  });
  return tags.map((tag) => existing.find((spelling) => spelling.toLowerCase() === tag.toLowerCase()) ?? tag);
};

/** The system's tags, once each, in alphabetical order */
export const systemTags = async (systemId: string): Promise<string[]> => {
  const tags: string[] = await Media.distinct('tags', { system: systemId });
  return tags.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
};

// --- PATCH /media/:id ------------------------------------------------------

const EDITABLE = ['title', 'alt', 'tags', 'credit'];

export interface MediaChanges {
  title?: string;
  alt?: string;
  tags?: string[];
  // null removes it
  credit?: MediaCredit | null;
}

// A credit: a name, and an http or https link (empty: none)
const parseCredit = (raw: unknown): MediaCredit | null => {
  if (raw === null) return null;
  const credit = asObject(raw, 'credit');
  const name = typeof credit.name === 'string' ? credit.name.trim() : '';
  if (!name || name.length > MEDIA_CREDIT_NAME_MAX) {
    throw new AppError(`A credit's name must have 1 to ${MEDIA_CREDIT_NAME_MAX} characters`, 400, 'name');
  }
  if (credit.link !== undefined && credit.link !== null && typeof credit.link !== 'string') {
    throw new AppError("A credit's link must be text", 400, 'link');
  }
  const link = typeof credit.link === 'string' ? credit.link.trim() : '';
  if (link && !isWebLink(link)) throw new AppError("A credit's link must be an http or https address", 400, 'link');
  return link ? { name, link } : { name };
};

/**
 * What a PATCH may change: title, alt (images only), tags and credit, each
 * checked; anything else is a 400 naming it. Every problem comes back at once.
 */
export const parseMediaChanges = async (body: unknown, type: string): Promise<MediaChanges> => {
  if (!isObject(body)) throw new AppError('Send the changes as an object', 400);
  const problems = new FieldErrors();
  const changes: MediaChanges = {};

  for (const key of Object.keys(body).filter((key) => !EDITABLE.includes(key))) {
    problems.add(key, `${key} can't be changed: only title, alt, tags and credit can`);
  }
  if (body.title !== undefined) {
    await problems.check('title', () => {
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      if (!title || title.length > MEDIA_TITLE_MAX) throw new AppError(`A title must have 1 to ${MEDIA_TITLE_MAX} characters`, 400);
      changes.title = title;
    });
  }
  if (body.alt !== undefined) {
    await problems.check('alt', () => {
      if (type !== 'image') throw new AppError('Only images have alt text', 400);
      if (typeof body.alt !== 'string') throw new AppError('Alt text must be text', 400);
      const alt = body.alt.trim();
      if (alt.length > MEDIA_ALT_MAX) throw new AppError(`Alt text must have ${MEDIA_ALT_MAX} characters or fewer`, 400);
      changes.alt = alt;
    });
  }
  if (body.tags !== undefined) await problems.check('tags', () => { changes.tags = parseTags(body.tags); });
  if (body.credit !== undefined) await problems.check('credit', () => { changes.credit = parseCredit(body.credit); });

  problems.throwIfAny();
  return changes;
};
