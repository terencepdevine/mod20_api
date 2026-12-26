// First: uploads go to a temporary public/ folder, not the repository's
import { tempWorkingDir } from '../setup/tempWorkingDir';
import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { createAdmin, createSystem, send, sendFile, TestUser } from '../helpers';

const System = require('../../models/systemModel');
const SystemListItem = require('../../models/systemListItemModel');
const Ability = require('../../models/abilityModel');
const Language = require('../../models/languageModel');
const PowerSystem = require('../../models/powerSystemModel');
const Power = require('../../models/powerModel');
const Feature = require('../../models/featureModel');
const Subrole = require('../../models/subroleModel');
const Image = require('../../models/imageModel');

/**
 * Creating a system, and deleting one or anything with related records,
 * saves all or nothing: a failure part way leaves the data as it was, and
 * media files are only removed once the delete is saved.
 */

const mediaFile = (filename: string) => path.join(tempWorkingDir, 'public/img/media', filename);
const failure = () => new Error('Simulated database failure');

let admin: TestUser;

beforeAll(async () => {
  admin = await createAdmin();
  // The failures below are logged by the error handler
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('creating a system', () => {
  it('saves nothing when seeding fails part way', async () => {
    const counts = async () =>
      Promise.all([System, SystemListItem, Ability, Language, PowerSystem].map((Model) => Model.countDocuments()));
    const before = await counts();

    // The power system is seeded last, after the lists, abilities and languages
    jest.spyOn(PowerSystem, 'create').mockRejectedValueOnce(failure());
    const res = await send('post', '/systems', admin, { name: 'Half Filled' });

    expect(res.status).toBe(500);
    expect(await counts()).toEqual(before);
    expect(await System.exists({ name: 'Half Filled' })).toBeNull();
  });
});

describe('deleting', () => {
  it('a role keeps its subroles and features when a step fails', async () => {
    const system = await createSystem(admin, 'Role Delete');
    const at = (route: string) => `/systems/${system.slug}${route}`;
    expect((await send('post', at('/roles'), admin, { name: 'Fighter', hitDie: 10 })).status).toBe(201);
    expect((await send('post', at('/roles/fighter/features'), admin, { name: 'Second Wind', level: 1 })).status).toBe(201);
    expect((await send('post', at('/roles/fighter/subroles'), admin, { name: 'Champion' })).status).toBe(201);

    jest.spyOn(Subrole, 'deleteMany').mockRejectedValueOnce(failure());
    expect((await send('delete', at('/roles/fighter'), admin)).status).toBe(500);

    expect((await send('get', at('/roles/fighter'), admin)).status).toBe(200);
    expect((await send('get', at('/roles/fighter/subroles/champion'), admin)).status).toBe(200);
    expect(await Feature.countDocuments({ entityType: 'Role', name: 'Second Wind' })).toBe(1);

    // And when nothing fails, all of it goes
    expect((await send('delete', at('/roles/fighter'), admin)).status).toBe(204);
    expect(await Subrole.countDocuments({ system: system.id })).toBe(0);
    expect(await Feature.countDocuments({ system: system.id })).toBe(0);
  });

  it('a system keeps its data and media files when a step fails, and removes the files once deleted', async () => {
    const system = await createSystem(admin, 'System Delete');
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).png().toBuffer();
    const upload = await sendFile('/images', admin, { field: 'image', content: png, filename: 'map.png', contentType: 'image/png' }, {
      system: system.id,
      alt: 'Map'
    });
    expect(upload.status).toBe(201);
    const { filename } = await Image.findById(upload.body.data.id, 'filename');
    expect(fs.existsSync(mediaFile(filename))).toBe(true);

    // Powers are deleted after most of the system's data
    jest.spyOn(Power, 'deleteMany').mockRejectedValueOnce(failure());
    expect((await send('delete', `/systems/${system.slug}`, admin)).status).toBe(500);

    expect((await send('get', `/systems/${system.slug}`)).status).toBe(200);
    expect(await SystemListItem.countDocuments({ system: system.id })).toBeGreaterThan(0);
    expect(await Image.countDocuments({ system: system.id })).toBe(1);
    expect(fs.existsSync(mediaFile(filename))).toBe(true);

    expect((await send('delete', `/systems/${system.slug}`, admin)).status).toBe(204);
    expect(await SystemListItem.countDocuments({ system: system.id })).toBe(0);
    expect(await Image.countDocuments({ system: system.id })).toBe(0);
    expect(fs.existsSync(mediaFile(filename))).toBe(false);
  });
});
