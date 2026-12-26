import { createAdmin, createSystem, createUser, listItemId, send, spellcasting, TestSystem, TestUser } from './helpers';

/**
 * Create, read, list, update and delete for every system entity, and the
 * same writes refused when signed out (401) or as a normal user (403).
 */

type Body = Record<string, unknown>;
type Entity = Record<string, unknown> & { id: string; name: string };

interface Context {
  system: TestSystem;
  sc: { id: string; slug: string; labels: Body; rules: Body; categories: Array<{ id: string }> };
  gearCategory: string;
  featCategory: string;
  action: string;
}

interface EntitySpec {
  name: string;
  collection: (ctx: Context) => string; // Path of the list, after /api/v1
  create: (ctx: Context) => Body;
  // An item's path within the collection: its slug, or its id for features
  itemKey: (entity: Entity) => string;
  update: Body;
}

// Every response has the record or list in data (ApiItemResponse, ApiListResponse)
const one = (body: Body) => body.data as Entity;
const many = (body: Body) => body.data as Entity[];

const SPECS: EntitySpec[] = [
  {
    name: 'race',
    collection: ({ system }) => `/systems/${system.slug}/races`,
    create: () => ({ name: 'Dwarf' }),
    itemKey: (entity) => entity.slug as string,
    update: { introduction: '<p>Sturdy.</p>' }
  },
  {
    name: 'role',
    collection: ({ system }) => `/systems/${system.slug}/roles`,
    create: () => ({ name: 'Fighter', hitDie: 10 }),
    itemKey: (entity) => entity.slug as string,
    update: { introduction: '<p>Martial.</p>' }
  },
  {
    name: 'subrole',
    collection: ({ system }) => `/systems/${system.slug}/roles/wizard/subroles`,
    create: () => ({ name: 'Evoker' }),
    itemKey: (entity) => entity.slug as string,
    update: { introduction: '<p>Blasts.</p>' }
  },
  {
    name: 'feature',
    collection: ({ system }) => `/systems/${system.slug}/roles/wizard/features`,
    create: () => ({ name: 'Arcane Recovery', level: 1 }),
    itemKey: (entity) => entity.id,
    update: { description: '<p>Regain slots.</p>' }
  },
  {
    name: 'trait',
    collection: ({ system }) => `/systems/${system.slug}/traits`,
    create: () => ({ name: 'Darkvision' }),
    itemKey: (entity) => entity.slug as string,
    update: { description: '<p>See in the dark.</p>' }
  },
  {
    name: 'feat',
    collection: ({ system }) => `/systems/${system.slug}/feats`,
    create: ({ featCategory }) => ({ name: 'Alert', category: featCategory }),
    itemKey: (entity) => entity.slug as string,
    update: { introduction: '<p>Always ready.</p>' }
  },
  {
    name: 'background',
    collection: ({ system }) => `/systems/${system.slug}/backgrounds`,
    create: () => ({ name: 'Sage' }),
    itemKey: (entity) => entity.slug as string,
    update: { introduction: '<p>Studious.</p>' }
  },
  {
    name: 'equipment',
    collection: ({ system }) => `/systems/${system.slug}/equipment`,
    create: ({ gearCategory }) => ({ name: 'Rope', type: 'gear', gear: { category: gearCategory } }),
    itemKey: (entity) => entity.slug as string,
    update: { description: '<p>Fifty feet.</p>' }
  },
  {
    name: 'language',
    collection: ({ system }) => `/systems/${system.slug}/languages`,
    create: () => ({ name: 'Gutter Speak' }),
    itemKey: (entity) => entity.slug as string,
    update: { description: '<p>Spoken in alleys.</p>' }
  },
  {
    name: 'power system',
    collection: ({ system }) => `/systems/${system.slug}/power-systems`,
    create: ({ sc }) => ({
      name: 'Psionics',
      labels: { ...sc.labels, tierZero: '' },
      rules: { ...sc.rules, ritual: { enabled: false, label: 'Ritual' } },
      maxTier: 5,
      resourceTables: []
    }),
    itemKey: (entity) => entity.slug as string,
    update: { description: '<p>Mind over matter.</p>' }
  },
  {
    name: 'power',
    collection: ({ system }) => `/systems/${system.slug}/powers`,
    create: ({ sc, action }) => ({
      powerSystem: sc.id,
      name: 'Magic Missile',
      tier: 1,
      category: sc.categories[0].id,
      castingTime: { amount: 1, unit: action },
      range: { type: 'distance', distance: 120, unit: 'distance' },
      duration: { type: 'instantaneous' }
    }),
    itemKey: (entity) => entity.slug as string,
    update: { description: '<p>Three darts.</p>' }
  },
  {
    name: 'track',
    collection: ({ system }) => `/systems/${system.slug}/tracks`,
    create: () => ({ name: 'Sanity', min: 0, max: 20, start: 20, direction: 'down-is-worse' }),
    itemKey: (entity) => entity.slug as string,
    update: { description: '<p>Hold it together.</p>' }
  }
];

