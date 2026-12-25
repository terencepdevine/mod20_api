import { abilityId, createAdmin, createSystem, listItemId, listItems, send, spellcasting, TestSystem, TestUser } from './helpers';

/**
 * Records point only at their own system's records, and what's in use
 * can't be deleted.
 */

let admin: TestUser;
let a: TestSystem;
let b: TestSystem;

const castingFor = (powerSystem: { id: string; resourceTables: Array<{ id: string }> }, ability: string) => ({
  powerSystem: powerSystem.id,
  ability,
  startLevel: 1,
  resourceTable: powerSystem.resourceTables[0].id,
  prepared: { type: 'fixed', value: 4 },
  changePrepared: { when: 'longRest', count: 'any' },
  ritual: 'none',
  focus: [],
  book: false
});

beforeAll(async () => {
  admin = await createAdmin();
  a = await createSystem(admin, 'References A');
  b = await createSystem(admin, 'References B');
});

describe("references to another system's records", () => {
  it('are refused, while the same request with its own records works', async () => {
    let count = 0;
    const at = (path: string) => `/systems/${a.slug}${path}`;
    // Each request built with the records of `from`: the other system, or its own
    const requests: Array<[string, (from: TestSystem) => Promise<{ status: number }>]> = [
      [
        'race trait',
        async (from) => {
          const trait = (await send('post', `/systems/${from.slug}/traits`, admin, { name: `Trait ${++count}` })).body.data;
          return send('post', at('/races'), admin, { name: `Race ${++count}`, traits: [{ trait: trait.id }] });
        }
      ],
      [
        'race creature type',
        async (from) =>
          send('post', at('/races'), admin, { name: `Race ${++count}`, creatureType: await listItemId(from, 'creature-types') })
      ],
      [
        'race resistance',
        async (from) =>
          send('post', at('/races'), admin, { name: `Race ${++count}`, resistances: [{ damageType: await listItemId(from, 'damage-types') }] })
      ],
      [
        'role saving throw',
        async (from) => send('post', at('/roles'), admin, { name: `Role ${++count}`, hitDie: 8, savingThrows: [abilityId(from, 'Dexterity')] })
      ],
      [
        'role casting',
        async (from) =>
          send('post', at('/roles'), admin, {
            name: `Role ${++count}`,
            hitDie: 8,
            casting: [castingFor(await spellcasting(from), abilityId(a, 'Charisma'))]
          })
      ],
      [
        'background feat grant',
        async (from) => {
          const category = await listItemId(from, 'feat-categories');
          const feat = (await send('post', `/systems/${from.slug}/feats`, admin, { name: `Feat ${++count}`, category })).body.data;
          return send('post', at('/backgrounds'), admin, { name: `Background ${++count}`, featGrants: [{ type: 'fixed', feats: [feat.id] }] });
        }
      ],
      [
        'feat category',
        async (from) => send('post', at('/feats'), admin, { name: `Feat ${++count}`, category: await listItemId(from, 'feat-categories') })
      ],
      [
        'equipment category',
        async (from) =>
          send('post', at('/equipment'), admin, {
            name: `Item ${++count}`,
            type: 'gear',
            gear: { category: await listItemId(from, 'gear-categories') }
          })
      ],
      [
        'system hit point ability',
        async (from) => send('patch', `/systems/${a.slug}`, admin, { gameplay: { hitPointAbility: abilityId(from, 'Constitution') } })
      ]
    ];
    for (const [label, request] of requests) {
      expect({ label, status: (await request(b)).status }).toEqual({ label, status: 400 });
      expect({ label, ok: [200, 201].includes((await request(a)).status) }).toEqual({ label, ok: true });
    }
  });
});

describe('deleting something in use', () => {
  it('is refused, naming what uses it', async () => {
    const at = (path: string) => `/systems/${a.slug}${path}`;
    const featCategories = await listItems(a, 'feat-categories');
    await send('post', at('/feats'), admin, { name: 'Alert', category: featCategories[0].id });
    const feat = (await send('get', at('/feats/alert'))).body.data;
    const sc = await spellcasting(a);
    await send('post', at('/backgrounds'), admin, { name: 'Sage', featGrants: [{ type: 'fixed', feats: [feat.id] }] });
    await send('post', at('/roles'), admin, {
      name: 'Wizard',
      hitDie: 6,
      casting: [castingFor(sc, abilityId(a, 'Intelligence'))],
      savingThrows: [abilityId(a, 'Intelligence')]
    });
    const action = await listItemId(a, 'time-units', 'Action');
    const power = (
      await send('post', at('/powers'), admin, {
        powerSystem: sc.id,
        name: 'Shield',
        tier: 1,
        category: sc.categories[0].id,
        castingTime: { amount: 1, unit: action },
        range: { type: 'self' },
        duration: { type: 'instantaneous' }
      })
    ).body.data;
    await send('post', at('/roles/wizard/features'), admin, {
      name: 'Signature Spell',
      level: 1,
      powerGrants: [{ type: 'fixed', powerSystem: sc.id, alwaysPrepared: true, powers: [{ power: power.id }] }]
    });

    const refused = (label: string, res: { status: number; body: { message?: string } }, uses: RegExp) => {
      expect({ label, status: res.status }).toEqual({ label, status: 400 });
      expect({ label, message: res.body.message }).toEqual({ label, message: expect.stringMatching(uses) });
    };
    refused('feat granted by a background', await send('delete', at('/feats/alert'), admin), /Sage/);
    refused('power granted by a feature', await send('delete', at('/powers/shield'), admin), /Signature Spell/);
    refused('power system cast by a role', await send('delete', at(`/power-systems/${sc.slug}`), admin), /Wizard/);
    refused(
      'list item used by a feat',
      await send('put', at('/lists/feat-categories'), admin, { items: featCategories.slice(1).map(({ id, name }) => ({ id, name })) }),
      /Alert/
    );
    const abilities = a.gameplay.abilities.filter((ability) => ability.name !== 'Intelligence');
    refused(
      'ability used as a saving throw',
      await send('put', at('/abilities'), admin, {
        items: abilities.map(({ id, name }) => ({ id, name, abbr: name.slice(0, 3).toUpperCase() }))
      }),
      /Wizard/
    );
    const languages = (await send('get', at('/languages'))).body.data as Array<{ name: string; slug: string }>;
    const common = languages.find((language) => language.name === 'Common');
    refused('language in the starting languages', await send('delete', at(`/languages/${common?.slug}`), admin), /starting languages/i);

    // Still there
    expect((await send('get', at('/feats/alert'))).status).toBe(200);
    expect((await send('get', at('/powers/shield'))).status).toBe(200);
  });
});
