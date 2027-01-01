import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { HeadObjectCommand } from '@aws-sdk/client-s3';
import { createR2Storage, MediaVisibility, R2Config, S3Sender } from './mediaStorage';
import { IMAGE_SIZES } from './mediaRules';

/**
 * Moving the media library onto Cloudflare R2: checking the buckets work
 * (scripts/checkMediaStorage.js) and copying the local files to them
 * (scripts/copyMediaToR2.js). The client and fetch are passed in, so tests
 * use fakes and never reach the network.
 */

type Fetch = (url: string) => Promise<{ status: number; ok: boolean; text(): Promise<string> }>;

/** A message with any secret setting replaced, so nothing printed can leak one */
export const withoutSecrets = (text: string, config: R2Config): string =>
  [config.R2_SECRET_ACCESS_KEY, config.R2_ACCESS_KEY_ID]
    .filter((secret) => secret && secret.length >= 4)
    .reduce((out, secret) => out.split(secret).join('[hidden]'), text);

const reason = (error: unknown, config: R2Config): string =>
  withoutSecrets(error instanceof Error ? `${error.name}: ${error.message}` : String(error), config);

// --- checkMediaStorage -----------------------------------------------------

export interface CheckStep {
  step: string;
  ok: boolean;
  detail: string;
}

/**
 * Writes a small test file to each bucket, reads the public one at its
 * public address, confirms the private one can't be read without a key
 * (neither at the public address nor straight from R2), and removes both,
 * whatever happened before. Returns each step and whether it passed.
 */
export const checkR2Storage = async (config: R2Config, client: S3Sender, fetch: Fetch): Promise<CheckStep[]> => {
  const storage = createR2Storage(config, client);
  const key = `storage-check/${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(4).toString('hex')}.txt`;
  const content = `mod20 storage check ${key}`;
  const steps: CheckStep[] = [];
  const run = async (step: string, fn: () => Promise<string>) => {
    try {
      steps.push({ step, ok: true, detail: await fn() });
    } catch (error) {
      steps.push({ step, ok: false, detail: reason(error, config) });
    }
  };
  const written: MediaVisibility[] = [];

  try {
    await run(`Write a test file to the public bucket (${config.R2_PUBLIC_BUCKET})`, async () => {
      await storage.put(key, Buffer.from(content), 'public', 'text/plain');
      written.push('public');
      return key;
    });
    await run(`Write a test file to the private bucket (${config.R2_PRIVATE_BUCKET})`, async () => {
      await storage.put(key, Buffer.from(content), 'private', 'text/plain');
      written.push('private');
      return key;
    });

    const publicUrl = storage.publicUrl(key);
    await run(`Read the public file at ${publicUrl}`, async () => {
      if (!written.includes('public')) throw new Error('not written');
      const res = await fetch(publicUrl);
      if (!res.ok) throw new Error(`HTTP ${res.status}: is ${config.R2_PUBLIC_BUCKET} connected to ${config.MEDIA_PUBLIC_URL}?`);
      if ((await res.text()) !== content) throw new Error('the address answered, but with other content');
      return `HTTP ${res.status}`;
    });

    await run('The private file is not at the public address', async () => {
      if (!written.includes('private')) throw new Error('not written');
      // The public file was written under the same key, so remove it first:
      // anything still served there now would come from the private bucket
      await storage.remove(key, 'public');
      written.splice(written.indexOf('public'), 1);
      const res = await fetch(publicUrl);
      const body = res.ok ? await res.text() : '';
      if (res.ok && body === content) throw new Error(`HTTP ${res.status}: the private bucket is served at ${config.MEDIA_PUBLIC_URL}`);
      return `HTTP ${res.status}`;
    });

    const directUrl = `${config.R2_ENDPOINT.replace(/\/+$/, '')}/${config.R2_PRIVATE_BUCKET}/${key}`;
    await run('The private file can\'t be read from R2 without a key', async () => {
      if (!written.includes('private')) throw new Error('not written');
      const res = await fetch(directUrl);
      if (res.ok) throw new Error(`HTTP ${res.status}: ${config.R2_PRIVATE_BUCKET} allows reading without a key`);
      return `HTTP ${res.status}`;
    });
  } finally {
    for (const visibility of [...written]) {
      await run(`Remove the test file from the ${visibility} bucket`, async () => {
        await storage.remove(key, visibility);
        return key;
      });
    }
  }
  return steps;
};

