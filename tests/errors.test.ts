// First: uploads go to a temporary public/ folder
import './setup/tempWorkingDir';
import request from 'supertest';
import mongoose from 'mongoose';
import app from '../app';
import { abilityId, API, createAdmin, createSystem, listItemId, send, sendFile, spellcasting, TestSystem, TestUser } from './helpers';

/**
 * Errors a form can use ({ status, message, errors: [{ field, message }] }),
 * and saves that create nested items other parts of the same request point
 * at (temporary keys).
 */

let admin: TestUser;
let system: TestSystem;
const at = (path: string) => `/systems/${system.slug}${path}`;
const fieldsOf = (body: { errors?: Array<{ field: string }> }) => (body.errors ?? []).map((entry) => entry.field).sort();

// A Spellcasting entry; amounts are added per test
const castingEntry = async (amounts: Record<string, unknown>) => {
  const sc = await spellcasting(system);
  return {
    powerSystem: sc.id,
    ability: abilityId(system, 'Intelligence'),
    startLevel: 1,
    resourceTable: sc.resourceTables[0].id,
    changePrepared: { when: 'longRest', count: 'any' },
    ritual: 'none',
    focus: [],
    book: false,
    ...amounts
  };
};

const values = (value: string) => Array(system.gameplay.maxLevel).fill(value);

beforeAll(async () => {
  admin = await createAdmin();
  system = await createSystem(admin, 'Errors System');
});

