// First: a temporary working directory (fixImageRecords reads public/ from it)
import { tempWorkingDir } from '../setup/tempWorkingDir';
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { testDatabaseUri } from '../setup/database';
import { createAdmin, createSystem, send, TestSystem } from '../helpers';

/**
 * The repair scripts, and the server's start-up check, run
 * as the user runs them, against this test file's in-memory database. They
 * load the compiled code: `npm test` builds first.
 */

const API_DIR = path.resolve(__dirname, '../..');
const DIST = path.join(API_DIR, 'dist/mod20_api');

// Runs a script with only the settings it needs: never config.env
const runScript = (script: string, apply = false) => {
  const result = spawnSync('node', [path.join(API_DIR, 'scripts', script), ...(apply ? ['--apply'] : [])], {
    cwd: tempWorkingDir,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, DATABASE: testDatabaseUri() }
  });
  if (result.status !== 0) throw new Error(`${script} failed: ${result.stderr}`);
  return result.stdout;
};

let system: TestSystem;

beforeAll(async () => {
  if (!fs.existsSync(path.join(DIST, 'server.js'))) throw new Error('Build the API first (npm run build): the scripts load dist/');
  system = await createSystem(await createAdmin(), 'Scripts');
});

it('relinkLanguages adds languages missing from their system (prompt 3)', async () => {
  const Language = require('../../models/languageModel');
  const System = require('../../models/systemModel');
  const orphan = await Language.create({ name: 'Old Tongue', system: system.id, order: 99 });

  expect(runScript('relinkLanguages.js')).toMatch(/Scripts: Old Tongue[\s\S]*1 language\(s\) to add/);
  expect(await System.exists({ _id: system.id, 'gameplay.languages': orphan._id })).toBeNull();
  runScript('relinkLanguages.js', true);
  expect(await System.exists({ _id: system.id, 'gameplay.languages': orphan._id })).toBeTruthy();
});

it('migrateUserRoles moves old course roles to user (prompt 4)', async () => {
  const users = mongoose.connection.collection('users');
  const { insertedId } = await users.insertOne({ name: 'Old Guide', email: 'guide@example.test', role: 'lead-guide' });

  expect(runScript('migrateUserRoles.js')).toMatch(/Old Guide: "lead-guide" -> "user"[\s\S]*1 user\(s\) to move/);
  runScript('migrateUserRoles.js', true);
  expect((await users.findOne({ _id: insertedId }))?.role).toBe('user');
});

it('cleanRichText cleans stored rich text (prompt 2)', async () => {
  const traits = mongoose.connection.collection('traits');
  const { insertedId } = await traits.insertOne({
    name: 'Bad Trait',
    slug: 'bad-trait',
    system: new mongoose.Types.ObjectId(system.id),
    description: '<p>ok</p><script>alert(1)</script>'
  });

  expect(runScript('cleanRichText.js')).toMatch(/Trait "Bad Trait" description[\s\S]*1 field\(s\) in 1 record\(s\) to clean/);
  runScript('cleanRichText.js', true);
  expect((await traits.findOne({ _id: insertedId }))?.description).toBe('<p>ok</p>');
});

it('fixImageRecords corrects stored sizes and lists missing files (prompt 1)', async () => {
  const Image = require('../../models/imageModel');
  const mediaDir = path.join(tempWorkingDir, 'public/img/media');
  fs.mkdirSync(mediaDir, { recursive: true });
  fs.writeFileSync(
    path.join(mediaDir, 'real.png'),
    await sharp({ create: { width: 64, height: 32, channels: 3, background: 'blue' } }).png().toBuffer()
  );
  const record = { originalName: 'x', alt: 'x', fileSize: 1, mimetype: 'image/png', system: system.id };
  const real = await Image.create({ ...record, filename: 'real.png', dimensions: { width: 800, height: 600 } });
  await Image.create({ ...record, filename: 'missing.png', dimensions: { width: 800, height: 600 } });

  const dry = runScript('fixImageRecords.js');
  expect(dry).toMatch(/real\.png .*800 x 600 image\/png -> 64 x 32 image\/png/);
  expect(dry).toMatch(/missing file: missing\.png/);
  runScript('fixImageRecords.js', true);
  expect((await Image.findById(real._id).lean()).dimensions).toEqual({ width: 64, height: 32 });
  expect(fs.existsSync(path.join(mediaDir, 'real.png'))).toBe(true);
});

