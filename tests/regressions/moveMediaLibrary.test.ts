// First: a temporary working directory (the script reads public/ from it)
import { tempWorkingDir } from '../setup/tempWorkingDir';
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { testDatabaseUri } from '../setup/database';
import { createAdmin, createSystem, send, sendFile, TestSystem, TestUser } from '../helpers';

const Image = require('../../models/imageModel');
const Pdf = require('../../models/pdfModel');
const Media = require('../../models/mediaModel');

/**
 * scripts/moveMediaLibrary.js, run as the user runs it, against this test
 * file's database and folders. It loads the compiled code: `npm test`
 * builds first.
 */

const API_DIR = path.resolve(__dirname, '../..');
const imageDir = path.join(tempWorkingDir, 'public/img/media');
const pdfDir = path.join(tempWorkingDir, 'public/pdf/library');
const mediaDir = path.join(tempWorkingDir, 'public/media');

const runScript = (apply = false): string => {
  const result = spawnSync('node', [path.join(API_DIR, 'scripts/moveMediaLibrary.js'), ...(apply ? ['--apply'] : [])], {
    cwd: tempWorkingDir,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DATABASE: testDatabaseUri() }
  });
  if (result.status !== 0) throw new Error(`moveMediaLibrary failed: ${result.stderr}${result.stdout}`);
  return result.stdout;
};

let admin: TestUser;
let system: TestSystem;
let png: Buffer;

// An old image record and its file (none for a missing one)
const oldImage = async (filename: string, fields: Record<string, unknown>, content: Buffer | null = png) => {
  if (content) fs.writeFileSync(path.join(imageDir, filename), content);
  return Image.create({
    filename,
    originalName: filename,
    alt: filename,
    fileSize: content?.length ?? 1,
    mimetype: 'image/png',
    dimensions: { width: 64, height: 32 },
    system: system.id,
    ...fields
  });
};

const media = (id: unknown) => Media.findById(id).lean();

beforeAll(async () => {
  admin = await createAdmin();
  system = await createSystem(admin, 'Moving');
  png = await sharp({ create: { width: 64, height: 32, channels: 3, background: 'green' } }).png().toBuffer();
  fs.mkdirSync(imageDir, { recursive: true });
  fs.mkdirSync(pdfDir, { recursive: true });
  // A role whose name an older client used as alt text ("Fighter image")
  await send('post', `/systems/${system.slug}/roles`, admin, { name: 'Fighter', hitDie: 10 });
});

