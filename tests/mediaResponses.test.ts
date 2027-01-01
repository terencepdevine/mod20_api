// First: files go to temporary public/ and private/ folders, not the repository's
import './setup/tempWorkingDir';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { createAdmin, createSystem, send, sendFile, TestSystem, TestUser } from './helpers';

const Media = require('../models/mediaModel');

/** Media details in entry responses, beside the ids that point at them */

let admin: TestUser;
let system: TestSystem;
let image: { id: string; urls: Record<string, string> };
let other: { id: string };
let pdf: { id: string; url: string };
let oldImage: { id: string };

const upload = async (content: Buffer, filename: string) =>
  (await sendFile('/media', admin, { field: 'file', content, filename }, { system: system.id })).body.data;

const s = () => `/systems/${system.slug}`;

beforeAll(async () => {
  admin = await createAdmin();
  system = await createSystem(admin, 'Media Responses');
  const png = await sharp({ create: { width: 80, height: 40, channels: 3, background: 'navy' } }).png().toBuffer();
  image = await upload(png, 'Forest.png');
  await send('patch', `/media/${image.id}`, admin, { alt: 'A dark forest', credit: { name: 'Ann Artist', link: 'https://example.com' } });
  other = await upload(png, 'Other.png');
  pdf = await upload(Buffer.from('%PDF-1.4\n%%EOF'), 'Ranger Sheet.pdf');
  // An image still in the old library: entries may point at it, but it has no details yet
  oldImage = (await sendFile('/images', admin, { field: 'image', content: png, filename: 'old.png', contentType: 'image/png' }, { system: system.id })).body.data;
});

const expectedImage = () => ({
  id: image.id,
  alt: 'A dark forest',
  width: 80,
  height: 40,
  urls: image.urls,
  credit: { name: 'Ann Artist', link: 'https://example.com' }
});

describe('single records', () => {
  beforeAll(async () => {
    const res = await send('post', `${s()}/roles`, admin, {
      name: 'Ranger',
      hitDie: 10,
      images: [
        { imageId: image.id, orderby: 0 },
        { imageId: oldImage.id, orderby: 1 }
      ],
      backgroundImageId: other.id,
      characterSheets: [{ name: 'Sheet', mediaId: pdf.id, orderby: 0 }]
    });
    expect(res.status).toBe(201);
  });

  it('carry each gallery image, the background image and each character sheet file', async () => {
    const role = (await send('get', `${s()}/roles/ranger`)).body.data;
    expect(role.images[0]).toEqual({ id: expect.any(String), imageId: image.id, orderby: 0, image: expectedImage() });
    expect(role.backgroundImageId).toBe(other.id);
    expect(role.backgroundImage).toMatchObject({ id: other.id, alt: '', width: 80, height: 40 });
    expect(role.backgroundImage.credit).toBeUndefined();
    expect(role.characterSheets[0]).toMatchObject({
      name: 'Sheet',
      mediaId: pdf.id,
      file: { id: pdf.id, title: 'Ranger Sheet', url: pdf.url, fileSize: 14 }
    });
  });

  it('leave a detail out when its media record is missing, without failing', async () => {
    const role = (await send('get', `${s()}/roles/ranger`)).body.data;
    // The old library's image has no media record yet
    expect(role.images[1]).toEqual({ id: expect.any(String), imageId: oldImage.id, orderby: 1 });
    // A media record gone from the database
    const gone = await upload(await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).png().toBuffer(), 'gone.png');
    await send('post', `${s()}/backgrounds`, admin, { name: 'Sage', backgroundImageId: gone.id });
    await Media.deleteOne({ _id: gone.id });
    const res = await send('get', `${s()}/backgrounds/sage`);
    expect(res.status).toBe(200);
    expect(res.body.data.backgroundImageId).toBe(gone.id);
    expect(res.body.data.backgroundImage).toBeUndefined();
  });

  it("carry a subrace's parent race images", async () => {
    await send('post', `${s()}/races`, admin, { name: 'Elf', images: [{ imageId: image.id, orderby: 0 }], backgroundImageId: other.id });
    const elf = (await send('get', `${s()}/races/elf`)).body.data;
    expect(elf.images[0].image).toEqual(expectedImage());
    await send('post', `${s()}/races`, admin, { name: 'Wood Elf', parentRace: elf.id });
    const sub = (await send('get', `${s()}/races/wood-elf`)).body.data;
    expect(sub.images).toEqual([]);
    expect(sub.parentRace).toMatchObject({
      id: elf.id,
      name: 'Elf',
      slug: 'elf',
      images: [{ id: expect.any(String), imageId: image.id, orderby: 0, image: expectedImage() }],
      backgroundImageId: other.id,
      backgroundImage: { id: other.id }
    });
  });

  it("carry a system's background, thumbnail and featured images", async () => {
    await send('patch', s(), admin, {
      backgroundImageId: image.id,
      introduction: { thumbnailImageId: other.id, featuredImageId: image.id }
    });
    const res = (await send('get', s())).body.data;
    expect(res.backgroundImage).toEqual(expectedImage());
    expect(res.introduction.thumbnailImage).toMatchObject({ id: other.id });
    expect(res.introduction.featuredImage).toEqual(expectedImage());
    const intro = (await send('get', `${s()}/introduction`)).body.data;
    expect(intro.introduction.thumbnailImage).toMatchObject({ id: other.id });
  });

  it("carry what the page header needs in a system's navigation", async () => {
    const nav = (await send('get', `${s()}/navigation`)).body.data;
    expect(nav).toMatchObject({
      backgroundImageId: image.id,
      backgroundImage: expectedImage(),
      thumbnailImageId: other.id,
      thumbnailImage: { id: other.id }
    });
  });
});

