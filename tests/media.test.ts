// First: files go to temporary public/ and private/ folders, not the repository's
import { tempWorkingDir } from './setup/tempWorkingDir';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { createAdmin, createSystem, createUser, getPath, send, sendFile, TestSystem, TestUser } from './helpers';
import { mediaStorage } from '../utils/mediaStorage';

const Media = require('../models/mediaModel');

/** The media library: /media uploads, edits, lists, usage and deletes */

const publicDir = () => path.join(tempWorkingDir, 'public/media');
const privateDir = () => path.join(tempWorkingDir, 'private/media');

// Every file under a folder, as paths relative to it
const filesUnder = (dir: string): string[] =>
  fs.existsSync(dir) ? (fs.readdirSync(dir, { recursive: true }) as string[]).filter((file) => fs.statSync(path.join(dir, file)).isFile()) : [];

// The local file behind a public address ("/public/media/<key>")
const publicFile = (url: string) => path.join(publicDir(), ...decodeURI(url.replace('/public/media/', '')).split('/'));

let admin: TestUser;
let user: TestUser;
let a: TestSystem;
let b: TestSystem;
let png: Buffer;

const upload = (content: Buffer, filename: string, system = a.id, as: TestUser | null = admin) =>
  sendFile('/media', as, { field: 'file', content, filename }, { system });

const solid = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: 'teal' } }).png().toBuffer();

const PDF = Buffer.from('%PDF-1.4\n%%EOF');

beforeAll(async () => {
  admin = await createAdmin();
  user = await createUser();
  a = await createSystem(admin, 'Media A');
  b = await createSystem(admin, 'Media B');
  png = await solid(64, 32);
});