// --- copyMediaToR2 ---------------------------------------------------------

/** A media library file to copy: its key, bucket, content type and local copy */
export interface MediaFileToCopy {
  key: string;
  visibility: MediaVisibility;
  contentType: string;
  localPath: string;
  // The record it belongs to, for messages
  label: string;
}

interface MediaRecord {
  _id: { toString(): string };
  title: string;
  mimetype: string;
  storageKeys: Partial<Record<'thumbnail' | 'large' | 'hero' | 'original' | 'file', string>>;
}

/**
 * Every file the media records point at, with the content type each was
 * saved with: WebP for image sizes, the detected type for an original, PDF
 * for a PDF
 */
export const mediaFilesToCopy = (records: MediaRecord[], publicDir: string, privateDir: string): MediaFileToCopy[] =>
  records.flatMap((record) => {
    const keys = record.storageKeys ?? {};
    const label = `"${record.title}" (${record._id.toString()})`;
    const at = (key: string, visibility: MediaVisibility, contentType: string): MediaFileToCopy => ({
      key,
      visibility,
      contentType,
      localPath: path.join(visibility === 'public' ? publicDir : privateDir, ...key.split('/')),
      label
    });
    return [
      ...IMAGE_SIZES.filter((size) => keys[size]).map((size) => at(keys[size] as string, 'public', 'image/webp')),
      ...(keys.original ? [at(keys.original, 'private', record.mimetype)] : []),
      ...(keys.file ? [at(keys.file, 'public', 'application/pdf')] : [])
    ];
  });

export interface CopyCounts {
  copied: number;
  skipped: number;
  missing: number;
  failed: number;
}

// The size of the object under a key, or null when there's none
const objectSize = async (client: S3Sender, bucket: string, key: string): Promise<number | null> => {
  try {
    const head = (await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }))) as { ContentLength?: number };
    return head.ContentLength ?? 0;
  } catch (error) {
    const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    if (status === 404 || (error as Error).name === 'NotFound') return null;
    throw error;
  }
};

/**
 * Copies each file to its bucket under the same key, content type and cache
 * time, unless the bucket already has it at the same size. Only reports
 * without apply. Never changes or deletes the local files.
 */
export const copyFilesToR2 = async (
  files: MediaFileToCopy[],
  config: R2Config,
  client: S3Sender,
  { apply, log }: { apply: boolean; log: (line: string) => void }
): Promise<CopyCounts> => {
  const storage = createR2Storage(config, client);
  const counts: CopyCounts = { copied: 0, skipped: 0, missing: 0, failed: 0 };
  for (const file of files) {
    const bucket = file.visibility === 'public' ? config.R2_PUBLIC_BUCKET : config.R2_PRIVATE_BUCKET;
    const where = `${bucket}/${file.key}`;
    let size: number;
    try {
      size = (await fs.promises.stat(file.localPath)).size;
    } catch {
      counts.missing++;
      log(`  missing locally: ${file.label} ${file.key}`);
      continue;
    }
    try {
      const existing = await objectSize(client, bucket, file.key);
      if (existing === size) {
        counts.skipped++;
        continue;
      }
      if (apply) await storage.put(file.key, await fs.promises.readFile(file.localPath), file.visibility, file.contentType);
      counts.copied++;
      log(`  ${apply ? 'copied' : 'to copy'}: ${where} (${file.contentType}, ${size} bytes${existing === null ? '' : `, replacing ${existing} bytes`})`);
    } catch (error) {
      counts.failed++;
      log(`  failed: ${where}: ${reason(error, config)}`);
    }
  }
  return counts;
};
