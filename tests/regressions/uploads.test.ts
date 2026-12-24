// First: uploads go to a temporary public/ folder, not the repository's
import { tempWorkingDir } from '../setup/tempWorkingDir';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { createAdmin, createSystem, createUser, getPath, send, sendFile, TestSystem, TestUser } from '../helpers';

/** Prompt 1: safe uploads and correct image records */

const mediaDir = () => path.join(tempWorkingDir, 'public/img/media');
const mediaFiles = () => (fs.existsSync(mediaDir()) ? fs.readdirSync(mediaDir()) : []);

let admin: TestUser;
let user: TestUser;
let a: TestSystem;
let b: TestSystem;
let png: Buffer;

const uploadImage = (content: Buffer, filename: string, system = a.id, as: TestUser | null = admin, contentType = 'image/png') =>
  sendFile('/images', as, { field: 'image', content, filename, contentType }, { system, alt: 'x' });

beforeAll(async () => {
  admin = await createAdmin();
  user = await createUser();
  a = await createSystem(admin, 'Uploads A');
  b = await createSystem(admin, 'Uploads B');
  png = await sharp({ create: { width: 64, height: 32, channels: 3, background: 'blue' } }).png().toBuffer();
});

describe('image uploads', () => {
  it('refuse an HTML file renamed to .png, writing nothing', async () => {
    const res = await uploadImage(Buffer.from('<html><script>alert(1)</script></html>'), 'evil.png');
    expect(res.status).toBe(400);
    expect(mediaFiles()).toEqual([]);
  });

  it('refuse SVG', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><script>alert(1)</script></svg>');
    const res = await uploadImage(svg, 'icon.svg', a.id, admin, 'image/svg+xml');
    expect(res.status).toBe(400);
    expect(mediaFiles()).toEqual([]);
  });

  it('take the extension, type and size from the content', async () => {
    const res = await uploadImage(png, 'Real Image.html', a.id, admin, 'text/html');
    expect(res.status).toBe(201);
    const image = res.body.data;
    expect(image.filename).toMatch(/^real-image-.*\.png$/);
    expect(image.mimetype).toBe('image/png');
    expect(image.dimensions).toEqual({ width: 64, height: 32 });
    // The original and its three resized versions
    expect(mediaFiles().filter((file) => file.startsWith(path.basename(image.filename, '.png')))).toHaveLength(4);
  });

  it('store the size as displayed, after EXIF rotation', async () => {
    const rotated = await sharp({ create: { width: 40, height: 20, channels: 3, background: 'red' } })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const res = await uploadImage(rotated, 'phone.jpg', a.id, admin, 'image/jpeg');
    expect(res.body.data.dimensions).toEqual({ width: 20, height: 40 });
  });

  it('are refused for normal users (403) and when signed out (401)', async () => {
    expect((await uploadImage(png, 'x.png', a.id, user)).status).toBe(403);
    expect((await uploadImage(png, 'x.png', a.id, null)).status).toBe(401);
  });

  it('need a real system: 404 and no file left behind', async () => {
    const before = mediaFiles().length;
    const res = await uploadImage(png, 'x.png', '64b000000000000000000000');
    expect(res.status).toBe(404);
    expect(mediaFiles()).toHaveLength(before);
  });

  it('are served with nosniff', async () => {
    const image = (await uploadImage(png, 'served.png')).body.data;
    const res = await getPath(`/public/img/media/${image.filename}`);
    expect(res.status).toBe(200);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-type']).toBe('image/png');
  });
});

describe('PDF uploads', () => {
  const uploadPdf = (content: Buffer, filename: string) =>
    sendFile('/pdfs/upload', admin, { field: 'pdf', content, filename, contentType: 'application/pdf' }, { system: a.id });

  it('refuse content that is not a PDF', async () => {
    expect((await uploadPdf(Buffer.from('<html></html>'), 'sheet.pdf')).status).toBe(400);
  });

  it('always save as .pdf', async () => {
    const res = await uploadPdf(Buffer.from('%PDF-1.4\n%%EOF'), 'Sheet.exe');
    expect(res.status).toBe(201);
    expect(res.body.data.filename).toMatch(/\.pdf$/);
  });
});

describe('image references', () => {
  it("are refused when the image is another system's or doesn't exist", async () => {
    const bImage = (await uploadImage(png, 'b.png', b.id)).body.data;
    const role = (images: unknown) => send('post', `/systems/${a.slug}/roles`, admin, { name: 'Fighter', hitDie: 10, images });
    expect((await role([{ imageId: bImage.id, orderby: 0 }])).status).toBe(400);
    expect((await role([{ imageId: '64b000000000000000000000', orderby: 0 }])).status).toBe(400);
    const own = (await uploadImage(png, 'a.png')).body.data;
    expect((await role([{ imageId: own.id, orderby: 0 }])).status).toBe(201);
  });

  it('keep an image in use from being deleted, naming its users', async () => {
    const image = (await uploadImage(png, 'used.png')).body.data;
    await send('post', `/systems/${a.slug}/roles`, admin, { name: 'Ranger', hitDie: 10, images: [{ imageId: image.id, orderby: 0 }] });
    const res = await send('delete', `/images/${image.id}`, admin);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/roles \(gallery\): Ranger/);
  });
});