describe('lists', () => {
  it('carry image beside imageId in summaries', async () => {
    const roles = (await send('get', `${s()}/roles`)).body.data;
    expect(roles.find((role: { name: string }) => role.name === 'Ranger')).toMatchObject({ imageId: image.id, image: expectedImage() });
    const systems = (await send('get', '/systems')).body.data;
    expect(systems.find((entry: { id: string }) => entry.id === system.id)).toMatchObject({ thumbnailImageId: other.id, thumbnailImage: { id: other.id } });
  });

  it('load all media for a response in one query', async () => {
    for (const [index, name] of ['Bard', 'Cleric', 'Druid', 'Monk'].entries()) {
      await send('post', `${s()}/roles`, admin, { name, hitDie: 8, images: [{ imageId: index % 2 ? image.id : other.id, orderby: 0 }] });
    }
    const queries: string[] = [];
    const listen = (collection: string, method: string) => {
      if (collection === 'media') queries.push(method);
    };
    mongoose.set('debug', listen);
    try {
      const roles = (await send('get', `${s()}/roles`)).body.data;
      expect(roles.filter((role: { image?: unknown }) => role.image)).toHaveLength(5);
    } finally {
      mongoose.set('debug', false);
    }
    expect(queries).toEqual(['find']);
  });

  it('make no media query when nothing points at media', async () => {
    const queries: string[] = [];
    mongoose.set('debug', (collection: string, method: string) => collection === 'media' && queries.push(method));
    try {
      expect((await send('get', `${s()}/traits`)).status).toBe(200);
    } finally {
      mongoose.set('debug', false);
    }
    expect(queries).toEqual([]);
  });
});

describe('saves', () => {
  it('ignore the details when a client sends them back', async () => {
    const role = (await send('get', `${s()}/roles/ranger`)).body.data;
    const res = await send('patch', `${s()}/roles/ranger`, admin, {
      images: role.images,
      backgroundImageId: role.backgroundImageId,
      backgroundImage: role.backgroundImage,
      characterSheets: role.characterSheets
    });
    expect(res.status).toBe(200);
    const stored = await mongoose.connection.collection('roles').findOne({ slug: 'ranger', system: new mongoose.Types.ObjectId(system.id) });
    expect(stored).not.toHaveProperty('backgroundImage');
    expect(stored?.images.map((entry: object) => Object.keys(entry).sort())).toEqual([
      ['_id', 'imageId', 'orderby'],
      ['_id', 'imageId', 'orderby']
    ]);
    expect(Object.keys(stored?.characterSheets[0]).sort()).toEqual(['_id', 'mediaId', 'name', 'orderby']);

    const sys = (await send('get', s())).body.data;
    const saved = await send('patch', s(), admin, { backgroundImageId: sys.backgroundImageId, backgroundImage: sys.backgroundImage, introduction: sys.introduction });
    expect(saved.status).toBe(200);
    const storedSystem = await mongoose.connection.collection('systems').findOne({ _id: new mongoose.Types.ObjectId(system.id) });
    expect(storedSystem).not.toHaveProperty('backgroundImage');
    expect(storedSystem?.introduction).not.toHaveProperty('thumbnailImage');
    expect(storedSystem?.introduction).not.toHaveProperty('featuredImage');
  });
});