describe('uploads', () => {
  it('save an image as three WebP sizes and a private original', async () => {
    const res = await upload(png, 'Elf Ranger.png');
    expect(res.status).toBe(201);
    const media = res.body.data;
    expect(media).toMatchObject({
      type: 'image',
      system: a.id,
      title: 'Elf Ranger',
      originalName: 'Elf Ranger.png',
      mimetype: 'image/png',
      fileSize: png.length,
      alt: '',
      tags: [],
      dimensions: { width: 64, height: 32 }
    });
    expect(media.credit).toBeUndefined();
    for (const size of ['thumbnail', 'large', 'hero']) {
      expect(media.urls[size]).toBe(`/public/media/systems/${a.id}/media/${media.id}/${size}.webp`);
      expect((await sharp(publicFile(media.urls[size])).metadata()).format).toBe('webp');
    }
    // The original is kept as sent, only in the private folder, and no response gives its address
    const original = path.join(privateDir(), 'systems', a.id, 'media', media.id, 'original.png');
    expect(fs.readFileSync(original).equals(png)).toBe(true);
    expect(filesUnder(publicDir()).some((file) => file.includes('original'))).toBe(false);
    expect(JSON.stringify(res.body)).not.toMatch(/original\.|storageKeys/);
    expect(JSON.stringify((await send('get', `/media/${media.id}`, admin)).body)).not.toMatch(/original\.|storageKeys/);
  });

  it('save a PDF under a readable name, served as a PDF with a long cache time', async () => {
    const res = await upload(PDF, 'High Elf Sheet (v2).pdf');
    expect(res.status).toBe(201);
    const media = res.body.data;
    expect(media).toMatchObject({ type: 'pdf', title: 'High Elf Sheet (v2)', mimetype: 'application/pdf', fileSize: PDF.length });
    expect(media.url).toBe(`/public/media/systems/${a.id}/media/${media.id}/high-elf-sheet-v2.pdf`);
    expect(media.alt).toBeUndefined();
    expect(media.urls).toBeUndefined();
    const served = await getPath(media.url);
    expect(served.status).toBe(200);
    expect(served.headers['content-type']).toBe('application/pdf');
    expect(served.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(served.headers['x-content-type-options']).toBe('nosniff');
  });

  it('serve image sizes as WebP with a long cache time', async () => {
    const media = (await upload(png, 'served.png')).body.data;
    const served = await getPath(media.urls.large);
    expect(served.headers['content-type']).toBe('image/webp');
    expect(served.headers['cache-control']).toBe('public, max-age=31536000, immutable');
  });

  it.each([
    ['an HTML file renamed to .png', Buffer.from('<html><script>alert(1)</script></html>'), 'evil.png'],
    ['SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><script>alert(1)</script></svg>'), 'icon.svg'],
    ['a text file', Buffer.from('hello'), 'notes.txt']
  ])('refuse %s, writing nothing', async (_label, content, filename) => {
    const before = [filesUnder(publicDir()).length, filesUnder(privateDir()).length, await Media.countDocuments()];
    const res = await upload(content, filename);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Not an accepted file/);
    expect([filesUnder(publicDir()).length, filesUnder(privateDir()).length, await Media.countDocuments()]).toEqual(before);
  });

  it('refuse an image over 10 MB with a 413', async () => {
    const big = await sharp({ create: { width: 2000, height: 2000, channels: 3, background: 'black', noise: { type: 'gaussian', mean: 128, sigma: 60 } } })
      .png({ compressionLevel: 0 })
      .toBuffer();
    expect(big.length).toBeGreaterThan(10 * 1024 * 1024);
    const res = await upload(big, 'big.png');
    expect(res.status).toBe(413);
    expect(res.body.message).toMatch(/10 MB/);
  });

  it('refuse an image over 50 megapixels, however small its file, writing nothing', async () => {
    // 7200 x 7200 of one color: a tiny PNG that would decode to about 155 MB
    const huge = await sharp({ create: { width: 7200, height: 7200, channels: 3, background: 'navy' } }).png().toBuffer();
    expect(huge.length).toBeLessThan(1024 * 1024);
    const before = [filesUnder(publicDir()).length, await Media.countDocuments()];
    const res = await upload(huge, 'huge.png');
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('The image is too large: 51.8 megapixels, and images can have at most 50 megapixels');
    expect([filesUnder(publicDir()).length, await Media.countDocuments()]).toEqual(before);
    // A 48-megapixel phone photo's size is fine
    const phone = await sharp({ create: { width: 8000, height: 6000, channels: 3, background: 'navy' } }).jpeg().toBuffer();
    expect((await upload(phone, 'phone48.jpg')).status).toBe(201);
  });

  it('process images on one thread, to keep memory use down', () => {
    expect(sharp.concurrency()).toBe(1);
  });

  it('refuse a PDF over 50 MB with a 413', async () => {
    const big = Buffer.concat([PDF, Buffer.alloc(50 * 1024 * 1024)]);
    const res = await upload(big, 'big.pdf');
    expect(res.status).toBe(413);
    expect(res.body.message).toMatch(/50 MB/);
  });

  it('need a file, a real system and an admin', async () => {
    expect((await send('post', '/media', admin, { system: a.id })).status).toBe(400);
    expect((await upload(png, 'x.png', '64b000000000000000000000')).status).toBe(404);
    expect((await upload(png, 'x.png', a.id, user)).status).toBe(403);
    expect((await upload(png, 'x.png', a.id, null)).status).toBe(401);
  });

  it('remove every file already written and save no record when a step fails', async () => {
    const storage = mediaStorage();
    const put = storage.put.bind(storage);
    let calls = 0;
    const spy = jest.spyOn(storage, 'put').mockImplementation(async (...args) => {
      // The thumbnail and large sizes are written, then the hero fails
      if (++calls === 3) throw new Error('Storage is down');
      return put(...args);
    });
    const before = [filesUnder(publicDir()).length, filesUnder(privateDir()).length, await Media.countDocuments()];
    try {
      const res = await upload(png, 'fails.png');
      expect(res.status).toBe(500);
    } finally {
      spy.mockRestore();
    }
    expect(calls).toBe(3);
    expect([filesUnder(publicDir()).length, filesUnder(privateDir()).length, await Media.countDocuments()]).toEqual(before);
  });
});

