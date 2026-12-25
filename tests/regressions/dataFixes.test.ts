import mongoose from 'mongoose';
import { createAdmin, createSystem, send, spellcasting, TestSystem, TestUser } from '../helpers';

/** Prompt 3: data the API used to lose or corrupt */

const Race = require('../../models/raceModel');
const System = require('../../models/systemModel');
const Language = require('../../models/languageModel');

let admin: TestUser;
let a: TestSystem;
let b: TestSystem;
const at = (path: string) => `/systems/${a.slug}${path}`;

beforeAll(async () => {
  admin = await createAdmin();
  a = await createSystem(admin, 'Fixes A');
  b = await createSystem(admin, 'Fixes B');
});

it('a language created on its own survives the next save of the system form', async () => {
  const language = (await send('post', at('/languages'), admin, { name: 'Gutter Speak' })).body.data;
  const system = (await send('get', `/systems/${a.slug}`)).body.data;
  expect(system.gameplay.languages.map((entry: { id: string }) => entry.id)).toContain(language.id);

  // The form sends the list back as it has it
  const languages = system.gameplay.languages.map(({ id, name }: { id: string; name: string }) => ({ id, name }));
  const res = await send('patch', `/systems/${a.slug}`, admin, { ...system, gameplay: { maxLevel: 20, languages } });
  expect(res.status).toBe(200);
  expect(await Language.exists({ _id: language.id })).toBeTruthy();
});

it('a race create or update only takes RaceInput fields, and the slug follows the name', async () => {
  const fakeId = new mongoose.Types.ObjectId().toString();
  // An _id anywhere in a body is refused: records use id
  const withId = await send('post', at('/races'), admin, { _id: fakeId, name: 'Wood Elf' });
  expect(withId.status).toBe(400);
  expect(withId.body.message).toMatch(/Send "id", not "_id"/);
  const created = await send('post', at('/races'), admin, {
    id: fakeId,
    name: 'Wood Elf',
    slug: 'hacked',
    createdAt: '2000-01-01T00:00:00.000Z',
    system: b.id,
    unknownField: 'x'
  });
  expect(created.status).toBe(201);
  const stored = await Race.findById(created.body.data.id, null, { skipPopulation: true }).lean();
  expect(stored._id.toString()).not.toBe(fakeId);
  expect(stored.slug).toBe('wood-elf');
  expect(stored.system.toString()).toBe(a.id);
  expect(new Date(stored.createdAt).getFullYear()).toBeGreaterThan(2000);
  expect(stored).not.toHaveProperty('unknownField');

  const updated = await send('patch', at('/races/wood-elf'), admin, { name: 'Sylvan Elf', slug: 'nope', system: b.id });
  expect(updated.body.data.slug).toBe('sylvan-elf');
  expect(updated.body.data.id).toBe(stored._id.toString());
  expect((await send('post', at('/races'), admin, { introduction: '<p>x</p>' })).status).toBe(400);
});

it("a system update can't take another system's character, slug or ids", async () => {
  const before = await System.findById(a.id, null, { skipPopulation: true }).lean();
  const other = await System.findById(b.id, 'character', { skipPopulation: true }).lean();
  const res = await send('patch', `/systems/${a.slug}`, admin, {
    character: other.character.toString(),
    slug: 'hacked',
    id: b.id,
    createdAt: '2000-01-01T00:00:00.000Z',
    labels: { race: { singular: 'Species' } },
    gameplay: { abilities: [], skills: [] }
  });
  expect(res.status).toBe(200);
  const after = await System.findById(a.id, null, { skipPopulation: true }).lean();
  expect(after.character.toString()).toBe(before.character.toString());
  expect(after.slug).toBe(before.slug);
  expect(String(after.createdAt)).toBe(String(before.createdAt));
  expect(after.gameplay.abilities).toHaveLength(before.gameplay.abilities.length);
  expect(after.labels.race.singular).toBe('Species');
});

it('a role or subrole a power grant choice picks from cannot be deleted; its own grants do not block it', async () => {
  const sc = await spellcasting(a);
  const wizard = (await send('post', at('/roles'), admin, { name: 'Wizard', hitDie: 6 })).body.data;
  await send('post', at('/roles'), admin, { name: 'Cleric', hitDie: 8 });
  const evoker = (await send('post', at('/roles/wizard/subroles'), admin, { name: 'Evoker' })).body.data;
  const choice = (filter: object) => ({ type: 'choice', powerSystem: sc.id, count: { type: 'fixed', value: 1 }, filter, alwaysPrepared: false });

  await send('post', at('/roles/wizard/features'), admin, { name: 'Arcane Study', level: 1, powerGrants: [choice({ roles: [wizard.id] })] });
  const borrowed = (
    await send('post', at('/roles/cleric/features'), admin, { name: 'Borrowed Spell', level: 1, powerGrants: [choice({ subroles: [evoker.id] })] })
  ).body.data;

  let res = await send('delete', at('/roles/wizard/subroles/evoker'), admin);
  expect(res.status).toBe(400);
  expect(res.body.message).toMatch(/Borrowed Spell/);
  res = await send('delete', at('/roles/wizard'), admin);
  expect(res.status).toBe(400);
  expect(res.body.message).not.toMatch(/Arcane Study/);

  // Without the other role's grant, only its own remain
  await send('delete', at(`/roles/cleric/features/${borrowed.id}`), admin);
  expect((await send('delete', at('/roles/wizard'), admin)).status).toBe(204);
});

it('/systems/:systemSlug/character finds the system by slug', async () => {
  const res = await send('get', `/systems/${a.slug}/character`);
  expect(res.status).toBe(200);
  // The system's character data (its roles and races)
  expect(res.body.data).toHaveProperty('roles');
  expect(res.body.data).toHaveProperty('races');
  expect((await send('get', '/systems/no-such-system/character')).status).toBe(404);
});
