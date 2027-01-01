import fs from 'fs';
import os from 'os';
import path from 'path';
import { DeleteObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { createLocalStorage, createMediaStorage, createR2Storage, mediaStorageProblems, S3Sender } from '../utils/mediaStorage';

/** The media storage versions and their settings. Nothing here makes a network call. */

const R2 = {
  MEDIA_PUBLIC_URL: 'https://media.example.com/',
  R2_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
  R2_ACCESS_KEY_ID: 'key-id-value',
  R2_SECRET_ACCESS_KEY: 'secret-value-never-shown',
  R2_PUBLIC_BUCKET: 'mod20-public',
  R2_PRIVATE_BUCKET: 'mod20-private'
};

// Records the commands sent, instead of sending them
const fakeClient = () => {
  const sent: Array<PutObjectCommand | DeleteObjectCommand> = [];
  const client: S3Sender = { send: async (command) => { sent.push(command); return {}; } };
  return { client, sent };
};

describe('R2 storage', () => {
  it('puts public and private files in their buckets, with their type and a long cache time', async () => {
    const { client, sent } = fakeClient();
    const storage = createR2Storage(R2, client);
    await storage.put('systems/1/media/2/large.webp', Buffer.from('a'), 'public', 'image/webp');
    await storage.put('systems/1/media/2/original.jpg', Buffer.from('b'), 'private', 'image/jpeg');

    expect(sent.map((command) => command.constructor)).toEqual([PutObjectCommand, PutObjectCommand]);
    expect(sent[0].input).toMatchObject({
      Bucket: 'mod20-public',
      Key: 'systems/1/media/2/large.webp',
      ContentType: 'image/webp',
      CacheControl: 'public, max-age=31536000, immutable'
    });
    expect(sent[1].input).toMatchObject({ Bucket: 'mod20-private', Key: 'systems/1/media/2/original.jpg', ContentType: 'image/jpeg' });
  });

  it('removes from the right bucket', async () => {
    const { client, sent } = fakeClient();
    const storage = createR2Storage(R2, client);
    await storage.remove('systems/1/media/2/sheet.pdf', 'public');
    await storage.remove('systems/1/media/2/original.png', 'private');
    expect(sent.map((command) => command.constructor)).toEqual([DeleteObjectCommand, DeleteObjectCommand]);
    expect(sent.map((command) => command.input)).toEqual([
      { Bucket: 'mod20-public', Key: 'systems/1/media/2/sheet.pdf' },
      { Bucket: 'mod20-private', Key: 'systems/1/media/2/original.png' }
    ]);
  });

  it('builds public addresses from MEDIA_PUBLIC_URL', () => {
    const storage = createR2Storage(R2, fakeClient().client);
    expect(storage.publicUrl('systems/1/media/2/high elf.pdf')).toBe('https://media.example.com/systems/1/media/2/high%20elf.pdf');
  });

  it('refuses keys that could leave their folder', async () => {
    const storage = createR2Storage(R2, fakeClient().client);
    for (const key of ['../x', 'a/../../x', '/a', 'a//b', '']) {
      await expect(storage.put(key, Buffer.from(''), 'public', 'text/plain')).rejects.toThrow(/Not a storage key/);
    }
  });
});

describe('local storage', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mod20-storage-'));
  const storage = createLocalStorage(path.join(root, 'public'), path.join(root, 'private'), '/public/media');
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it('writes public and private files to their folders, and removes them', async () => {
    await storage.put('s/1/a.webp', Buffer.from('a'), 'public', 'image/webp');
    await storage.put('s/1/original.png', Buffer.from('b'), 'private', 'image/png');
    expect(fs.readFileSync(path.join(root, 'public/s/1/a.webp'), 'utf8')).toBe('a');
    expect(fs.readFileSync(path.join(root, 'private/s/1/original.png'), 'utf8')).toBe('b');
    await storage.remove('s/1/a.webp', 'public');
    await storage.remove('s/1/original.png', 'private');
    // Removing a file that isn't there is fine
    await storage.remove('s/1/missing.webp', 'public');
    expect(fs.existsSync(path.join(root, 'public/s/1/a.webp'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'private/s/1/original.png'))).toBe(false);
  });

  it('refuses keys that could leave its folder', async () => {
    await expect(storage.put('../../escape.txt', Buffer.from('x'), 'public', 'text/plain')).rejects.toThrow(/Not a storage key/);
  });

  it('serves public addresses under /public/media by default', () => {
    expect(storage.publicUrl('s/1/a b.webp')).toBe('/public/media/s/1/a%20b.webp');
  });
});

describe('settings', () => {
  it('default to local storage', () => {
    expect(mediaStorageProblems({})).toEqual([]);
    expect(mediaStorageProblems({ MEDIA_STORAGE: 'local' })).toEqual([]);
    expect(createMediaStorage({ MEDIA_PUBLIC_URL: 'https://cdn.example.com' }).publicUrl('a/b.webp')).toBe('https://cdn.example.com/a/b.webp');
  });

  it('refuse an unknown storage', () => {
    expect(mediaStorageProblems({ MEDIA_STORAGE: 's3' })).toEqual(['MEDIA_STORAGE must be local or r2']);
  });

  it('name each setting R2 is missing, never a value', () => {
    const { R2_PRIVATE_BUCKET, MEDIA_PUBLIC_URL, ...partial } = R2;
    const problems = mediaStorageProblems({ MEDIA_STORAGE: 'r2', ...partial });
    expect(problems).toEqual(['MEDIA_STORAGE=r2 needs MEDIA_PUBLIC_URL, R2_PRIVATE_BUCKET']);
    expect(problems.join(' ')).not.toContain(R2.R2_SECRET_ACCESS_KEY);
    expect(() => createMediaStorage({ MEDIA_STORAGE: 'r2', ...partial })).toThrow('MEDIA_STORAGE=r2 needs MEDIA_PUBLIC_URL, R2_PRIVATE_BUCKET');
    expect(R2_PRIVATE_BUCKET && MEDIA_PUBLIC_URL).toBeTruthy();
    expect(mediaStorageProblems({ MEDIA_STORAGE: 'r2', ...R2 })).toEqual([]);
  });
});