it('convertTraitUses turns old trait uses into a feature\'s uses', async () => {
  const races = mongoose.connection.collection('races');
  const traitId = new mongoose.Types.ObjectId();
  const otherId = new mongoose.Types.ObjectId();
  await mongoose.connection.collection('traits').insertOne({ _id: traitId, name: 'Breath Weapon', system: new mongoose.Types.ObjectId(system.id) });
  const { insertedId } = await races.insertOne({
    name: 'Old Dragonborn',
    system: new mongoose.Types.ObjectId(system.id),
    traits: [
      { trait: traitId, uses: { amount: 'proficiencyBonus', recharge: 'longRest' } },
      { trait: otherId, uses: { amount: 2, recharge: 'shortRest' } },
      { trait: new mongoose.Types.ObjectId() }
    ]
  });

  const dry = runScript('convertTraitUses.js');
  expect(dry).toMatch(/Old Dragonborn: Breath Weapon: "proficiencyBonus" -> \{"type":"proficiencyBonus"\}/);
  expect(dry).toMatch(/2 trait use\(s\) to convert/);
  expect((await races.findOne({ _id: insertedId }))?.traits[0].uses.amount).toBe('proficiencyBonus');

  runScript('convertTraitUses.js', true);
  const traits = (await races.findOne({ _id: insertedId }))?.traits;
  expect(traits.map((link: { uses?: unknown }) => link.uses)).toEqual([
    { amount: { type: 'proficiencyBonus' }, recharge: 'longRest' },
    { amount: { type: 'fixed', value: 2 }, recharge: 'shortRest' },
    undefined
  ]);
  expect(runScript('convertTraitUses.js')).toMatch(/0 trait use\(s\) to convert/);
});

it('convertPowerDetails converts shapes, unit plurals and powers, and lists second numbers to add', async () => {
  const id = () => new mongoose.Types.ObjectId();
  const systemId = id();
  const [sphere, cylinder, ring] = [id(), id(), id()];
  await mongoose.connection.collection('systemlistitems').insertMany([
    { _id: sphere, name: 'Sphere', kind: 'area-shapes', system: systemId, slug: 'sphere' },
    { _id: cylinder, name: 'Cylinder', kind: 'area-shapes', system: systemId, slug: 'cylinder' },
    { _id: ring, name: 'Ring', kind: 'area-shapes', system: systemId, slug: 'ring' }
  ]);
  await mongoose.connection.collection('systems').insertOne({
    _id: systemId,
    name: 'Old Units',
    gameplay: { units: { distance: { name: 'foot', abbreviation: 'ft' }, weight: { name: 'kilogram', abbreviation: 'kg' } } }
  });
  const powers = mongoose.connection.collection('powers');
  await powers.insertMany([
    { name: 'Old Fireball', slug: 'old-fireball', system: systemId, area: { shape: sphere, size: 20 }, range: { type: 'distance', distance: 150 } },
    { name: 'Old Flame Strike', slug: 'old-flame-strike', system: systemId, area: { shape: cylinder, size: 10 }, range: { type: 'self' } },
    { name: 'Old Shield', slug: 'old-shield', system: systemId, castingTime: { amount: 1, reactionTrigger: 'when you are hit' }, range: { type: 'self' } },
    { name: 'Old Ring', slug: 'old-ring', system: systemId, area: { shape: ring, size: 5 }, range: { type: 'self' } }
  ]);

  const dry = runScript('convertPowerDetails.js');
  expect(dry).toMatch(/Shape Cylinder: measurements radius, height/);
  expect(dry).toMatch(/Shape Ring: not a 2024 shape/);
  expect(dry).toMatch(/System Old Units: unit plurals distance: feet, weight: kilograms/);
  expect(dry).toMatch(/Power Old Fireball: area size 20 -> radius 20; range unit: distance/);
  expect(dry).toMatch(/Power Old Flame Strike: area size 10 -> radius 10; NEEDS height/);
  expect(dry).toMatch(/Power Old Ring: area left as it is/);
  expect((await powers.findOne({ name: 'Old Fireball' }))?.area).toEqual({ shape: sphere, size: 20 });

  runScript('convertPowerDetails.js', true);
  expect((await powers.findOne({ name: 'Old Fireball' }))).toMatchObject({
    area: { shape: sphere, measurements: { radius: 20 } },
    range: { type: 'distance', distance: 150, unit: 'distance' }
  });
  expect((await powers.findOne({ name: 'Old Shield' }))?.castingTime).toEqual({ amount: 1, trigger: 'when you are hit' });
  expect((await mongoose.connection.collection('systems').findOne({ _id: systemId }))?.gameplay.units.weight.plural).toBe('kilograms');
  // Run again: nothing left to convert, the Cylinder still needs its height
  const again = runScript('convertPowerDetails.js');
  expect(again).toMatch(/Power Old Flame Strike: NEEDS height/);
  expect(again).toMatch(/0 shape\(s\), 0 unit plural\(s\) and 0 power\(s\) to convert/);
});

