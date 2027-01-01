import mongoose, { Schema, Types } from 'mongoose';
import { MediaKind } from '@mod20/types';
import { mediaStorage, StoredFile } from '../utils/mediaStorage';

/**
 * A file in a system's media library: an image or a PDF. The record keeps
 * storage keys, never addresses (utils/mediaStorage.ts); responses give the
 * public addresses instead, and never the private original's.
 */

import { IMAGE_SIZES, isWebLink, MAX_MEDIA_TAGS, MEDIA_ALT_MAX, MEDIA_CREDIT_NAME_MAX, MEDIA_TAG_MAX, MEDIA_TITLE_MAX } from '../utils/mediaRules';

interface StorageKeys {
  thumbnail?: string;
  large?: string;
  hero?: string;
  original?: string;
  file?: string;
}

export interface MediaDocument {
  _id: Types.ObjectId;
  system: Types.ObjectId;
  type: MediaKind;
  title: string;
  originalName: string;
  mimetype: string;
  fileSize: number;
  tags: string[];
  credit?: { name: string; link?: string };
  uploadedAt: Date;
  alt?: string;
  dimensions?: { width: number; height: number };
  storageKeys: StorageKeys;
}

interface MediaMethods {
  storedFiles(): StoredFile[];
}

const creditSchema = new Schema(
  {
    name: {
      type: String,
      required: [true, 'A credit needs a name'],
      trim: true,
      maxlength: [MEDIA_CREDIT_NAME_MAX, `A credit's name must have ${MEDIA_CREDIT_NAME_MAX} characters or fewer`]
    },
    link: {
      type: String,
      trim: true,
      validate: { validator: isWebLink, message: "A credit's link must be an http or https address" }
    }
  },
  { _id: false }
);

const mediaSchema = new Schema<MediaDocument, mongoose.Model<MediaDocument, object, MediaMethods>, MediaMethods>(
  {
    system: {
      type: Schema.Types.ObjectId,
      ref: 'System',
      required: [true, 'A file must belong to a system'],
      immutable: true
    },
    type: {
      type: String,
      enum: { values: ['image', 'pdf'], message: 'A file is an image or a pdf' },
      required: true,
      immutable: true
    },
    title: {
      type: String,
      required: [true, 'A file must have a title'],
      trim: true,
      maxlength: [MEDIA_TITLE_MAX, `A title must have ${MEDIA_TITLE_MAX} characters or fewer`]
    },
    originalName: { type: String, required: true, trim: true, immutable: true },
    mimetype: { type: String, required: true, immutable: true },
    fileSize: { type: Number, required: true, immutable: true },
    tags: {
      type: [{ type: String, trim: true, maxlength: [MEDIA_TAG_MAX, `A tag must have ${MEDIA_TAG_MAX} characters or fewer`] }],
      default: [],
      validate: {
        validator: (tags: string[]) => tags.length <= MAX_MEDIA_TAGS,
        message: `A file can have at most ${MAX_MEDIA_TAGS} tags`
      }
    },
    credit: { type: creditSchema, default: undefined },
    uploadedAt: { type: Date, default: Date.now, immutable: true },
    // Images only
    alt: {
      type: String,
      trim: true,
      maxlength: [MEDIA_ALT_MAX, `Alt text must have ${MEDIA_ALT_MAX} characters or fewer`]
    },
    dimensions: {
      type: new Schema({ width: { type: Number, required: true }, height: { type: Number, required: true } }, { _id: false }),
      default: undefined
    },
    storageKeys: {
      type: new Schema(
        { thumbnail: String, large: String, hero: String, original: String, file: String },
        { _id: false }
      ),
      required: true,
      immutable: true
    }
  },
  {
    // 'media', not Mongoose's 'medias'
    collection: 'media',
    toJSON: {
      // What responses show: public addresses in place of the keys (never
      // the private original's)
      transform: (_doc, ret: Record<string, unknown>) => {
        const keys = (ret.storageKeys ?? {}) as StorageKeys;
        delete ret.storageKeys;
        const url = (key?: string) => (key ? mediaStorage().publicUrl(key) : undefined);
        if (ret.type === 'image') {
          ret.urls = { thumbnail: url(keys.thumbnail), large: url(keys.large), hero: url(keys.hero) };
          ret.alt ??= '';
        } else {
          ret.url = url(keys.file);
          delete ret.alt;
          delete ret.dimensions;
        }
        return ret;
      }
    }
  }
);

// Each kind has its own keys, and only images have alt text and a size
mediaSchema.pre('validate', function () {
  const keys = this.storageKeys ?? {};
  if (this.type === 'image') {
    if (!IMAGE_SIZES.every((size) => keys[size]) || !keys.original) this.invalidate('storageKeys', 'An image needs every size and its original');
    if (!this.dimensions) this.invalidate('dimensions', 'An image needs its size');
    this.alt ??= '';
  } else if (this.type === 'pdf') {
    if (!keys.file) this.invalidate('storageKeys', 'A PDF needs its file');
    if (this.alt || this.dimensions) this.invalidate('alt', 'A PDF has no alt text or size');
  }
});

/** Every file the record points at, with its visibility */
mediaSchema.method('storedFiles', function (): StoredFile[] {
  const keys = this.storageKeys ?? {};
  const files: StoredFile[] = [];
  for (const size of IMAGE_SIZES) if (keys[size]) files.push({ key: keys[size] as string, visibility: 'public' });
  if (keys.original) files.push({ key: keys.original, visibility: 'private' });
  if (keys.file) files.push({ key: keys.file, visibility: 'public' });
  return files;
});

// A system's library, newest first (also serves system-only lookups), by
// title, and by tag
mediaSchema.index({ system: 1, uploadedAt: -1 });
mediaSchema.index({ system: 1, title: 1 });
mediaSchema.index({ system: 1, tags: 1 });

const Media = mongoose.model<MediaDocument, mongoose.Model<MediaDocument, object, MediaMethods>>('Media', mediaSchema);

module.exports = Media;