describe('image sizes', () => {
  const sizeOf = async (url: string) => {
    const { width, height, pages } = await sharp(publicFile(url), { animated: true }).metadata();
    return { width, height: pages && pages > 1 ? height / pages : height, pages: pages ?? 1 };
  };

  it('fit thumbnail and large within their boxes, and crop hero to 1920 x 530', async () => {
    const media = (await upload(await solid(2400, 1200), 'wide.png')).body.data;
    expect(await sizeOf(media.urls.thumbnail)).toMatchObject({ width: 400, height: 200 });
    expect(await sizeOf(media.urls.large)).toMatchObject({ width: 1600, height: 800 });
    expect(await sizeOf(media.urls.hero)).toMatchObject({ width: 1920, height: 530 });
  });

  it('never enlarge thumbnail or large', async () => {
    const media = (await upload(png, 'small.png')).body.data;
    expect(await sizeOf(media.urls.thumbnail)).toMatchObject({ width: 64, height: 32 });
    expect(await sizeOf(media.urls.large)).toMatchObject({ width: 64, height: 32 });
    expect(await sizeOf(media.urls.hero)).toMatchObject({ width: 1920, height: 530 });
  });

  it('turn a photo upright first', async () => {
    // Stored 40 x 20, shown rotated to 20 x 40
    const photo = await sharp({ create: { width: 40, height: 20, channels: 3, background: 'red' } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const media = (await upload(photo, 'phone.jpg')).body.data;
    expect(media.dimensions).toEqual({ width: 20, height: 40 });
    expect(await sizeOf(media.urls.thumbnail)).toMatchObject({ width: 20, height: 40 });
  });

  it('drop metadata from every size', async () => {
    const photo = await sharp({ create: { width: 40, height: 20, channels: 3, background: 'red' } })
      .jpeg()
      .withExif({ IFD0: { Copyright: 'Someone', Artist: 'Someone' } })
      .toBuffer();
    expect((await sharp(photo).metadata()).exif).toBeDefined();
    const media = (await upload(photo, 'exif.jpg')).body.data;
    for (const size of ['thumbnail', 'large', 'hero']) {
      const metadata = await sharp(publicFile(media.urls[size])).metadata();
      expect(metadata.exif).toBeUndefined();
      expect(metadata.icc).toBeUndefined();
    }
  });

  it('keep an animated GIF animated in thumbnail and large, with hero from the first frame', async () => {
    const frames = await Promise.all(['red', 'green', 'blue'].map((color) =>
      sharp({ create: { width: 30, height: 20, channels: 3, background: color } }).png().toBuffer()
    ));
    const gif = await sharp(frames, { join: { animated: true } }).gif().toBuffer();
    expect((await sharp(gif).metadata()).pages).toBe(3);
    const media = (await upload(gif, 'blink.gif')).body.data;
    expect(media).toMatchObject({ mimetype: 'image/gif', dimensions: { width: 30, height: 20 } });
    expect(await sizeOf(media.urls.thumbnail)).toEqual({ width: 30, height: 20, pages: 3 });
    expect(await sizeOf(media.urls.large)).toEqual({ width: 30, height: 20, pages: 3 });
    expect(await sizeOf(media.urls.hero)).toEqual({ width: 1920, height: 530, pages: 1 });
  });
});

describe('edits', () => {
  let image: { id: string };
  let pdf: { id: string };

  beforeAll(async () => {
    image = (await upload(png, 'edit.png')).body.data;
    pdf = (await upload(PDF, 'edit.pdf')).body.data;
  });

  it('change title, alt, tags and credit', async () => {
    const res = await send('patch', `/media/${image.id}`, admin, {
      title: '  A Forest  ',
      alt: 'Tall trees at dusk',
      tags: [' Forest ', 'forest', 'Night'],
      credit: { name: 'Ann Artist', link: 'https://example.com/ann' }
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      title: 'A Forest',
      alt: 'Tall trees at dusk',
      tags: ['Forest', 'Night'],
      credit: { name: 'Ann Artist', link: 'https://example.com/ann' }
    });
  });

  it('remove the credit with null', async () => {
    const res = await send('patch', `/media/${image.id}`, admin, { credit: null });
    expect(res.status).toBe(200);
    expect(res.body.data.credit).toBeUndefined();
  });

  it('refuse a link that is not http or https, alt on a PDF, other fields, and too many tags', async () => {
    const refused = [
      [image, { credit: { name: 'X', link: 'javascript:alert(1)' } }, 'credit.link'],
      [image, { credit: { name: 'X', link: 'ftp://example.com/a' } }, 'credit.link'],
      [image, { credit: { link: 'https://example.com' } }, 'credit.name'],
      [pdf, { alt: 'A sheet' }, 'alt'],
      [image, { filename: 'x.png' }, 'filename'],
      [image, { title: '   ' }, 'title'],
      [image, { tags: Array.from({ length: 21 }, (_, index) => `tag ${index}`) }, 'tags']
    ] as const;
    for (const [media, body, field] of refused) {
      const res = await send('patch', `/media/${media.id}`, admin, body);
      expect(res.status).toBe(400);
      expect(res.body.errors.map((error: { field: string }) => error.field)).toContain(field);
    }
  });

  it('accept 20 tags', async () => {
    const tags = Array.from({ length: 20 }, (_, index) => `many ${index}`);
    expect((await send('patch', `/media/${pdf.id}`, admin, { tags })).body.data.tags).toEqual(tags);
    await send('patch', `/media/${pdf.id}`, admin, { tags: [] });
  });

  it("spell a tag as the system already does, whatever its capitals", async () => {
    const other = (await upload(png, 'other.png')).body.data;
    const res = await send('patch', `/media/${other.id}`, admin, { tags: ['FOREST', 'Day'] });
    expect(res.body.data.tags).toEqual(['Forest', 'Day']);
    // Another system keeps its own spelling
    const elsewhere = (await upload(png, 'elsewhere.png', b.id)).body.data;
    expect((await send('patch', `/media/${elsewhere.id}`, admin, { tags: ['forest'] })).body.data.tags).toEqual(['forest']);
  });

  it('list the tags a system uses', async () => {
    const res = await send('get', `/media/tags?systemId=${a.id}`, admin);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual(['Day', 'Forest', 'Night']);
    expect((await send('get', `/media/tags?systemId=${b.id}`, admin)).body.data).toEqual(['forest']);
  });

  it('are for admins only', async () => {
    expect((await send('patch', `/media/${image.id}`, user, { title: 'x' })).status).toBe(403);
    expect((await send('get', `/media?systemId=${a.id}`, user)).status).toBe(403);
    expect((await send('get', `/media/tags?systemId=${a.id}`, null)).status).toBe(401);
  });
});

describe('lists', () => {
  let c: TestSystem;
  const titles = (res: { body: { data: Array<{ title: string }> } }) => res.body.data.map((media) => media.title);

  beforeAll(async () => {
    c = await createSystem(admin, 'Media Lists');
    for (const [name, content, changes] of [
      ['gamma.png', png, { tags: ['Maps'], alt: 'A harbor map' }],
      ['Alpha.png', png, { tags: ['Portraits'], credit: { name: 'Jo Painter' } }],
      ['beta.pdf', PDF, { tags: ['maps', 'Sheets'] }],
      ['delta.pdf', PDF, {}]
    ] as const) {
      const media = (await sendFile('/media', admin, { field: 'file', content, filename: name }, { system: c.id })).body.data;
      await send('patch', `/media/${media.id}`, admin, changes);
    }
  });

  const list = (query: string) => send('get', `/media?systemId=${c.id}${query}`, admin);

  it('need a system id', async () => {
    expect((await send('get', '/media', admin)).status).toBe(400);
    expect((await send('get', '/media?systemId=nope', admin)).status).toBe(400);
  });

  it("show only the system's own files, newest first", async () => {
    expect(titles(await list(''))).toEqual(['delta', 'beta', 'Alpha', 'gamma']);
  });

  it('filter by type and by tags (any of them, any capitals)', async () => {
    expect(titles(await list('&type=pdf'))).toEqual(['delta', 'beta']);
    expect(titles(await list('&tags=MAPS'))).toEqual(['beta', 'gamma']);
    expect(titles(await list('&tags=portraits,sheets'))).toEqual(['beta', 'Alpha']);
    expect((await list('&type=video')).status).toBe(400);
  });

  it('search the title, file name, alt text, tags and credit name', async () => {
    expect(titles(await list('&search=alp'))).toEqual(['Alpha']);
    expect(titles(await list('&search=delta.pdf'))).toEqual(['delta']);
    expect(titles(await list('&search=harbor'))).toEqual(['gamma']);
    expect(titles(await list('&search=sheets'))).toEqual(['beta']);
    expect(titles(await list('&search=painter'))).toEqual(['Alpha']);
  });

  it('sort by title, whatever the capitals', async () => {
    expect(titles(await list('&sort=title'))).toEqual(['Alpha', 'beta', 'delta', 'gamma']);
    expect(titles(await list('&sort=-title'))).toEqual(['gamma', 'delta', 'beta', 'Alpha']);
    expect((await list('&sort=fileSize')).status).toBe(400);
  });

  it('page', async () => {
    const res = await list('&sort=title&limit=3&page=2');
    expect(res.body).toMatchObject({ results: 1, total: 4, page: 2, pages: 2 });
    expect(titles(res)).toEqual(['gamma']);
  });
});

describe('entries', () => {
  let image: { id: string; title: string };
  let pdf: { id: string };
  let bImage: { id: string };

  beforeAll(async () => {
    image = (await upload(png, 'Ranger Art.png')).body.data;
    pdf = (await upload(PDF, 'Ranger Sheet.pdf')).body.data;
    bImage = (await upload(png, 'b.png', b.id)).body.data;
  });

  it("accept the system's own media library images and PDFs", async () => {
    const res = await send('post', `/systems/${a.slug}/roles`, admin, {
      name: 'Ranger',
      hitDie: 10,
      images: [{ imageId: image.id, orderby: 0 }],
      backgroundImageId: image.id,
      characterSheets: [{ name: 'Sheet', mediaId: pdf.id, orderby: 0 }]
    });
    expect(res.status).toBe(201);
    expect(res.body.data.characterSheets[0]).toMatchObject({ name: 'Sheet', mediaId: pdf.id });
    const sub = await send('post', `/systems/${a.slug}/roles/ranger/subroles`, admin, {
      name: 'Hunter',
      characterSheets: [{ name: 'Hunter Sheet', mediaId: pdf.id, orderby: 0 }]
    });
    expect(sub.status).toBe(201);
  });

  it("refuse another system's files, a PDF in an image field and an image as a character sheet", async () => {
    const role = (body: object) => send('post', `/systems/${a.slug}/roles`, admin, { name: 'Bard', hitDie: 8, ...body });
    expect((await role({ images: [{ imageId: bImage.id, orderby: 0 }] })).body.message).toMatch(/No image with id/);
    expect((await role({ backgroundImageId: pdf.id })).body.message).toMatch(/is a PDF/);
    expect((await role({ characterSheets: [{ name: 'S', mediaId: image.id, orderby: 0 }] })).body.message).toMatch(/is an image/);
    expect((await role({ characterSheets: [{ name: 'S', mediaId: bImage.id, orderby: 0 }] })).status).toBe(400);
    // A sheet needs a PDF
    expect((await role({ characterSheets: [{ name: 'S', orderby: 0 }] })).status).toBe(400);
  });

  it('keep only the mediaId of a sheet sent with both, as moved sheets are', async () => {
    const res = await send('post', `/systems/${a.slug}/roles`, admin, {
      name: 'Warlock',
      hitDie: 8,
      characterSheets: [{ name: 'Moved', mediaId: pdf.id, fileId: 'old-name.pdf', orderby: 0 }]
    });
    expect(res.status).toBe(201);
    expect(res.body.data.characterSheets[0]).toMatchObject({ name: 'Moved', mediaId: pdf.id });
    expect(res.body.data.characterSheets[0].fileId).toBeUndefined();
    await send('delete', `/systems/${a.slug}/roles/warlock`, admin);
  });

  it('save a record whose stored sheets have both ids', async () => {
    const mongoose = require('mongoose');
    await send('post', `/systems/${a.slug}/roles`, admin, { name: 'Druid', hitDie: 8, characterSheets: [{ name: 'S', mediaId: pdf.id, orderby: 0 }] });
    // As moveMediaLibrary leaves them: the old fileId beside the new mediaId
    await mongoose.connection.collection('roles').updateOne({ slug: 'druid' }, { $set: { 'characterSheets.0.fileId': 'old-name.pdf' } });
    expect((await send('patch', `/systems/${a.slug}/roles/druid`, admin, { name: 'Druid' })).status).toBe(200);
    await send('delete', `/systems/${a.slug}/roles/druid`, admin);
  });

  it('still accept old library PDFs by file name', async () => {
    const old = (await sendFile('/pdfs/upload', admin, { field: 'pdf', content: PDF, filename: 'old.pdf' }, { system: a.id })).body.data;
    const res = await send('post', `/systems/${a.slug}/backgrounds`, admin, {
      name: 'Sage',
      characterSheets: [{ name: 'Old', fileId: old.filename, orderby: 0 }]
    });
    expect(res.status).toBe(201);
    expect(res.body.data.characterSheets[0]).toMatchObject({ fileId: old.filename });
  });

  it('show where a file is used, with what links need', async () => {
    const res = await send('get', `/media/${image.id}`, admin);
    expect(res.body.data.usedIn).toEqual([
      { type: 'role', id: expect.any(String), name: 'Ranger', slug: 'ranger', field: 'gallery' },
      { type: 'role', id: expect.any(String), name: 'Ranger', slug: 'ranger', field: 'backgroundImage' }
    ]);
    const sheets = (await send('get', `/media/${pdf.id}`, admin)).body.data.usedIn;
    expect(sheets).toEqual([
      { type: 'role', id: expect.any(String), name: 'Ranger', slug: 'ranger', field: 'characterSheets' },
      { type: 'subrole', id: expect.any(String), name: 'Hunter', slug: 'hunter', field: 'characterSheets', roleSlug: 'ranger' }
    ]);
    expect((await send('get', `/media/${bImage.id}`, admin)).body.data.usedIn).toEqual([]);
  });

  it('refuse to delete a file in use, naming the entries', async () => {
    const res = await send('delete', `/media/${image.id}`, admin);
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('"Ranger Art" can\'t be deleted: it is used by roles (gallery): Ranger; roles (background image): Ranger');
    const sheet = await send('delete', `/media/${pdf.id}`, admin);
    expect(sheet.body.message).toMatch(/roles \(character sheets\): Ranger; subroles \(character sheets\): Hunter/);
  });

  it('delete an unused file: the record, then its files', async () => {
    const media = (await upload(png, 'unused.png')).body.data;
    const folder = `systems/${a.id}/media/${media.id}`;
    expect(filesUnder(path.join(publicDir(), folder))).toHaveLength(3);
    expect(filesUnder(path.join(privateDir(), folder))).toHaveLength(1);
    expect((await send('delete', `/media/${media.id}`, admin)).status).toBe(204);
    expect(await Media.exists({ _id: media.id })).toBeNull();
    expect(filesUnder(path.join(publicDir(), folder))).toHaveLength(0);
    expect(filesUnder(path.join(privateDir(), folder))).toHaveLength(0);
    expect((await send('get', `/media/${media.id}`, admin)).status).toBe(404);
  });
});

describe('deleting a system', () => {
  it('deletes its media records and then their files', async () => {
    const doomed = await createSystem(admin, 'Media Doomed');
    const image = (await upload(png, 'doomed.png', doomed.id)).body.data;
    await upload(PDF, 'doomed.pdf', doomed.id);
    await send('patch', `/systems/${doomed.slug}`, admin, { backgroundImageId: image.id });
    const folder = `systems/${doomed.id}`;
    expect(filesUnder(path.join(publicDir(), folder))).toHaveLength(4);
    expect(filesUnder(path.join(privateDir(), folder))).toHaveLength(1);

    expect((await send('delete', `/systems/${doomed.slug}`, admin)).status).toBe(204);
    expect(await Media.countDocuments({ system: doomed.id })).toBe(0);
    expect(filesUnder(path.join(publicDir(), folder))).toHaveLength(0);
    expect(filesUnder(path.join(privateDir(), folder))).toHaveLength(0);
    // Other systems keep theirs
    expect(await Media.countDocuments({ system: a.id })).toBeGreaterThan(0);
  });
});