it('updateSystemListDetails updates old seeded conditions and sizes, and sets a default creature type', async () => {
  const id = () => new mongoose.Types.ObjectId();
  const [metric, bare] = [id(), id()];
  await mongoose.connection.collection('systems').insertMany([
    { _id: metric, name: 'Old Lists', gameplay: { units: { distance: { name: 'meter', plural: 'meters', abbreviation: 'm' } } } },
    { _id: bare, name: 'No Humanoid', gameplay: { units: { distance: { name: 'foot', plural: 'feet', abbreviation: 'ft' } } } }
  ]);
  const listItems = mongoose.connection.collection('systemlistitems');
  const item = (system: mongoose.Types.ObjectId, kind: string, name: string, fields: Record<string, unknown> = {}) => ({
    _id: id(), system, kind, name, slug: name.toLowerCase(), order: 0, ...fields
  });
  await listItems.insertMany([
    item(metric, 'conditions', 'Prone', {
      description:
        '<p>You can only crawl until you stand up, and your attack rolls have disadvantage. Attacks against you have advantage from within 5 feet and disadvantage from farther away.</p>'
    }),
    item(metric, 'conditions', 'Stunned', { description: '<p>Our own stunned.</p>' }),
    item(metric, 'sizes', 'Large', { description: '<p>Occupies a 10 by 10 foot space.</p>' }),
    item(metric, 'sizes', 'Tiny', { description: '<p>Our own tiny.</p>', space: 2 }),
    item(metric, 'creature-types', 'Humanoid'),
    item(bare, 'creature-types', 'Beast')
  ]);

  const dry = runScript('updateSystemListDetails.js');
  expect(dry).toMatch(/System Old Lists: 2024 text for Prone/);
  expect(dry).toMatch(/System Old Lists: left alone \(edited\): Stunned/);
  expect(dry).toMatch(/System Old Lists: size Large: space 10, carryMultiplier 2, short description/);
  expect(dry).toMatch(/System Old Lists: size Tiny: carryMultiplier 0.5\n/);
  expect(dry).toMatch(/System Old Lists: default creature type Humanoid/);
  expect(dry).toMatch(/System No Humanoid: NO Humanoid/);
  expect((await listItems.findOne({ system: metric, slug: 'large' }))?.space).toBeUndefined();

  runScript('updateSystemListDetails.js', true);
  expect((await listItems.findOne({ system: metric, slug: 'prone' }))?.description).toMatch(/Advantage from within 5 meters,/);
  expect((await listItems.findOne({ system: metric, slug: 'stunned' }))?.description).toBe('<p>Our own stunned.</p>');
  expect(await listItems.findOne({ system: metric, slug: 'large' })).toMatchObject({ space: 10, carryMultiplier: 2, description: '<p>Fills 2 by 2 squares.</p>' });
  expect(await listItems.findOne({ system: metric, slug: 'tiny' })).toMatchObject({ space: 2, carryMultiplier: 0.5, description: '<p>Our own tiny.</p>' });
  expect((await listItems.findOne({ system: metric, slug: 'humanoid' }))?.isDefault).toBe(true);

  const again = runScript('updateSystemListDetails.js');
  expect(again).toMatch(/0 condition\(s\), 0 size\(s\) and 0 default creature type\(s\) to update; 1 edited condition\(s\) left alone; \d+ system\(s\) have no default creature type/);
  expect(again).toMatch(/System No Humanoid: NO Humanoid/);
});