describe('moveMediaLibrary', () => {
  let written: { id: string };
  let automatic: Array<{ id: string }>;
  let missing: { id: string };
  let broken: { id: string };
  let sheetPdf: { id: string; filename: string };
  const uploadedAt = new Date('2025-03-04T05:06:07Z');

  beforeAll(async () => {
    written = await oldImage('elf-archer-1.png', {
      originalName: 'Elf Archer.png',
      alt: '  A tall elf drawing a bow  ',
      description: 'Someone wrote this',
      tags: [' Elves ', 'elves', 'Art'],
      uploadedAt
    });
    automatic = [
      await oldImage('a-1.png', { originalName: 'Dwarf.png', alt: 'race image', description: 'Image for race' }),
      await oldImage('b-1.png', { originalName: 'Big.png', alt: 'Power System image' }),
      await oldImage('c-1.png', { originalName: 'Fighter Art.png', alt: 'Fighter image', description: 'Image for Fighter' }),
      await oldImage('d-1.png', { originalName: 'Rogue.png', alt: 'Role image' }),
      await oldImage('e-1.png', { originalName: 'Map of Town.png', alt: 'Map of Town.png' }),
      await oldImage('f-1.png', { originalName: 'Map of City.png', alt: 'Map of City' }),
      await oldImage('g-1.png', { originalName: 'Rename.png', alt: 'g-1.png' })
    ];
    missing = await oldImage('missing-1.png', { originalName: 'Lost.png' }, null);
    broken = await oldImage('broken-1.png', { originalName: 'Broken.png' }, Buffer.from('not an image'));

    // An old PDF, used by a race's character sheet
    fs.writeFileSync(path.join(pdfDir, 'sheet-1.pdf'), '%PDF-1.4\n%%EOF');
    sheetPdf = (await sendFile('/pdfs/upload', admin, { field: 'pdf', content: fs.readFileSync(path.join(pdfDir, 'sheet-1.pdf')), filename: 'Elf Sheet.pdf' }, { system: system.id })).body.data;
    await send('post', `/systems/${system.slug}/races`, admin, {
      name: 'Elf',
      images: [{ imageId: written.id, orderby: 0 }],
      characterSheets: [{ name: 'Elf Sheet', fileId: sheetPdf.filename, orderby: 0 }]
    });
  });

  it('only reports without --apply', async () => {
    const out = runScript();
    expect(out).toMatch(/Dry run/);
    expect(out).toMatch(/image elf-archer-1\.png .* -> "Elf Archer", alt "A tall elf drawing a bow", tags Elves, Art/);
    expect(out).toMatch(/Race "Elf", sheet "Elf Sheet" -> /);
    expect(out).toMatch(/8 image\(s\) and 1 PDF\(s\) to move; 0 already moved; 1 character sheet\(s\) to link; 2 problem\(s\) listed/);
    expect(await Media.countDocuments()).toBe(0);
    expect(fs.existsSync(mediaDir)).toBe(false);
  });

  it('moves each old record to a media record with the same id, listing missing and unreadable files', async () => {
    const out = runScript(true);
    expect(out).toMatch(/image missing-1\.png \(.*\): missing file/);
    expect(out).toMatch(/image broken-1\.png \(.*\): Not an accepted image/);
    expect(out).toMatch(/8 image\(s\) and 1 PDF\(s\) moved; 0 already moved; 1 character sheet\(s\) linked; 2 problem\(s\) listed/);

    const moved = await media(written.id);
    expect(moved).toMatchObject({
      type: 'image',
      title: 'Elf Archer',
      originalName: 'Elf Archer.png',
      alt: 'A tall elf drawing a bow',
      tags: ['Elves', 'Art'],
      uploadedAt,
      dimensions: { width: 64, height: 32 }
    });
    expect(moved).not.toHaveProperty('description');
    // New sizes in the media library; the untouched original kept private
    for (const size of ['thumbnail', 'large', 'hero']) expect(fs.existsSync(path.join(mediaDir, moved.storageKeys[size]))).toBe(true);
    expect(fs.readFileSync(path.join(tempWorkingDir, 'private/media', moved.storageKeys.original)).equals(png)).toBe(true);

    expect(await Media.exists({ _id: missing.id })).toBeNull();
    expect(await Media.exists({ _id: broken.id })).toBeNull();
    expect((await media(sheetPdf.id))).toMatchObject({ type: 'pdf', title: 'Elf Sheet' });
  });

  it('drops the old automatic alt text and keeps what someone wrote', async () => {
    for (const record of automatic) expect((await media(record.id)).alt).toBe('');
    expect((await media(written.id)).alt).toBe('A tall elf drawing a bow');
  });

  it('links character sheets and keeps their fileId, and entries keep their images', async () => {
    const elf = (await send('get', `/systems/${system.slug}/races/elf`)).body.data;
    expect(elf.characterSheets[0]).toMatchObject({ fileId: sheetPdf.filename, mediaId: sheetPdf.id, file: { id: sheetPdf.id, title: 'Elf Sheet' } });
    expect(elf.images[0]).toMatchObject({ imageId: written.id, image: { id: written.id, alt: 'A tall elf drawing a bow' } });
  });

  it('never changes or deletes the old records and files', async () => {
    expect(await Image.countDocuments({ system: system.id })).toBe(10);
    expect(await Pdf.countDocuments({ system: system.id })).toBe(1);
    expect((await Image.findById(written.id).lean()).alt).toBe('  A tall elf drawing a bow  '.trim());
    expect(fs.existsSync(path.join(imageDir, 'elf-archer-1.png'))).toBe(true);
    expect(fs.existsSync(path.join(pdfDir, sheetPdf.filename))).toBe(true);
  });

  it('skips what has moved on a second run, and picks up new uploads', async () => {
    const before = await Media.countDocuments();
    const added = await oldImage('new-1.png', { originalName: 'New.png', alt: 'trait image' });
    const out = runScript(true);
    expect(out).toMatch(/1 image\(s\) and 0 PDF\(s\) moved; 9 already moved; 0 character sheet\(s\) linked; 2 problem\(s\) listed/);
    expect(await Media.countDocuments()).toBe(before + 1);
    expect(await media(added.id)).toMatchObject({ title: 'New', alt: '' });
    // A third run has nothing left to move
    expect(runScript()).toMatch(/0 image\(s\) and 0 PDF\(s\) to move; 10 already moved/);
  });

  it('is last in the migration runner', () => {
    const migrate = fs.readFileSync(path.join(API_DIR, 'scripts/migrate.js'), 'utf8');
    const entries = [...migrate.matchAll(/\['\d{4}-\d{2}-\d{2}', '(\w+)'\]/g)].map((match) => match[1]);
    expect(entries.at(-1)).toBe('moveMediaLibrary');
    expect(mongoose.connection.readyState).toBe(1);
  });
});