let admin: TestUser;
let user: TestUser;
let ctx: Context;

beforeAll(async () => {
  admin = await createAdmin();
  user = await createUser();
  const system = await createSystem(admin, 'Crud System');
  // Subroles and features belong to a role
  await send('post', `/systems/${system.slug}/roles`, admin, { name: 'Wizard', hitDie: 6 });
  ctx = {
    system,
    sc: await spellcasting(system),
    gearCategory: await listItemId(system, 'gear-categories'),
    featCategory: await listItemId(system, 'feat-categories'),
    action: await listItemId(system, 'time-units', 'Action')
  };
});

describe.each(SPECS)('$name', (spec) => {
  it('can be created, read, listed, updated and deleted', async () => {
    const collection = spec.collection(ctx);

    const created = await send('post', collection, admin, spec.create(ctx));
    expect(created.status).toBe(201);
    const entity = one(created.body);
    expect(entity.name).toBe(spec.create(ctx).name);
    const item = `${collection}/${spec.itemKey(entity)}`;

    const read = await send('get', item);
    expect(read.status).toBe(200);
    expect(one(read.body).id).toBe(entity.id);

    const listed = await send('get', collection);
    expect(listed.status).toBe(200);
    expect(many(listed.body).map((entry) => entry.id)).toContain(entity.id);

    const updated = await send('patch', item, admin, spec.update);
    expect(updated.status).toBe(200);
    const [field, value] = Object.entries(spec.update)[0];
    expect(one(updated.body)[field]).toBe(value);

    const deleted = await send('delete', item, admin);
    expect(deleted.status).toBe(204);
    expect((await send('get', item)).status).toBe(404);
  });

  it('refuses writes when signed out (401) or as a normal user (403)', async () => {
    const collection = spec.collection(ctx);
    // Something to update and delete
    const entity = one((await send('post', collection, admin, spec.create(ctx))).body);
    const item = `${collection}/${spec.itemKey(entity)}`;

    for (const [as, status] of [
      [null, 401],
      [user, 403]
    ] as const) {
      expect((await send('post', collection, as, spec.create(ctx))).status).toBe(status);
      expect((await send('patch', item, as, spec.update)).status).toBe(status);
      expect((await send('delete', item, as)).status).toBe(status);
    }
    // Still there
    expect((await send('get', item)).status).toBe(200);
    await send('delete', item, admin);
  });
});

describe('system-wide writes', () => {
  it('refuse signed-out (401) and normal-user (403) requests', async () => {
    const { slug } = ctx.system;
    const writes: Array<['post' | 'patch' | 'put' | 'delete', string, Body]> = [
      ['post', '/systems', { name: 'Not Allowed' }],
      ['patch', `/systems/${slug}`, { name: 'Renamed' }],
      ['delete', `/systems/${slug}`, {}],
      ['put', `/systems/${slug}/lists/conditions`, { items: [] }],
      ['put', `/systems/${slug}/abilities`, { items: [] }],
      ['put', `/systems/${slug}/skills`, { items: [] }]
    ];
    for (const [method, path, body] of writes) {
      expect({ path, status: (await send(method, path, null, body)).status }).toEqual({ path, status: 401 });
      expect({ path, status: (await send(method, path, user, body)).status }).toEqual({ path, status: 403 });
    }
    expect((await send('get', `/systems/${slug}`)).body.data.name).toBe('Crud System');
  });
});