describe('the error shape', () => {
  it('lists every problem of a request, each at its path', async () => {
    const res = await send('post', at('/roles'), admin, {
      hitDie: 7,
      savingThrows: ['nope'],
      casting: [await castingEntry({ prepared: { type: 'fixed', value: 0 }, startLevel: 0 })]
    });
    expect(res.status).toBe(400);
    expect(res.body.status).toBe('fail');
    expect(fieldsOf(res.body)).toEqual(['casting.0.prepared', 'casting.0.startLevel', 'hitDie', 'name', 'savingThrows']);
    expect(res.body.errors).toContainEqual({ field: 'name', message: 'A role must have a name' });
    // The message says everything wrong too
    expect(res.body.message).toMatch(/A role must have a name.*hitDie must be one of/);
  });

  it('gives nested items their index ("lore.2.title")', async () => {
    const res = await send('post', at('/races'), admin, {
      name: 'Gnome',
      lore: [
        { title: 'History', body: '', order: 0 },
        { title: 'Culture', body: '', order: 1 },
        { title: ' ', body: '', order: 2 }
      ]
    });
    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual([{ field: 'lore.2.title', message: 'Lore section 3 needs a title' }]);
  });

  it('gives class table values their column and level', async () => {
    const res = await send('post', at('/roles'), admin, {
      name: 'Warlock',
      hitDie: 8,
      columns: [{ name: 'Invocations', format: 'number', values: values('2').map((value, index) => (index === 4 ? 'lots' : value)) }]
    });
    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual([{ field: 'columns.0.values.4', message: expect.stringMatching(/level 5: "lots" is not a whole number/) }]);
  });

  it('turns Mongoose validation errors into plain messages at their field', async () => {
    const res = await send('post', '/systems', admin, { name: 'Abc' });
    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual([{ field: 'name', message: 'Name must have at least 4 characters' }]);
    expect(res.body.message).not.toMatch(/Path `/);
  });

  it('names the field a duplicate is about', async () => {
    // The unique { slug, system } index refuses it: wait until it's built
    await require('../models/traitModel').init();
    await send('post', at('/traits'), admin, { name: 'Darkvision' });
    const res = await send('post', at('/traits'), admin, { name: 'Darkvision' });
    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual([{ field: 'name', message: 'Name is already used. Please use another name.' }]);
  });
});

describe('requests that were a 500', () => {
  it('a body that is not valid JSON is a 400', async () => {
    const res = await request(app)
      .post(`${API}/systems/${system.slug}/traits`)
      .set('Authorization', `Bearer ${admin.token}`)
      .set('Content-Type', 'application/json')
      .send('{"name": "Broken"');
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('The request body is not valid JSON');
  });

  it('/images/search?q=( is a 400, and a search with regex characters is safe', async () => {
    const old = await send('get', '/images/search?q=(');
    expect(old.status).toBe(400);
    expect(old.body.errors).toEqual([{ field: 'id', message: 'id must be an id' }]);
    expect((await send('get', `/images?search=${encodeURIComponent('(')}`)).status).toBe(200);
    expect((await send('get', at(`/equipment?search=${encodeURIComponent('[a-z]+(')}`))).status).toBe(200);
  });

  it('?page=-1 on any list is a 400', async () => {
    for (const path of [at('/powers?page=-1'), at('/powers?limit=5&page=-1'), '/systems?limit=5&page=-1', at('/lists/sizes?limit=5&page=-1')]) {
      expect({ path, status: (await send('get', path)).status }).toEqual({ path, status: 400 });
    }
  });
});

describe('too large', () => {
  it('a body over the limit is a 413 naming it', async () => {
    const res = await send('post', at('/traits'), admin, { name: 'Huge', description: `<p>${'a'.repeat(11 * 1024 * 1024)}</p>` });
    expect(res.status).toBe(413);
    expect(res.body.message).toBe('The request body is larger than the 10 MB limit');
  });

  it('a file over the limit is a 413 naming it', async () => {
    const res = await sendFile(
      '/images',
      admin,
      { field: 'image', content: Buffer.alloc(11 * 1024 * 1024), filename: 'big.png', contentType: 'image/png' },
      { system: system.id }
    );
    expect(res.status).toBe(413);
    expect(res.body.message).toBe('The file is larger than the 10 MB limit');
  });
});

describe('ids', () => {
  // Types.ObjectId.isValid takes any 12-character text for an id
  it('a 12-character text is not an id', async () => {
    const res = await send('post', at('/powers'), admin, { powerSystem: 'spellcastin1', name: 'Bolt', tier: 1 });
    expect(res.status).toBe(400);
    expect(fieldsOf(res.body)).toContain('powerSystem');
    for (const path of ['/images/abcdefghijkl', '/users/abcdefghijkl']) {
      const id = await send('get', path, admin);
      expect({ path, status: id.status, field: id.body.errors?.[0]?.field }).toEqual({ path, status: 400, field: 'id' });
    }
    const feature = await send('get', at('/roles/fighter/features/abcdefghijkl'));
    expect(feature.status).toBe(400);
  });
});

describe('temporary keys', () => {
  it('creates a full caster in one POST: new columns by key, counted by its casting', async () => {
    const res = await send('post', at('/roles'), admin, {
      name: 'Wizard',
      hitDie: 6,
      savingThrows: [abilityId(system, 'Intelligence'), abilityId(system, 'Wisdom')],
      columns: [
        { key: 'new-1', name: 'Cantrips Known', format: 'number', values: values('3') },
        { key: 'new-2', name: 'Prepared Spells', format: 'number', values: values('4') }
      ],
      casting: [
        await castingEntry({
          tierZero: { type: 'column', column: 'new-1' },
          prepared: { type: 'column', column: 'new-2' }
        })
      ]
    });
    expect(res.status).toBe(201);
    const role = res.body.data;
    const columnId = (name: string) => role.columns.find((column: { name: string }) => column.name === name).id;
    expect(role.casting[0].tierZero).toEqual({ type: 'column', column: columnId('Cantrips Known') });
    expect(role.casting[0].prepared).toEqual({ type: 'column', column: columnId('Prepared Spells') });

    // Keys are never stored
    const stored = await mongoose.connection.collection('roles').findOne({ _id: new mongoose.Types.ObjectId(role.id) });
    expect(JSON.stringify(stored)).not.toMatch(/new-1|"key"/);
  });

  it('an update can add a column and count it in the same request', async () => {
    const res = await send('patch', at('/roles/wizard'), admin, {
      columns: [
        ...(await send('get', at('/roles/wizard'))).body.data.columns.map(({ id, name, format, values: columnValues }: Record<string, unknown>) => ({
          id,
          name,
          format,
          values: columnValues
        })),
        { key: 'arcane', name: 'Arcane Points', format: 'number', values: values('5') }
      ],
      casting: [await castingEntry({ prepared: { type: 'column', column: 'arcane' } })]
    });
    expect(res.status).toBe(200);
    const arcane = res.body.data.columns.find((column: { name: string }) => column.name === 'Arcane Points');
    expect(res.body.data.casting[0].prepared.column).toBe(arcane.id);
  });

  it('a key that matches nothing, or is used twice, is a 400 at its field', async () => {
    let res = await send('post', at('/roles'), admin, {
      name: 'Sorcerer',
      hitDie: 6,
      columns: [{ key: 'new-1', name: 'Sorcery Points', format: 'number', values: values('2') }],
      casting: [await castingEntry({ prepared: { type: 'column', column: 'new-9' } })]
    });
    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual([
      { field: 'casting.0.prepared', message: '"new-9" is not an id or the key of a new column in this request' }
    ]);

    res = await send('post', at('/roles'), admin, {
      name: 'Sorcerer',
      hitDie: 6,
      columns: [
        { key: 'new-1', name: 'A', format: 'number', values: values('1') },
        { key: 'new-1', name: 'B', format: 'number', values: values('1') }
      ]
    });
    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual([{ field: 'columns.1.key', message: 'Two new columns have the key "new-1"' }]);
  });

  it('a system update can add a language and make it a starting language at once', async () => {
    const languages = system.gameplay.languages.map(({ id, name }) => ({ id, name }));
    const res = await send('patch', at(''), admin, {
      gameplay: {
        languages: [...languages, { key: 'new-1', name: 'Gutter Speak' }],
        startingLanguages: [{ category: 'language', type: 'fixed', options: ['new-1'] }]
      }
    });
    expect(res.status).toBe(200);
    const newLanguage = res.body.data.gameplay.languages.find((language: { name: string }) => language.name === 'Gutter Speak');
    expect(newLanguage).toBeDefined();
    expect(res.body.data.gameplay.startingLanguages[0].options.map((option: { id: string }) => option.id)).toEqual([newLanguage.id]);
    expect(JSON.stringify(await mongoose.connection.collection('languages').findOne({ name: 'Gutter Speak' }))).not.toMatch(/"key"/);

    const unknown = await send('patch', at(''), admin, {
      gameplay: { startingLanguages: [{ category: 'language', type: 'fixed', options: ['new-2'] }] }
    });
    expect(unknown.status).toBe(400);
    expect(unknown.body.errors).toEqual([
      { field: 'gameplay.startingLanguages.0.options.0', message: '"new-2" is not an id or the key of a new language in this request' }
    ]);
  });

  it('only columns and languages read keys; other lists ignore them', async () => {
    // A size picked from the list still works as before
    const medium = await listItemId(system, 'sizes', 'Medium');
    expect((await send('post', at('/races'), admin, { name: 'Halfling', size: { options: [medium] } })).status).toBe(201);
  });
});
