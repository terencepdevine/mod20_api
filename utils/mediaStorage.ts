import path from 'path';
import fs from 'fs';
import { DeleteObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { PUBLIC_DIR } from './publicDir';

/**
 * Where media library files are kept: put, remove and publicUrl, by storage
 * key. Records save keys, never addresses, so the files can move (another
 * folder, another bucket, a new MEDIA_PUBLIC_URL) without changing them.
 *
 * Files are public (anyone with the address can load them) or private
 * (never served). Two versions, picked by MEDIA_STORAGE:
 * - local (the default): public files under PUBLIC_DIR/media, which the app
 *   serves; private ones under private/media beside PUBLIC_DIR, which it
 *   doesn't
 * - r2: Cloudflare R2 through its S3 API, one bucket for each
 *
 * A key's file never changes (a new upload gets a new key), so files are
 * saved with a long cache time.
 */

export type MediaVisibility = 'public' | 'private';

export interface MediaStorage {
  put(key: string, body: Buffer, visibility: MediaVisibility, contentType: string): Promise<void>;
  // Nothing happens when there's no file under the key
  remove(key: string, visibility: MediaVisibility): Promise<void>;
  // The address of a public file
  publicUrl(key: string): string;
}

/** A file under a key, for removing several */
export interface StoredFile {
  key: string;
  visibility: MediaVisibility;
}

// A year, and the file is never revalidated: its key's content never changes
export const MEDIA_CACHE_CONTROL = 'public, max-age=31536000, immutable';

// The base of public addresses, without a trailing slash
const baseUrl = (url: string): string => url.replace(/\/+$/, '');

// Each part of a key as it goes in an address
const encodeKey = (key: string): string => key.split('/').map(encodeURIComponent).join('/');

// Keys are built by the API ("systems/<id>/media/<id>/large.webp"); anything
// that could leave its folder is refused
const assertSafeKey = (key: string): void => {
  const parts = key.split('/');
  if (!key || key.startsWith('/') || parts.some((part) => !part || part === '.' || part === '..' || part.includes('\\'))) {
    throw new Error(`Not a storage key: ${key}`);
  }
};

// Local folders: public files are served from /public/media
export const LOCAL_PUBLIC_MEDIA_DIR = path.join(PUBLIC_DIR, 'media');
export const LOCAL_PRIVATE_MEDIA_DIR = path.join(path.dirname(PUBLIC_DIR), 'private', 'media');

export const createLocalStorage = (
  publicDir = LOCAL_PUBLIC_MEDIA_DIR,
  privateDir = LOCAL_PRIVATE_MEDIA_DIR,
  publicUrlBase = process.env.MEDIA_PUBLIC_URL || '/public/media'
): MediaStorage => {
  const filePath = (key: string, visibility: MediaVisibility): string => {
    assertSafeKey(key);
    return path.join(visibility === 'public' ? publicDir : privateDir, ...key.split('/'));
  };
  return {
    async put(key, body, visibility) {
      const file = filePath(key, visibility);
      await fs.promises.mkdir(path.dirname(file), { recursive: true });
      await fs.promises.writeFile(file, body);
    },
    async remove(key, visibility) {
      await fs.promises.rm(filePath(key, visibility), { force: true });
    },
    publicUrl: (key) => {
      assertSafeKey(key);
      return `${baseUrl(publicUrlBase)}/${encodeKey(key)}`;
    }
  };
};

/** The settings R2 needs, all required */
export const R2_SETTINGS = [
  'MEDIA_PUBLIC_URL',
  'R2_ENDPOINT',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'R2_PUBLIC_BUCKET',
  'R2_PRIVATE_BUCKET'
] as const;

export type R2Config = Record<(typeof R2_SETTINGS)[number], string>;

/** What the R2 version sends commands through: an S3Client, or a fake in tests */
export interface S3Sender {
  send(command: PutObjectCommand | DeleteObjectCommand | HeadObjectCommand): Promise<unknown>;
}

/** A client for R2's S3 API */
export const createR2Client = (config: R2Config): S3Sender =>
  new S3Client({
    region: 'auto',
    endpoint: config.R2_ENDPOINT,
    credentials: { accessKeyId: config.R2_ACCESS_KEY_ID, secretAccessKey: config.R2_SECRET_ACCESS_KEY }
  });

/**
 * The R2 settings on their own, whatever MEDIA_STORAGE says (the go-live
 * scripts use R2 before the app switches to it), or the names of the
 * missing ones
 */
export const r2Settings = (env: Record<string, string | undefined> = process.env): { config?: R2Config; missing: string[] } => {
  const missing = R2_SETTINGS.filter((name) => !env[name]);
  if (missing.length) return { missing };
  return { config: Object.fromEntries(R2_SETTINGS.map((name) => [name, env[name] as string])) as R2Config, missing };
};

export const createR2Storage = (config: R2Config, client?: S3Sender): MediaStorage => {
  const s3: S3Sender = client ?? createR2Client(config);
  const bucket = (visibility: MediaVisibility) =>
    visibility === 'public' ? config.R2_PUBLIC_BUCKET : config.R2_PRIVATE_BUCKET;
  return {
    async put(key, body, visibility, contentType) {
      assertSafeKey(key);
      await s3.send(
        new PutObjectCommand({
          Bucket: bucket(visibility),
          Key: key,
          Body: body,
          ContentType: contentType,
          CacheControl: MEDIA_CACHE_CONTROL
        })
      );
    },
    async remove(key, visibility) {
      assertSafeKey(key);
      // S3 answers a delete of a missing key with success
      await s3.send(new DeleteObjectCommand({ Bucket: bucket(visibility), Key: key }));
    },
    publicUrl: (key) => {
      assertSafeKey(key);
      return `${baseUrl(config.MEDIA_PUBLIC_URL)}/${encodeKey(key)}`;
    }
  };
};

type Env = Record<string, string | undefined>;

/**
 * What's wrong with the media settings, as setting names only (never
 * values): an unknown MEDIA_STORAGE, or, with r2, each missing setting.
 * Empty when the storage can start.
 */
export const mediaStorageProblems = (env: Env = process.env): string[] => {
  const kind = env.MEDIA_STORAGE || 'local';
  if (kind === 'local') return [];
  if (kind !== 'r2') return ['MEDIA_STORAGE must be local or r2'];
  const missing = R2_SETTINGS.filter((name) => !env[name]);
  return missing.length ? [`MEDIA_STORAGE=r2 needs ${missing.join(', ')}`] : [];
};

/** The storage MEDIA_STORAGE picks, from the settings in env */
export const createMediaStorage = (env: Env = process.env): MediaStorage => {
  const problems = mediaStorageProblems(env);
  if (problems.length) throw new Error(problems.join('; '));
  if ((env.MEDIA_STORAGE || 'local') === 'local') return createLocalStorage(undefined, undefined, env.MEDIA_PUBLIC_URL || '/public/media');
  return createR2Storage(r2Settings(env).config as R2Config);
};

let storage: MediaStorage | undefined;

/** The app's storage, made on first use */
export const mediaStorage = (): MediaStorage => (storage ??= createMediaStorage());

/** Removes files; each is tried even when another fails, then the first failure is thrown */
export const removeStoredFiles = async (files: StoredFile[]): Promise<void> => {
  const results = await Promise.allSettled(files.map(({ key, visibility }) => mediaStorage().remove(key, visibility)));
  const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (failed) throw failed.reason;
};
