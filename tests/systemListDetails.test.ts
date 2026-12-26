import { createAdmin, createSystem, listItems, send, TestSystem, TestUser } from './helpers';

/**
 * Three system lists: conditions follow the 2024 rules glossary in the
 * system's distance unit, sizes have a space and a carrying capacity
 * multiplier, and creature types have a default that new races get.
 */

interface Item {
  id: string;
  name: string;
  slug: string;
  description?: string;
  isDefault?: boolean;
  space?: number;
  carryMultiplier?: number;
}

let admin: TestUser;
let system: TestSystem;
const at = (target: TestSystem, path: string) => `/systems/${target.slug}${path}`;
const items = (target: TestSystem, kind: string) => listItems(target, kind) as Promise<Item[]>;
const byName = (list: Item[]) => Object.fromEntries(list.map((item) => [item.name, item]));

// Saves a list from its current items, changed by edit
const saveList = async (target: TestSystem, kind: string, edit: (list: Array<Record<string, unknown>>) => Array<Record<string, unknown>>) => {
  const current = (await items(target, kind)).map(({ id, name, description, isDefault, space, carryMultiplier }) => ({
    id,
    name,
    description,
    ...(isDefault && { isDefault }),
    ...(space !== undefined && { space }),
    ...(carryMultiplier !== undefined && { carryMultiplier })
  }));
  return send('put', at(target, `/lists/${kind}`), admin, { items: edit(current) });
};

beforeAll(async () => {
  admin = await createAdmin();
  system = await createSystem(admin, 'List Details');
});

