// First: uploads go to a temporary public/ folder
import './setup/tempWorkingDir';
import sharp from 'sharp';
import app from '../app';
import { SYSTEM_LIST_KINDS } from '../utils/systemListKinds';
import { createAdmin, createSystem, listItemId, send, sendFile, spellcasting, TestSystem, TestUser } from './helpers';

/**
 * Every GET route answers in the one shape (ApiItemResponse or
 * ApiListResponse), with `id` and never `_id` or `__v` at any depth.
 */

// Express's route table, to count the GET routes the app really has
interface Layer {
  route?: { path: string; methods: Record<string, boolean> };
  name?: string;
  handle: { stack?: Layer[] };
}
// The catch-all '/{*path}' (app.ts's 404 for unknown paths) isn't a GET route of its own
const countGetRoutes = (stack: Layer[]): number =>
  stack.reduce(
    (count, layer) =>
      count +
      (layer.route?.methods.get && layer.route.path !== '/{*path}' ? 1 : 0) +
      (layer.name === 'router' && layer.handle.stack ? countGetRoutes(layer.handle.stack) : 0),
    0
  );

// Every path of an object where a key is _id or __v
const underscoreKeys = (value: unknown, at = ''): string[] => {
  if (Array.isArray(value)) return value.flatMap((item, index) => underscoreKeys(item, `${at}[${index}]`));
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, child]) =>
    key === '_id' || key === '__v' ? [`${at}.${key}`] : underscoreKeys(child, `${at}.${key}`)
  );
};

let admin: TestUser;
let system: TestSystem;
const ids: Record<string, string> = {};

beforeAll(async () => {
  admin = await createAdmin();
  system = await createSystem(admin, 'Shape System');
  const at = (path: string) => `/systems/${system.slug}${path}`;
  const sc = await spellcasting(system);
  const action = await listItemId(system, 'time-units', 'Action');

  // A little of everything, with nested and populated records
  const trait = (await send('post', at('/traits'), admin, { name: 'Darkvision' })).body.data;
  await send('post', at('/races'), admin, {
    name: 'Elf',
    traits: [{ trait: trait.id }],
    lore: [{ title: 'History', body: '<p>Old.</p>', order: 0 }],
    lineages: [
      {
        name: 'Elven Lineage',
        options: [
          { name: 'Drow', levels: [{ level: 1, text: 'Dancing Lights' }] },
          { name: 'High Elf', levels: [{ level: 1, text: 'Light' }] }
        ]
      }
    ]
  });
  await send('post', at('/roles'), admin, { name: 'Wizard', hitDie: 6, columns: [{ name: 'Cantrips', format: 'number', values: Array(20).fill('3') }] });
  await send('post', at('/roles/wizard/subroles'), admin, { name: 'Evoker' });
  const power = (
    await send('post', at('/powers'), admin, {
      powerSystem: sc.id,
      name: 'Magic Missile',
      tier: 1,
      category: sc.categories[0].id,
      castingTime: { amount: 1, unit: action },
      range: { type: 'self' },
      duration: { type: 'instantaneous' }
    })
  ).body.data;
  const grant = { type: 'fixed', powerSystem: sc.id, alwaysPrepared: true, powers: [{ power: power.id, minLevel: 3 }] };
  ids.roleFeature = (await send('post', at('/roles/wizard/features'), admin, { name: 'Arcane Recovery', level: 1, powerGrants: [grant] })).body.data.id;
  ids.subroleFeature = (await send('post', at('/roles/wizard/subroles/evoker/features'), admin, { name: 'Sculpt Spells', level: 3 })).body.data.id;
  await send('post', at('/feats'), admin, { name: 'Alert', category: await listItemId(system, 'feat-categories') });
  ids.featFeature = (await send('post', at('/feats/alert/features'), admin, { name: 'Initiative' })).body.data.id;
  await send('post', at('/backgrounds'), admin, { name: 'Sage' });
  ids.backgroundFeature = (await send('post', at('/backgrounds/sage/features'), admin, { name: 'Researcher' })).body.data.id;
  await send('post', at('/equipment'), admin, { name: 'Rope', type: 'gear', gear: { category: await listItemId(system, 'gear-categories') } });
  await send('post', at('/tracks'), admin, {
    name: 'Sanity',
    min: 0,
    max: 20,
    start: 20,
    direction: 'down-is-worse',
    thresholds: [{ name: 'Shaken', from: 0, to: 10 }]
  });
  await send('post', at('/languages'), admin, { name: 'Gutter Speak' });

  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).png().toBuffer();
  ids.image = (await sendFile('/images', admin, { field: 'image', content: png, filename: 'a.png', contentType: 'image/png' }, { system: system.id })).body.data.id;
  await sendFile('/pdfs/upload', admin, { field: 'pdf', content: Buffer.from('%PDF-1.4\n%%EOF'), filename: 's.pdf' }, { system: system.id });
  ids.media = (await sendFile('/media', admin, { field: 'file', content: png, filename: 'm.png' }, { system: system.id })).body.data.id;
  await send('patch', `/media/${ids.media}`, admin, { tags: ['Maps'] });
});