it('convertRecharges seeds the list and turns stored rests into its items', async () => {
  const id = () => new mongoose.Types.ObjectId();
  const [old, custom] = [id(), id()];
  const db = mongoose.connection;
  await db.collection('systems').insertMany([
    { _id: old, name: 'Old Rests' },
    { _id: custom, name: 'Custom Rests' }
  ]);
  // Custom Rests already has its own list, without a Long Rest
  await db.collection('systemlistitems').insertOne({ _id: id(), system: custom, kind: 'recharges', name: 'Dawn', slug: 'dawn', order: 0 });
  const fixed = (value: number) => ({ type: 'fixed', value });
  const grant = { type: 'fixed', powers: [], casting: { withoutResource: true, uses: { amount: fixed(1), recharge: 'longRest' } } };
  await db.collection('features').insertMany([
    { name: 'Old Rage', slug: 'old-rage', system: old, uses: { amount: fixed(2), recharge: 'longRest', shortRestRegain: fixed(1) }, powerGrants: [grant] },
    { name: 'Old Option', slug: 'old-option', system: old, choices: [{ name: 'Pick', options: [{ name: 'A', powerGrants: [grant] }] }] },
    { name: 'Custom Rage', slug: 'custom-rage', system: custom, uses: { amount: fixed(2), recharge: 'longRest' } }
  ]);
  await db.collection('races').insertOne({
    name: 'Old Elf',
    slug: 'old-elf',
    system: old,
    traits: [{ trait: id(), uses: { amount: fixed(1), recharge: 'shortRest' } }],
    lineages: [{ name: 'Lineage', options: [{ name: 'Drow', levels: [{ level: 3, powerGrants: [grant] }] }] }]
  });
  await db.collection('powersystems').insertOne({ name: 'Old Casting', slug: 'old-casting', system: old, resourceTables: [{ _id: id(), name: 'Slots', recharge: 'longRest' }] });
  await db.collection('roles').insertOne({
    name: 'Old Wizard',
    slug: 'old-wizard',
    system: old,
    casting: [{ changePrepared: { when: 'longRest', count: 'any' } }, { changePrepared: { when: 'levelUp', count: 1 } }]
  });

  const dry = runScript('convertRecharges.js');
  expect(dry).toMatch(/System Old Rests: seed recharges Short Rest, Long Rest/);
  expect(dry).toMatch(/System Old Rests: features Old Rage: 3 recharge\(s\)/);
  expect(dry).toMatch(/System Old Rests: races Old Elf: 2 recharge\(s\)/);
  expect(dry).toMatch(/System Old Rests: roles Old Wizard: 2 recharge\(s\)/);
  expect(dry).toMatch(/System Custom Rests: features Custom Rage: NEEDS longRest, but the system has no long-rest recharge; left alone/);
  expect((await db.collection('features').findOne({ name: 'Old Rage' }))?.uses.recharge).toBe('longRest');

  runScript('convertRecharges.js', true);
  const recharges = await db.collection('systemlistitems').find({ system: old, kind: 'recharges' }).sort({ order: 1 }).toArray();
  expect(recharges.map((item) => [item.name, item.slug])).toEqual([['Short Rest', 'short-rest'], ['Long Rest', 'long-rest']]);
  const [short, long] = recharges.map((item) => item._id);
  const rage = await db.collection('features').findOne({ name: 'Old Rage' });
  expect(rage?.uses).toEqual({ amount: fixed(2), recharge: long, partialRegain: { recharge: short, amount: fixed(1) } });
  expect(rage?.powerGrants[0].casting.uses.recharge).toEqual(long);
  expect((await db.collection('features').findOne({ name: 'Old Option' }))?.choices[0].options[0].powerGrants[0].casting.uses.recharge).toEqual(long);
  const elf = await db.collection('races').findOne({ name: 'Old Elf' });
  expect(elf?.traits[0].uses.recharge).toEqual(short);
  expect(elf?.lineages[0].options[0].levels[0].powerGrants[0].casting.uses.recharge).toEqual(long);
  expect((await db.collection('powersystems').findOne({ name: 'Old Casting' }))?.resourceTables[0].recharge).toEqual(long);
  expect((await db.collection('roles').findOne({ name: 'Old Wizard' }))?.casting.map((entry: { changePrepared: unknown }) => entry.changePrepared)).toEqual([
    { recharge: long, count: 'any' },
    { count: 1 }
  ]);
  expect((await db.collection('features').findOne({ name: 'Custom Rage' }))?.uses.recharge).toBe('longRest');

  const again = runScript('convertRecharges.js');
  expect(again).toMatch(/0 recharges list\(s\) to seed and 0 document\(s\) to convert; 1 document\(s\) left alone/);
});

