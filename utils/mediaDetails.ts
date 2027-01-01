import { NextFunction, Request, Response } from 'express';
import { Types } from 'mongoose';
import { MediaFile, MediaImage } from '@mod20/types';
import { isHexId } from './objectId';
import { mediaStorage } from './mediaStorage';
import { IMAGE_SIZES } from './mediaRules';

const Media = require('../models/mediaModel');

/**
 * Media details in entry responses, beside the ids that point at them:
 * - image beside imageId (gallery entries and list summaries)
 * - <name>Image beside <name>ImageId (backgroundImage, thumbnailImage,
 *   featuredImage)
 * - file beside mediaId on a character sheet
 * A response's media is loaded in one query. A detail whose media record is
 * missing (or is the wrong kind of file) is left out; the response is still
 * sent. Saves never read these fields, so a client may send them back.
 */

type Node = Record<string, unknown>;

const isNode = (value: unknown): value is Node => typeof value === 'object' && value !== null;

// The detail key for an image id key: imageId -> image, backgroundImageId -> backgroundImage
const imageKey = (key: string): string | undefined =>
  key === 'imageId' ? 'image' : key.length > 'ImageId'.length && key.endsWith('ImageId') ? key.slice(0, -2) : undefined;

// Calls visit on every object in a response, at any depth
const eachObject = (value: unknown, visit: (node: Node) => void): void => {
  if (Array.isArray(value)) value.forEach((item) => eachObject(item, visit));
  else if (isNode(value)) {
    visit(value);
    Object.values(value).forEach((child) => eachObject(child, visit));
  }
};

// The character sheets in a node, if it has any
const sheetsOf = (node: Node): Node[] => (Array.isArray(node.characterSheets) ? node.characterSheets.filter(isNode) : []);

interface StoredMedia {
  _id: Types.ObjectId;
  type: 'image' | 'pdf';
  title: string;
  fileSize: number;
  alt?: string;
  dimensions?: { width: number; height: number };
  credit?: { name: string; link?: string };
  storageKeys: Record<string, string | undefined>;
}

const imageDetail = (media: StoredMedia): MediaImage | undefined => {
  if (media.type !== 'image' || !media.dimensions) return undefined;
  const urls = Object.fromEntries(IMAGE_SIZES.map((size) => [size, mediaStorage().publicUrl(media.storageKeys[size] as string)]));
  return {
    id: media._id.toString(),
    alt: media.alt ?? '',
    width: media.dimensions.width,
    height: media.dimensions.height,
    urls: urls as unknown as MediaImage['urls'],
    ...(media.credit && { credit: media.credit })
  };
};

const fileDetail = (media: StoredMedia): MediaFile | undefined => {
  if (media.type !== 'pdf' || !media.storageKeys.file) return undefined;
  return {
    id: media._id.toString(),
    title: media.title,
    url: mediaStorage().publicUrl(media.storageKeys.file),
    fileSize: media.fileSize,
    ...(media.credit && { credit: media.credit })
  };
};

/** Adds the media details to a response body (already plain JSON), in place */
export const addMediaDetails = async (body: unknown): Promise<void> => {
  const ids = new Set<string>();
  eachObject(body, (node) => {
    for (const [key, value] of Object.entries(node)) if (imageKey(key) && isHexId(value)) ids.add(value);
    for (const sheet of sheetsOf(node)) if (isHexId(sheet.mediaId)) ids.add(sheet.mediaId);
  });
  if (!ids.size) return;

  const found: StoredMedia[] = await Media.find(
    { _id: { $in: [...ids] } },
    'type title fileSize alt dimensions credit storageKeys'
  ).lean();
  const byId = new Map(found.map((media) => [media._id.toString(), media]));

  eachObject(body, (node) => {
    for (const [key, value] of Object.entries(node)) {
      const detailKey = imageKey(key);
      if (!detailKey || typeof value !== 'string') continue;
      const media = byId.get(value);
      const detail = media && imageDetail(media);
      if (detail) node[detailKey] = detail;
    }
    for (const sheet of sheetsOf(node)) {
      const media = typeof sheet.mediaId === 'string' ? byId.get(sheet.mediaId) : undefined;
      const detail = media && fileDetail(media);
      if (detail) sheet.file = detail;
    }
  });
};

/**
 * Middleware: every JSON response of the routes after it carries its media
 * details. If loading them fails, the response is sent without them.
 */
export const withMediaDetails = (req: Request, res: Response, next: NextFunction): void => {
  const json = res.json.bind(res);
  res.json = ((body: unknown) => {
    addMediaDetails(body).then(
      () => json(body),
      (error: Error) => {
        console.error(`Couldn't add media details to ${req.method} ${req.originalUrl}: ${error.message}`);
        json(body);
      }
    );
    return res;
  }) as Response['json'];
  next();
};