// Every GET route, as [path, 'item' | 'list']
const getRoutes = (): Array<[string, 'item' | 'list']> => {
  const s = `/systems/${system.slug}`;
  const ps = 'spellcasting';
  return [
    ['/systems', 'list'],
    [s, 'item'],
    [`${s}/navigation`, 'item'],
    [`${s}/introduction`, 'item'],
    [`${s}/roles`, 'list'],
    [`${s}/roles/wizard`, 'item'],
    [`${s}/roles/wizard/features`, 'list'],
    [`${s}/roles/wizard/features/${ids.roleFeature}`, 'item'],
    [`${s}/roles/wizard/subroles`, 'list'],
    [`${s}/roles/wizard/subroles/evoker`, 'item'],
    [`${s}/roles/wizard/subroles/evoker/features`, 'list'],
    [`${s}/roles/wizard/subroles/evoker/features/${ids.subroleFeature}`, 'item'],
    [`${s}/races`, 'list'],
    [`${s}/races/elf`, 'item'],
    [`${s}/lists`, 'item'],
    [`${s}/lists/conditions`, 'list'],
    [`${s}/traits`, 'list'],
    [`${s}/traits/darkvision`, 'item'],
    [`${s}/languages`, 'list'],
    [`${s}/languages/gutter-speak`, 'item'],
    [`${s}/abilities`, 'list'],
    [`${s}/skills`, 'list'],
    [`${s}/tracks`, 'list'],
    [`${s}/tracks/sanity`, 'item'],
    [`${s}/equipment`, 'list'],
    [`${s}/equipment/rope`, 'item'],
    [`${s}/feats`, 'list'],
    [`${s}/feats/alert`, 'item'],
    [`${s}/feats/alert/features`, 'list'],
    [`${s}/feats/alert/features/${ids.featFeature}`, 'item'],
    [`${s}/backgrounds`, 'list'],
    [`${s}/backgrounds/sage`, 'item'],
    [`${s}/backgrounds/sage/features`, 'list'],
    [`${s}/backgrounds/sage/features/${ids.backgroundFeature}`, 'item'],
    [`${s}/power-systems`, 'list'],
    [`${s}/power-systems/${ps}`, 'item'],
    [`${s}/powers`, 'list'],
    [`${s}/powers/magic-missile`, 'item'],
    ['/images', 'list'],
    [`/images/${ids.image}`, 'item'],
    [`/pdfs/system/${system.id}`, 'list'],
    [`/media?systemId=${system.id}`, 'list'],
    [`/media/tags?systemId=${system.id}`, 'list'],
    [`/media/${ids.media}`, 'item'],
    ['/users/me', 'item'],
    ['/users', 'list'],
    [`/users/${admin.id}`, 'item']
  ];
};

it('covers every GET route the app has', () => {
  // Express 5 exposes the app's router as app.router (Express 4: app._router)
  const router = (app as unknown as { router: { stack: Layer[] } }).router;
  expect(getRoutes()).toHaveLength(countGetRoutes(router.stack));
});

it.each([
  ['every GET route', () => getRoutes()],
  ['every system list', () => SYSTEM_LIST_KINDS.map((kind): [string, 'list'] => [`/systems/${system.slug}/lists/${kind}`, 'list'])]
])('%s answers in the one shape, with no _id or __v', async (_label, routes) => {
  for (const [path, kind] of routes()) {
    const res = await send('get', path, admin);
    const summary = { path, status: res.status, shape: '', underscoreKeys: underscoreKeys(res.body) };
    if (kind === 'list') {
      summary.shape =
        res.body.status === 'success' && Array.isArray(res.body.data) && res.body.results === res.body.data.length && res.body.data.length > 0
          ? 'list'
          : `not a list: ${JSON.stringify(res.body).slice(0, 120)}`;
    } else {
      summary.shape =
        res.body.status === 'success' && res.body.data && !Array.isArray(res.body.data) && !('results' in res.body) && Object.keys(res.body).length === 2
          ? 'item'
          : `not an item: ${JSON.stringify(res.body).slice(0, 120)}`;
    }
    expect(summary).toEqual({ path, status: 200, shape: kind, underscoreKeys: [] });
  }
});

it('a delete is a 204 with no body', async () => {
  await send('post', `/systems/${system.slug}/traits`, admin, { name: 'Short Lived' });
  const res = await send('delete', `/systems/${system.slug}/traits/short-lived`, admin);
  expect(res.status).toBe(204);
  expect(res.text).toBe('');
});

it('refuses _id anywhere in a request body, pointing at it', async () => {
  const res = await send('post', `/systems/${system.slug}/races`, admin, {
    name: 'Gnome',
    lore: [{ _id: '64b000000000000000000000', title: 'History', body: '', order: 0 }]
  });
  expect(res.status).toBe(400);
  expect(res.body.message).toBe('Send "id", not "_id" (in lore[0])');
});

it('keeps the fields the types promise even when empty (a feat with no prerequisites)', async () => {
  const feat = (await send('get', `/systems/${system.slug}/feats/alert`)).body.data;
  expect(feat.prerequisites).toEqual({});
});
