import validator from 'validator';

/** Limits of media library records (models/mediaModel.ts, utils/mediaLibrary.ts) */
export const MAX_MEDIA_TAGS = 20;
export const MEDIA_TITLE_MAX = 200;
export const MEDIA_ALT_MAX = 200;
export const MEDIA_TAG_MAX = 50;
export const MEDIA_CREDIT_NAME_MAX = 100;

// An image's public sizes (its original is private)
export const IMAGE_SIZES = ['thumbnail', 'large', 'hero'] as const;
export type ImageSize = (typeof IMAGE_SIZES)[number];

/** An http or https address */
export const isWebLink = (value: string): boolean =>
  validator.isURL(value, { protocols: ['http', 'https'], require_protocol: true });
