import { Types } from 'mongoose';
import { abilityId, createAdmin, createSystem, listItemId, send, spellcasting, TestSystem, TestUser } from './helpers';

/**
 * Lists are light: summaries, with search, sort, paging and the grouped
 * system lists route. System requests no longer carry roles and races.
 */

const Power = require('../models/powerModel');

let admin: TestUser;
let system: TestSystem;
const at = (path: string) => `/systems/${system.slug}${path}`;

beforeAll(async () => {
  admin = await createAdmin();
  system = await createSystem(admin, 'Lists System');
  const category = await listItemId(system, 'gear-categories');
  // Names that test search: special characters, case, and a near miss
  for (const name of ['Rope (Hempen)', 'Rope, Silk', 'rope ladder', 'Robe', 'Torch', 'A.B Kit', 'AxB Kit']) {
    const res = await send('post', at('/equipment'), admin, { name, type: 'gear', gear: { category } });
    if (res.status !== 201) throw new Error(`${name}: ${JSON.stringify(res.body)}`);
  }
  await send('post', at('/traits'), admin, { name: 'Darkvision' });
});

describe('search', () => {
  const names = async (query: string) =>
    ((await send('get', at(`/equipment?${query}`))).body.data as Array<{ name: string }>).map((item) => item.name);

  it('finds names containing the text, in any case', async () => {
    expect(await names('search=ROPE')).toEqual(['Rope (Hempen)', 'Rope, Silk', 'rope ladder']);
    expect(await names('search=%20torch%20')).toEqual(['Torch']);
  });

  it('matches special characters as themselves', async () => {
    expect(await names(`search=${encodeURIComponent('A.B')}`)).toEqual(['A.B Kit']);
    expect(await names(`search=${encodeURIComponent('(Hempen)')}`)).toEqual(['Rope (Hempen)']);
    expect(await names(`search=${encodeURIComponent('.*')}`)).toEqual([]);
    expect(await names(`search=${encodeURIComponent('[')}`)).toEqual([]);
  });

  it('refuses a search over 100 characters', async () => {
    expect((await send('get', at(`/equipment?search=${'a'.repeat(101)}`))).status).toBe(400);
  });

  it('takes the last value of a key sent twice (hpp)', async () => {
    expect((await send('get', at('/equipment?search=zzz&search=torch'))).body.results).toBe(1);
  });
});

describe('sort', () => {
  it('sorts by the list fields, descending with a leading -', async () => {
    const res = await send('get', at('/equipment?sort=-name&search=kit'));
    expect(res.body.data.map((item: { name: string }) => item.name)).toEqual(['AxB Kit', 'A.B Kit']);
  });

  it('refuses unknown or repeated fields', async () => {
    let res = await send('get', at('/equipment?sort=cost'));
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/name, type, weight/);
    res = await send('get', at('/equipment?sort=name,-name'));
    expect(res.status).toBe(400);
  });
});

describe('paging', () => {
  it('without a limit returns every record and no page fields', async () => {
    const res = await send('get', at('/equipment'));
    expect(res.body.results).toBe(7);
    expect(res.body).not.toHaveProperty('total');
    expect(res.body).not.toHaveProperty('page');
  });

  it('with a limit returns a page, with total, page and pages beside results', async () => {
    const first = await send('get', at('/equipment?limit=3'));
    expect(first.body).toMatchObject({ status: 'success', results: 3, total: 7, page: 1, pages: 3 });
    const last = await send('get', at('/equipment?limit=3&page=3'));
    expect(last.body).toMatchObject({ results: 1, total: 7, page: 3, pages: 3 });
    const past = await send('get', at('/equipment?limit=3&page=4'));
    expect(past.body).toMatchObject({ results: 0, total: 7, page: 4, data: [] });

    // Pages don't overlap or skip, with the search applied to the total
    const all = (await send('get', at('/equipment'))).body.data.map((item: { id: string }) => item.id);
    const paged = [];
    for (let page = 1; page <= 3; page++) {
      paged.push(...(await send('get', at(`/equipment?limit=3&page=${page}`))).body.data.map((item: { id: string }) => item.id));
    }
    expect(paged).toEqual(all);
    expect((await send('get', at('/equipment?limit=2&search=rope'))).body).toMatchObject({ results: 2, total: 3, pages: 2 });
  });

  it('keeps limits from 1 to 200 and pages from 1, and a page needs a limit', async () => {
    for (const query of ['limit=0', 'limit=201', 'limit=abc', 'limit=1.5', 'limit=-1', 'limit=5&page=0', 'page=2', 'limit=']) {
      expect({ query, status: (await send('get', at(`/equipment?${query}`))).status }).toEqual({ query, status: 400 });
    }
    expect((await send('get', at('/equipment?limit=200'))).status).toBe(200);
    expect((await send('get', at('/equipment?limit=1'))).body.results).toBe(1);
  });

  it('keeps each list its own filters', async () => {
    const res = await send('get', at('/equipment?type=gear&limit=2'));
    expect(res.body).toMatchObject({ results: 2, total: 7 });
    expect((await send('get', at('/equipment?type=weapon&limit=2'))).body).toMatchObject({ results: 0, total: 0, pages: 0 });
    expect((await send('get', at('/equipment?type=spaceship'))).status).toBe(400);
  });

  it('works on every kind of list', async () => {
    for (const path of [at('/traits'), at('/languages'), at('/abilities'), at('/skills'), at('/lists/conditions'), at('/power-systems'), '/systems']) {
      const res = await send('get', `${path}?limit=1&sort=name`);
      expect({ path, status: res.status, results: res.body.results, hasTotal: typeof res.body.total }).toEqual({
        path,
        status: 200,
        results: 1,
        hasTotal: 'number'
      });
    }
    expect((await send('get', '/users?limit=1', admin)).body).toMatchObject({ results: 1, page: 1 });
  });
});

