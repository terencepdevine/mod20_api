import fs from 'fs';
import os from 'os';
import path from 'path';
import { DeleteObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { R2Config, S3Sender } from '../utils/mediaStorage';
import { checkR2Storage, copyFilesToR2, mediaFilesToCopy, withoutSecrets } from '../utils/r2GoLive';

/** The go-live scripts' logic, with a fake R2 client and fetch: nothing here reaches the network */

const config: R2Config = {
  MEDIA_PUBLIC_URL: 'https://media.example.com',
  R2_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
  R2_ACCESS_KEY_ID: 'key-id-AKIA1234',
  R2_SECRET_ACCESS_KEY: 'super-secret-value-9876',
  R2_PUBLIC_BUCKET: 'test-public',
  R2_PRIVATE_BUCKET: 'test-private'
};

interface Stored {
  body: Buffer;
  contentType?: string;
  cacheControl?: string;
}

// Two buckets in memory. fail makes a command throw (by command name).
const fakeR2 = (fail: Partial<Record<'put' | 'delete' | 'head', (input: { Bucket?: string; Key?: string }) => Error | undefined>> = {}) => {
  const buckets = new Map<string, Map<string, Stored>>([
    [config.R2_PUBLIC_BUCKET, new Map()],
    [config.R2_PRIVATE_BUCKET, new Map()]
  ]);
  const sent: string[] = [];
  const client: S3Sender = {
    send: async (command) => {
      const input = command.input as { Bucket: string; Key: string; Body?: Buffer; ContentType?: string; CacheControl?: string };
      const bucket = buckets.get(input.Bucket);
      if (!bucket) throw Object.assign(new Error(`NoSuchBucket ${input.Bucket}`), { name: 'NoSuchBucket' });
      if (command instanceof PutObjectCommand) {
        sent.push(`put ${input.Bucket}/${input.Key}`);
        const error = fail.put?.(input);
        if (error) throw error;
        bucket.set(input.Key, { body: Buffer.from(input.Body as Buffer), contentType: input.ContentType, cacheControl: input.CacheControl });
        return {};
      }
      if (command instanceof DeleteObjectCommand) {
        sent.push(`delete ${input.Bucket}/${input.Key}`);
        const error = fail.delete?.(input);
        if (error) throw error;
        bucket.delete(input.Key);
        return {};
      }
      if (command instanceof HeadObjectCommand) {
        sent.push(`head ${input.Bucket}/${input.Key}`);
        const error = fail.head?.(input);
        if (error) throw error;
        const object = bucket.get(input.Key);
        if (!object) throw Object.assign(new Error('NotFound'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });
        return { ContentLength: object.body.length };
      }
      throw new Error('Unexpected command');
    }
  };
  return { buckets, client, sent };
};

// Fetch as the internet would see the buckets: the public one at
// MEDIA_PUBLIC_URL (or whichever bucket servedAt names), R2's own address
// refusing anyone without a key (unless privateOpen)
const fakeFetch = (r2: ReturnType<typeof fakeR2>, options: { servedAt?: string; privateOpen?: boolean; publicDown?: boolean } = {}) =>
  async (url: string) => {
    const answer = (object?: Stored) =>
      object ? { status: 200, ok: true, text: async () => object.body.toString() } : { status: 404, ok: false, text: async () => 'Not Found' };
    if (url.startsWith(`${config.MEDIA_PUBLIC_URL}/`)) {
      if (options.publicDown) return { status: 403, ok: false, text: async () => 'Forbidden' };
      const key = decodeURI(url.slice(config.MEDIA_PUBLIC_URL.length + 1));
      return answer(r2.buckets.get(options.servedAt ?? config.R2_PUBLIC_BUCKET)?.get(key));
    }
    if (url.startsWith(`${config.R2_ENDPOINT}/${config.R2_PRIVATE_BUCKET}/`)) {
      if (!options.privateOpen) return { status: 400, ok: false, text: async () => 'InvalidArgument' };
      return answer(r2.buckets.get(config.R2_PRIVATE_BUCKET)?.get(url.slice(`${config.R2_ENDPOINT}/${config.R2_PRIVATE_BUCKET}/`.length)));
    }
    throw new Error(`Unexpected URL ${url}`);
  };

const empty = (r2: ReturnType<typeof fakeR2>) => [...r2.buckets.values()].every((bucket) => bucket.size === 0);

describe('checkR2Storage', () => {
  it('passes every step when both buckets are set up right, and removes its test files', async () => {
    const r2 = fakeR2();
    const steps = await checkR2Storage(config, r2.client, fakeFetch(r2));
    expect(steps.map((step) => [step.ok, step.step])).toEqual([
      [true, 'Write a test file to the public bucket (test-public)'],
      [true, 'Write a test file to the private bucket (test-private)'],
      [true, expect.stringMatching(/^Read the public file at https:\/\/media\.example\.com\/storage-check\//)],
      [true, 'The private file is not at the public address'],
      [true, "The private file can't be read from R2 without a key"],
      [true, 'Remove the test file from the private bucket']
    ]);
    expect(empty(r2)).toBe(true);
    // Saved like every media file: its type and the long cache time
    expect(r2.sent.filter((line) => line.startsWith('put'))).toHaveLength(2);
  });

  it('fails when the public address does not serve the public bucket', async () => {
    const r2 = fakeR2();
    const steps = await checkR2Storage(config, r2.client, fakeFetch(r2, { publicDown: true }));
    const read = steps.find((step) => step.step.startsWith('Read the public file'));
    expect(read).toMatchObject({ ok: false, detail: expect.stringMatching(/HTTP 403: is test-public connected to https:\/\/media\.example\.com\?/) });
    expect(empty(r2)).toBe(true);
  });

  it('fails when the private bucket is served at the public address', async () => {
    const r2 = fakeR2();
    const steps = await checkR2Storage(config, r2.client, fakeFetch(r2, { servedAt: config.R2_PRIVATE_BUCKET }));
    expect(steps.find((step) => step.step === 'The private file is not at the public address')).toMatchObject({
      ok: false,
      detail: expect.stringMatching(/the private bucket is served at/)
    });
    expect(empty(r2)).toBe(true);
  });

  it('fails when the private bucket can be read without a key', async () => {
    const r2 = fakeR2();
    const steps = await checkR2Storage(config, r2.client, fakeFetch(r2, { privateOpen: true }));
    expect(steps.find((step) => step.step.startsWith("The private file can't be read"))).toMatchObject({ ok: false });
    expect(empty(r2)).toBe(true);
  });

  it('reports a bucket it cannot write to, and never prints a key', async () => {
    const r2 = fakeR2({
      put: (input) =>
        input.Bucket === config.R2_PRIVATE_BUCKET
          ? Object.assign(new Error(`Access Denied for ${config.R2_ACCESS_KEY_ID} signed with ${config.R2_SECRET_ACCESS_KEY}`), { name: 'AccessDenied' })
          : undefined
    });
    const steps = await checkR2Storage(config, r2.client, fakeFetch(r2));
    const write = steps.find((step) => step.step.startsWith('Write a test file to the private bucket'));
    expect(write).toMatchObject({ ok: false, detail: 'AccessDenied: Access Denied for [hidden] signed with [hidden]' });
    const printed = JSON.stringify(steps);
    expect(printed).not.toContain(config.R2_SECRET_ACCESS_KEY);
    expect(printed).not.toContain(config.R2_ACCESS_KEY_ID);
    // The public test file still goes
    expect(empty(r2)).toBe(true);
  });

  it('hides secrets in any message', () => {
    expect(withoutSecrets(`a ${config.R2_SECRET_ACCESS_KEY} b ${config.R2_ACCESS_KEY_ID}`, config)).toBe('a [hidden] b [hidden]');
  });
});

describe('copyFilesToR2', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mod20-r2copy-'));
  const publicDir = path.join(root, 'public/media');
  const privateDir = path.join(root, 'private/media');
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  const write = (dir: string, key: string, content: string) => {
    const file = path.join(dir, ...key.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  };

  const base = 'systems/s1/media';
  const records = [
    {
      _id: 'img1',
      title: 'Forest',
      mimetype: 'image/jpeg',
      storageKeys: {
        thumbnail: `${base}/img1/thumbnail.webp`,
        large: `${base}/img1/large.webp`,
        hero: `${base}/img1/hero.webp`,
        original: `${base}/img1/original.jpg`
      }
    },
    { _id: 'pdf1', title: 'Sheet', mimetype: 'application/pdf', storageKeys: { file: `${base}/pdf1/sheet.pdf` } },
    // Its files were never written locally
    { _id: 'gone', title: 'Gone', mimetype: 'application/pdf', storageKeys: { file: `${base}/gone/gone.pdf` } }
  ];

  beforeAll(() => {
    for (const size of ['thumbnail', 'large', 'hero']) write(publicDir, `${base}/img1/${size}.webp`, `${size}-bytes`);
    write(privateDir, `${base}/img1/original.jpg`, 'original-bytes');
    write(publicDir, `${base}/pdf1/sheet.pdf`, '%PDF-1.4 sheet');
  });

  const files = () => mediaFilesToCopy(records, publicDir, privateDir);

  it('lists every file a record points at, with its bucket and content type', () => {
    expect(files().map(({ key, visibility, contentType }) => [key.split('/').slice(-2).join('/'), visibility, contentType])).toEqual([
      ['img1/thumbnail.webp', 'public', 'image/webp'],
      ['img1/large.webp', 'public', 'image/webp'],
      ['img1/hero.webp', 'public', 'image/webp'],
      ['img1/original.jpg', 'private', 'image/jpeg'],
      ['pdf1/sheet.pdf', 'public', 'application/pdf'],
      ['gone/gone.pdf', 'public', 'application/pdf']
    ]);
  });

  it('only reports without apply', async () => {
    const r2 = fakeR2();
    const lines: string[] = [];
    const counts = await copyFilesToR2(files(), config, r2.client, { apply: false, log: (line) => lines.push(line) });
    expect(counts).toEqual({ copied: 5, skipped: 0, missing: 1, failed: 0 });
    expect(empty(r2)).toBe(true);
    expect(lines.join('\n')).toMatch(/to copy: test-private\/systems\/s1\/media\/img1\/original\.jpg \(image\/jpeg, 14 bytes\)/);
    expect(lines.join('\n')).toMatch(/missing locally: "Gone" \(gone\) systems\/s1\/media\/gone\/gone\.pdf/);
  });

  it('copies under the same keys, content types and cache time, skips on a second run, and keeps the local files', async () => {
    const r2 = fakeR2();
    const log = () => undefined;
    expect(await copyFilesToR2(files(), config, r2.client, { apply: true, log })).toEqual({ copied: 5, skipped: 0, missing: 1, failed: 0 });
    const original = r2.buckets.get(config.R2_PRIVATE_BUCKET)?.get(`${base}/img1/original.jpg`);
    expect(original).toMatchObject({ contentType: 'image/jpeg', cacheControl: 'public, max-age=31536000, immutable' });
    expect(original?.body.toString()).toBe('original-bytes');
    expect(r2.buckets.get(config.R2_PUBLIC_BUCKET)?.get(`${base}/img1/large.webp`)).toMatchObject({ contentType: 'image/webp' });
    expect(r2.buckets.get(config.R2_PUBLIC_BUCKET)?.get(`${base}/pdf1/sheet.pdf`)).toMatchObject({ contentType: 'application/pdf' });
    expect(r2.buckets.get(config.R2_PUBLIC_BUCKET)?.size).toBe(4);
    expect(r2.buckets.get(config.R2_PRIVATE_BUCKET)?.size).toBe(1);

    // Again: everything already there at the same size
    const puts = r2.sent.filter((line) => line.startsWith('put')).length;
    expect(await copyFilesToR2(files(), config, r2.client, { apply: true, log })).toEqual({ copied: 0, skipped: 5, missing: 1, failed: 0 });
    expect(r2.sent.filter((line) => line.startsWith('put'))).toHaveLength(puts);
    expect(r2.sent.some((line) => line.startsWith('delete'))).toBe(false);
    // The local files are untouched
    expect(fs.readFileSync(path.join(privateDir, ...`${base}/img1/original.jpg`.split('/')), 'utf8')).toBe('original-bytes');
  });

  it('copies again when the bucket has a different size', async () => {
    const r2 = fakeR2();
    r2.buckets.get(config.R2_PUBLIC_BUCKET)?.set(`${base}/pdf1/sheet.pdf`, { body: Buffer.from('partial') });
    const lines: string[] = [];
    const counts = await copyFilesToR2(files().filter((file) => file.key.endsWith('sheet.pdf')), config, r2.client, { apply: true, log: (line) => lines.push(line) });
    expect(counts).toEqual({ copied: 1, skipped: 0, missing: 0, failed: 0 });
    expect(lines[0]).toMatch(/replacing 7 bytes/);
    expect(r2.buckets.get(config.R2_PUBLIC_BUCKET)?.get(`${base}/pdf1/sheet.pdf`)?.body.toString()).toBe('%PDF-1.4 sheet');
  });

  it('counts a failed copy and carries on, without printing a key', async () => {
    const r2 = fakeR2({
      put: (input) => (input.Key?.endsWith('hero.webp') ? new Error(`SlowDown for ${config.R2_SECRET_ACCESS_KEY}`) : undefined)
    });
    const lines: string[] = [];
    const counts = await copyFilesToR2(files(), config, r2.client, { apply: true, log: (line) => lines.push(line) });
    expect(counts).toEqual({ copied: 4, skipped: 0, missing: 1, failed: 1 });
    expect(lines.join('\n')).toMatch(/failed: test-public\/systems\/s1\/media\/img1\/hero\.webp: Error: SlowDown for \[hidden\]/);
    expect(lines.join('\n')).not.toContain(config.R2_SECRET_ACCESS_KEY);
  });
});