describe('conditions follow the 2024 rules glossary', () => {
  it('seeds all 15', async () => {
    const conditions = await items(system, 'conditions');
    expect(conditions.map((item) => item.name)).toEqual([
      'Blinded', 'Charmed', 'Deafened', 'Exhaustion', 'Frightened', 'Grappled', 'Incapacitated', 'Invisible',
      'Paralyzed', 'Petrified', 'Poisoned', 'Prone', 'Restrained', 'Stunned', 'Unconscious'
    ]);
  });

  it('words the conditions the prompt names by the SRD 5.2', async () => {
    const text = (name: string) => byName(conditions)[name].description;
    const conditions = await items(system, 'conditions');
    expect(text('Exhaustion')).toMatch(/levels 1 to 6.*-2 on your D20 Tests and -5 feet of Speed.*Long Rest removes one level.*die at level 6/);
    expect(text('Grappled')).toMatch(/Disadvantage on attack rolls against anyone but the grappler.*grappler can drag or carry you/);
    expect(text('Incapacitated')).toMatch(/can't take any action, Bonus Action or Reaction, your Concentration ends, and you can't speak.*Disadvantage on Initiative/);
    expect(text('Invisible')).toMatch(/Advantage on Initiative rolls, and effects that need to see you don't affect you/);
    expect(text('Petrified')).toMatch(/Speed is 0.*Attack rolls against you have Advantage.*fail Strength and Dexterity saving throws.*Resistance to all damage and Immunity to the Poisoned condition/);
    expect(text('Petrified')).not.toMatch(/disease/);
    expect(text('Stunned')).not.toMatch(/speak/);
    expect(text('Paralyzed')).toMatch(/within 5 feet is a Critical Hit/);
  });

  it('writes distances in the distance unit the system is created with', async () => {
    const res = await send('post', '/systems', admin, {
      name: 'Metric',
      gameplay: { units: { distance: { name: 'meter', plural: 'meters', abbreviation: 'm' } } }
    });
    expect(res.status).toBe(201);
    const metric: TestSystem = res.body.data;
    const conditions = byName(await items(metric, 'conditions'));
    expect(conditions.Exhaustion.description).toMatch(/-5 meters of Speed/);
    expect(conditions.Prone.description).toMatch(/from within 5 meters,/);
    expect(conditions.Unconscious.description).not.toMatch(/feet/);
    const reach = byName(await items(metric, 'weapon-properties')).Reach;
    expect(reach.description).toMatch(/adds 5 meters to your reach/);
  });
});

describe('sizes have a space and a carrying capacity multiplier', () => {
  it('seeds the 2024 sizes with both and short descriptions', async () => {
    const sizes = await items(system, 'sizes');
    expect(sizes.map(({ name, space, carryMultiplier }) => [name, space, carryMultiplier])).toEqual([
      ['Tiny', 2.5, 0.5],
      ['Small', 5, 1],
      ['Medium', 5, 1],
      ['Large', 10, 2],
      ['Huge', 15, 4],
      ['Gargantuan', 20, 8]
    ]);
    expect(sizes.every((size) => !/feet|foot/.test(size.description ?? ''))).toBe(true);
  });

  it('saves a custom size with only a name, and a decimal space', async () => {
    const res = await saveList(system, 'sizes', (list) => [
      ...list.map((item) => (item.name === 'Tiny' ? { ...item, space: 2.25, carryMultiplier: 0.25 } : item)),
      { name: 'Colossal' }
    ]);
    expect(res.status).toBe(200);
    const sizes = byName(res.body.data);
    expect(sizes.Colossal).not.toHaveProperty('space');
    expect(sizes.Colossal).not.toHaveProperty('carryMultiplier');
    expect(sizes.Tiny).toMatchObject({ space: 2.25, carryMultiplier: 0.25 });
  });

  it('clears a space left out', async () => {
    const res = await saveList(system, 'sizes', (list) =>
      list.map((item) => (item.name === 'Tiny' ? { id: item.id, name: item.name, carryMultiplier: 0.5 } : item))
    );
    expect(res.status).toBe(200);
    expect(byName(res.body.data).Tiny).not.toHaveProperty('space');
    expect(byName(res.body.data).Tiny.carryMultiplier).toBe(0.5);
  });

  it.each([
    [{ space: 0 }, /space must be a number above 0/, 'space'],
    [{ space: -5 }, /space must be a number above 0/, 'space'],
    [{ space: '10' }, /space must be a number above 0/, 'space'],
    [{ carryMultiplier: 0 }, /carryMultiplier must be a number above 0/, 'carryMultiplier'],
    [{ carryMultiplier: 1000 }, /carryMultiplier must be a number above 0 and at most 100/, 'carryMultiplier']
  ])('refuses %j', async (fields, message, field) => {
    const res = await saveList(system, 'sizes', (list) => list.map((item, index) => (index === 1 ? { ...item, ...fields } : item)));
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(message);
    expect(res.body.errors).toEqual([expect.objectContaining({ field: `items.1.${field}` })]);
  });

  it('refuses a space on another list', async () => {
    const res = await saveList(system, 'conditions', (list) => list.map((item, index) => (index === 0 ? { ...item, space: 5 } : item)));
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('The conditions list has no space');
  });
});

describe('races: size descriptions and the default creature type', () => {
  let target: TestSystem;
  beforeAll(async () => {
    target = await createSystem(admin, 'Creature Types');
  });
  const createRace = (fields: Record<string, unknown>) => send('post', at(target, '/races'), admin, fields);

  it('saves a size description with no options, and size: null clears it', async () => {
    const res = await createRace({ name: 'Changeling', size: { description: 'Your size depends on your form.' } });
    expect(res.status).toBe(201);
    expect(res.body.data.size).toEqual({ options: [], description: 'Your size depends on your form.' });

    const cleared = await send('patch', at(target, `/races/${res.body.data.slug}`), admin, { size: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.size).toEqual({ options: [] });
  });

  it('refuses a size that is not an object', async () => {
    const res = await createRace({ name: 'Odd', size: 'Medium' });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('size must be { options, description } or null');
  });

  it('seeds Humanoid as the default creature type, and new races get it', async () => {
    const types = await items(target, 'creature-types');
    expect(types.filter((item) => item.isDefault).map((item) => item.name)).toEqual(['Humanoid']);
    const res = await createRace({ name: 'Human' });
    expect(res.status).toBe(201);
    expect(res.body.data.creatureType.name).toBe('Humanoid');
  });

  it('still gives the default after Humanoid is renamed', async () => {
    const res = await saveList(target, 'creature-types', (list) =>
      list.map((item) => (item.name === 'Humanoid' ? { ...item, name: 'Person' } : item))
    );
    expect(res.status).toBe(200);
    const race = await createRace({ name: 'Dwarf' });
    expect(race.status).toBe(201);
    expect(race.body.data.creatureType.name).toBe('Person');
  });

  it('can move the default, and allows only one', async () => {
    const twice = await saveList(target, 'creature-types', (list) =>
      list.map((item) => (item.name === 'Fey' ? { ...item, isDefault: true } : item))
    );
    expect(twice.status).toBe(400);
    expect(twice.body.message).toMatch(/Only one item can be the default/);

    const moved = await saveList(target, 'creature-types', (list) =>
      list.map(({ isDefault, ...item }) => (item.name === 'Fey' ? { ...item, isDefault: true } : item))
    );
    expect(moved.status).toBe(200);
    expect((await createRace({ name: 'Satyr' })).body.data.creatureType.name).toBe('Fey');
  });

  it('with no default, a new race needs a creature type (and Humanoid can be deleted when unused)', async () => {
    // Person (the old Humanoid) is in use by races, so it can't be deleted
    const inUse = await saveList(target, 'creature-types', (list) => list.filter((item) => item.name !== 'Person'));
    expect(inUse.status).toBe(400);
    expect(inUse.body.message).toMatch(/in use/);

    const fresh = await createSystem(admin, 'No Humanoid');
    const deleted = await saveList(fresh, 'creature-types', (list) => list.filter((item) => item.name !== 'Humanoid'));
    expect(deleted.status).toBe(200);
    expect(deleted.body.data.some((item: Item) => item.isDefault)).toBe(false);

    const res = await send('post', at(fresh, '/races'), admin, { name: 'Human' });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe("A race needs a creature type (creatureType), since this system's creature types have no default");
    expect(res.body.errors).toEqual([expect.objectContaining({ field: 'creatureType' })]);

    const beast = byName(await items(fresh, 'creature-types')).Beast;
    const named = await send('post', at(fresh, '/races'), admin, { name: 'Tabaxi', creatureType: beast.id });
    expect(named.status).toBe(201);
    // A subrace still takes its parent's
    const sub = await send('post', at(fresh, '/races'), admin, { name: 'Tabaxi Hunter', parentRace: named.body.data.id });
    expect(sub.status).toBe(201);
    expect(sub.body.data.creatureType.name).toBe('Beast');
  });
});