it('convertArmor moves armor onto the system\'s Dexterity, Strength and Stealth, and lists what it can\'t match', async () => {
  const id = () => new mongoose.Types.ObjectId();
  const [fiveE, noDex] = [id(), id()];
  const [dexterity, strength, stealth, noDexStrength] = [id(), id(), id(), id()];
  const db = mongoose.connection;
  await db.collection('abilities').insertMany([
    { _id: dexterity, system: fiveE, name: 'Dexterity', abbr: 'DEX', slug: 'dexterity-convert' },
    { _id: strength, system: fiveE, name: 'strength', abbr: 'STR', slug: 'strength-convert' },
    { _id: noDexStrength, system: noDex, name: 'Strength', abbr: 'STR', slug: 'strength-nodex' }
  ]);
  await db.collection('skills').insertOne({ _id: stealth, system: fiveE, name: 'Stealth', slug: 'stealth-convert' });
  const equipment = db.collection('equipment');
  const category = id();
  await equipment.insertMany([
    {
      name: 'Old Half Plate', slug: 'old-half-plate', system: fiveE, type: 'armor',
      armor: { category, armorClass: { base: 15, addDex: true, dexMax: 2, isBonus: false }, stealthDisadvantage: true }
    },
    {
      name: 'Old Plate', slug: 'old-plate', system: fiveE, type: 'armor',
      armor: { category, armorClass: { base: 18, addDex: false, isBonus: false }, strengthRequirement: 15, stealthDisadvantage: true }
    },
    {
      name: 'Old Shield', slug: 'old-shield', system: fiveE, type: 'armor',
      armor: { category, armorClass: { base: 2, addDex: false, isBonus: true }, stealthDisadvantage: false }
    },
    {
      name: 'Old Leather', slug: 'old-leather', system: noDex, type: 'armor',
      armor: { category, armorClass: { base: 11, addDex: true, isBonus: false }, stealthDisadvantage: false }
    }
  ]);

  const dry = runScript('convertArmor.js');
  expect(dry).toMatch(/Old Half Plate: adds Dexterity \(max 2\), Disadvantage on Stealth/);
  expect(dry).toMatch(/Old Plate: needs Strength 15, Disadvantage on Stealth/);
  expect(dry).toMatch(/Old Shield: adds nothing \(old fields removed\)/);
  expect(dry).toMatch(/Old Leather: NEEDS an ability named Dexterity in its system; left alone/);
  expect((await equipment.findOne({ name: 'Old Plate' }))?.armor.strengthRequirement).toBe(15);

  runScript('convertArmor.js', true);
  expect((await equipment.findOne({ name: 'Old Half Plate' }))?.armor).toEqual({
    category,
    armorClass: { base: 15, isBonus: false, ability: { ability: dexterity, max: 2 } },
    disadvantageSkill: stealth
  });
  expect((await equipment.findOne({ name: 'Old Plate' }))?.armor).toEqual({
    category,
    armorClass: { base: 18, isBonus: false },
    requirement: { ability: strength, score: 15 },
    disadvantageSkill: stealth
  });
  expect((await equipment.findOne({ name: 'Old Shield' }))?.armor).toEqual({ category, armorClass: { base: 2, isBonus: true } });
  expect((await equipment.findOne({ name: 'Old Leather' }))?.armor.armorClass.addDex).toBe(true);

  const again = runScript('convertArmor.js');
  expect(again).toMatch(/0 armor item\(s\) to convert; 1 left alone/);
});

it('addTimestamps gives roles without them the current time', async () => {
  const roles = mongoose.connection.collection('roles');
  await roles.insertOne({ name: 'Old Untimed', slug: 'old-untimed', system: new mongoose.Types.ObjectId() });
  expect(runScript('addTimestamps.js')).toMatch(/Role Old Untimed: no timestamps/);
  expect((await roles.findOne({ name: 'Old Untimed' }))?.createdAt).toBeUndefined();
  runScript('addTimestamps.js', true);
  const role = await roles.findOne({ name: 'Old Untimed' });
  expect(role?.createdAt).toBeInstanceOf(Date);
  expect(role?.updatedAt).toBeInstanceOf(Date);
  expect(runScript('addTimestamps.js')).toMatch(/0 role\(s\) to give timestamps/);
});