describe('summaries', () => {
  it('a power list row has only what a row needs, with the words rows share included once', async () => {
    const sc = await spellcasting(system);
    const action = await listItemId(system, 'time-units', 'Action');
    // A role that casts with the power system can have it on its list
    const wizard = (
      await send('post', at('/roles'), admin, {
        name: 'Wizard',
        hitDie: 6,
        casting: [
          {
            powerSystem: sc.id,
            ability: abilityId(system, 'Intelligence'),
            startLevel: 1,
            resourceTable: sc.resourceTables[0].id,
            prepared: { type: 'fixed', value: 4 },
            changePrepared: { when: 'longRest', count: 'any' },
            ritual: 'none',
            focus: [],
            book: false
          }
        ]
      })
    ).body.data;
    const created = await send('post', at('/powers'), admin, {
      powerSystem: sc.id,
      name: 'Fire Bolt',
      tier: 0,
      category: sc.categories[0].id,
      castingTime: { amount: 1, unit: action },
      range: { type: 'distance', distance: 120, unit: 'distance' },
      duration: { type: 'instantaneous' },
      components: [{ component: sc.components[0].id }],
      description: '<p>A mote of fire.</p>',
      roles: [wizard.id]
    });
    expect(created.status).toBe(201);

    const res = await send('get', at('/powers'));
    const row = res.body.data[0];
    expect(row).toEqual({
      id: expect.any(String),
      name: 'Fire Bolt',
      slug: 'fire-bolt',
      tier: 0,
      powerSystem: sc.id,
      category: sc.categories[0].id,
      castingTime: { amount: 1, unit: action },
      range: { type: 'distance', distance: 120, unit: 'distance' },
      duration: { type: 'instantaneous', concentration: false },
      ritual: false,
      components: [sc.components[0].abbreviation],
      roles: ['Wizard'],
      subroles: []
    });
    expect(res.body.included).toEqual({
      powerSystems: [
        {
          id: sc.id,
          name: sc.name,
          slug: sc.slug,
          labels: sc.labels,
          rules: sc.rules,
          categories: sc.categories.map(({ id, name }: { id: string; name: string }) => ({ id, name }))
        }
      ],
      terms: [{ id: action, name: 'Action', timeKind: 'action' }]
    });

    // The single power still has everything
    expect((await send('get', at('/powers/fire-bolt'))).body.data.description).toBe('<p>A mote of fire.</p>');
    // Filters still apply
    expect((await send('get', at('/powers?role=wizard'))).body.results).toBe(1);
    expect((await send('get', at('/powers?tier=1'))).body.results).toBe(0);
  });

  it('the list of systems has only id, name, slug, excerpt and thumbnail', async () => {
    await send('patch', at(''), admin, { introduction: { excerpt: 'A test system.' } });
    const row = (await send('get', '/systems?search=lists%20system')).body.data[0];
    expect(row).toEqual({ id: system.id, name: 'Lists System', slug: system.slug, excerpt: 'A test system.' });
  });

  it("a system no longer carries roles and races; they come from their own routes", async () => {
    const res = await send('get', at(''));
    expect(res.body.data).not.toHaveProperty('character');
    const roles = (await send('get', at('/roles'))).body.data;
    expect(roles[0]).toEqual({
      id: expect.any(String),
      name: 'Wizard',
      slug: 'wizard',
      hitDie: 6,
      primaryAbilities: expect.objectContaining({ abilities: expect.any(Array) }),
      powerSystems: [(await spellcasting(system)).id]
    });
    // The navigation reads them straight from roles and races
    const navigation = (await send('get', at('/navigation'))).body.data.navigation;
    expect(navigation.find((section: { slug: string }) => section.slug === 'roles').children[0]).toMatchObject({ name: 'Wizard', slug: 'wizard' });
  });

  it('a subrace with no size shows its parent\'s sizes', async () => {
    const medium = await listItemId(system, 'sizes', 'Medium');
    await send('post', at('/races'), admin, { name: 'Elf', size: { options: [medium] } });
    const elf = (await send('get', at('/races/elf'))).body.data;
    await send('post', at('/races'), admin, { name: 'Wood Elf', parentRace: elf.id });
    const rows = (await send('get', at('/races'))).body.data;
    const wood = rows.find((race: { slug: string }) => race.slug === 'wood-elf');
    expect(wood).toMatchObject({ parentRace: { id: elf.id, name: 'Elf', slug: 'elf' }, sizes: [{ id: medium, name: 'Medium' }] });
    expect(wood).not.toHaveProperty('traits');
  });
});