it('fillMissingArrays gives old records the list fields lean reads need', async () => {
  // A role saved before casting, columns and proficiencies existed
  const roles = mongoose.connection.collection('roles');
  await roles.insertOne({ name: 'Old Brawler', slug: 'old-brawler', system: new mongoose.Types.ObjectId(system.id), hitDie: 10 });
  const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  expect((await send('get', `/systems/${system.slug}/roles`)).status).toBe(500);
  errors.mockRestore();

  expect(runScript('fillMissingArrays.js')).toMatch(/roles: \d+ without casting/);
  expect((await roles.findOne({ name: 'Old Brawler' }))?.casting).toBeUndefined();
  runScript('fillMissingArrays.js', true);
  expect(await roles.findOne({ name: 'Old Brawler' })).toMatchObject({ casting: [], columns: [], proficiencies: [] });

  const res = await send('get', `/systems/${system.slug}/roles`);
  expect(res.status).toBe(200);
  expect(res.body.data).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'Old Brawler', powerSystems: [] })]));
  expect(runScript('fillMissingArrays.js')).toMatch(/0 missing list field\(s\) to set/);
});

it('removeSystemCharacters unsets character and drops the old collection', async () => {
  const systems = mongoose.connection.collection('systems');
  const characterId = new mongoose.Types.ObjectId();
  await mongoose.connection.collection('systemcharacters').insertOne({ _id: characterId, name: 'Old', roles: [], races: [] });
  await systems.updateOne({ _id: new mongoose.Types.ObjectId(system.id) }, { $set: { character: characterId } });

  expect(runScript('removeSystemCharacters.js')).toMatch(/systems with a character field: 1[\s\S]*systemcharacters: 1 record/);
  expect(await systems.countDocuments({ character: { $exists: true } })).toBe(1);
  runScript('removeSystemCharacters.js', true);
  expect(await systems.countDocuments({ character: { $exists: true } })).toBe(0);
  expect(await mongoose.connection.db!.listCollections({ name: 'systemcharacters' }).toArray()).toEqual([]);
  expect(runScript('removeSystemCharacters.js')).toMatch(/systemcharacters: no collection/);
});

it('syncIndexes replaces old indexes with the models\' ones', async () => {
  const Role = require('../../models/roleModel');
  // Waits for the model's own index builds, so they don't race the changes below
  await Role.init();
  const roles = mongoose.connection.collection('roles');
  // The index the model used to declare, instead of its new one
  await roles.dropIndex('system_1_name_1');
  await roles.createIndex({ name: 1, system: 1 });

  const dry = runScript('syncIndexes.js');
  expect(dry).toMatch(/roles:\s+- drop name_1_system_1\s+\+ create \{"system":1,"name":1\}/);
  expect((await roles.listIndexes().toArray()).map((index) => index.name)).toContain('name_1_system_1');
  runScript('syncIndexes.js', true);
  const names = (await roles.listIndexes().toArray()).map((index) => index.name);
  expect(names).toContain('system_1_name_1');
  expect(names).not.toContain('name_1_system_1');
  expect(runScript('syncIndexes.js')).not.toMatch(/roles:/);
});

describe('starting the server (prompt 4)', () => {
  const start = (env: Record<string, string>) =>
    spawnSync('node', [path.join(DIST, 'server.js')], {
      // No config.env here, so only these settings exist
      cwd: tempWorkingDir,
      encoding: 'utf8',
      timeout: 20000,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env }
    });

  it('stops naming the missing settings', () => {
    const result = start({});
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Can't start: DATABASE, JWT_SECRET not set/);
  });

  it('needs DATABASE_PASSWORD only for a <PASSWORD> placeholder, and never prints values', () => {
    const result = start({ DATABASE: 'mongodb://user:<PASSWORD>@nowhere.invalid/db', JWT_SECRET: 'not-a-real-secret' });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/Can't start: DATABASE_PASSWORD not set/);
    expect(result.stderr + result.stdout).not.toMatch(/not-a-real-secret/);
  });
});