describe('GET /systems/:systemSlug/lists', () => {
  it('returns the kinds asked for, grouped by kind', async () => {
    const res = await send('get', at('/lists?kinds=sizes,conditions'));
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.data).sort()).toEqual(['conditions', 'sizes']);
    expect(res.body.data.sizes.map((item: { name: string }) => item.name)).toEqual(
      (await send('get', at('/lists/sizes'))).body.data.map((item: { name: string }) => item.name)
    );
    expect(res.body.data.sizes.every((item: { kind: string }) => item.kind === 'sizes')).toBe(true);
  });

  it('returns every kind without kinds', async () => {
    const { SYSTEM_LIST_KINDS } = require('../utils/systemListKinds');
    const res = await send('get', at('/lists'));
    expect(Object.keys(res.body.data).sort()).toEqual([...SYSTEM_LIST_KINDS].sort());
  });

  it('refuses unknown kinds, naming them', async () => {
    const res = await send('get', at('/lists?kinds=sizes,spaceships'));
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/spaceships/);
    expect((await send('get', '/systems/no-such-system/lists')).status).toBe(404);
  });
});

it('a list of 300 powers with full descriptions stays under 150 KB', async () => {
  const heavy = await createSystem(admin, 'Heavy Powers');
  const sc = await spellcasting(heavy);
  const action = await listItemId(heavy, 'time-units', 'Action');
  const minute = await listItemId(heavy, 'time-units', 'Minute');
  // About the size of a long 5e spell
  const description = `<p>${'Flames leap from your hands and wash over the area, scorching every creature in it. '.repeat(20)}</p>`;
  const higherTiers = `<p>${'The damage increases by 1d6 for each spell slot level above 1. '.repeat(6)}</p>`;
  await Power.insertMany(
    Array.from({ length: 300 }, (_, index) => ({
      name: `Power ${String(index).padStart(3, '0')}`,
      slug: `power-${index}`,
      powerSystem: new Types.ObjectId(sc.id),
      tier: (index % 9) + 1,
      category: new Types.ObjectId(sc.categories[index % sc.categories.length].id),
      castingTime: { amount: 1, unit: new Types.ObjectId(action) },
      range: { type: 'distance', distance: 60, unit: 'distance' },
      duration: { type: 'time', amount: 1, unit: new Types.ObjectId(minute), concentration: true },
      components: sc.components.map((component: { id: string }) => ({ component: new Types.ObjectId(component.id), details: 'a bit of fleece' })),
      description,
      higherTiers,
      system: new Types.ObjectId(heavy.id)
    }))
  );

  const res = await send('get', `/systems/${heavy.slug}/powers`);
  expect(res.body.results).toBe(300);
  const kilobytes = Buffer.byteLength(res.text) / 1024;
  expect(kilobytes).toBeLessThan(150);
  // The full records would have been several times that
  const full = await Power.find({ system: heavy.id }).lean();
  expect(Buffer.byteLength(JSON.stringify(full)) / 1024).toBeGreaterThan(kilobytes * 3);
});
