import { abilityId, createAdmin, createSystem, listItemId, listItems, send, spellcasting, TestSystem, TestUser } from './helpers';

/**
 * Lineage options, race traits and feature options with real mechanics, for
 * the 2024 species and classes: Elf (three lineages), Dragonborn, Tiefling
 * and the Cleric's Divine Order.
 */

let admin: TestUser;
let system: TestSystem;
const at = (path: string) => `/systems/${system.slug}${path}`;
const ids: Record<string, string> = {};

const newPower = async (name: string, tier: number) => {
  const sc = await spellcasting(system);
  const res = await send('post', at('/powers'), admin, {
    powerSystem: sc.id,
    name,
    tier,
    category: sc.categories[0].id,
    castingTime: { amount: 1, unit: ids.action },
    range: { type: 'self' },
    duration: { type: 'instantaneous' }
  });
  if (res.status !== 201) throw new Error(`${name}: ${JSON.stringify(res.body)}`);
  return res.body.data.id as string;
};

// The 2024 Elven Lineage: Drow sees farther and casts with a chosen ability, Wood Elf walks faster
const elvenLineage = async (overrides: Record<string, unknown> = {}) => {
  const sc = await spellcasting(system);
  const casting = { withoutResource: true, ability: 'choice', uses: { amount: { type: 'fixed', value: 1 }, recharge: ids.longRest } };
  return {
    name: 'Elven Lineage',
    castingAbilities: [abilityId(system, 'Intelligence'), abilityId(system, 'Wisdom'), abilityId(system, 'Charisma')],
    options: [
      {
        name: 'Drow',
        senses: [{ sense: ids.darkvision, range: 120 }],
        levels: [
          { level: 1, text: 'Dancing Lights cantrip.' },
          {
            level: 3,
            text: 'Faerie Fire once per Long Rest.',
            powerGrants: [{ type: 'fixed', powerSystem: sc.id, powers: [{ power: ids.faerieFire }], alwaysPrepared: true, casting }]
          }
        ]
      },
      { name: 'High Elf', levels: [{ level: 1, text: 'Prestidigitation cantrip.' }] },
      { name: 'Wood Elf', movement: [{ movementType: ids.walk, speed: 35, order: 0 }], levels: [{ level: 1, text: 'Druidcraft cantrip.' }] }
    ],
    ...overrides
  };
};

beforeAll(async () => {
  admin = await createAdmin();
  system = await createSystem(admin, 'Option Effects');
  ids.action = await listItemId(system, 'time-units', 'Action');
  ids.darkvision = await listItemId(system, 'sense-types', 'Darkvision');
  ids.walk = await listItemId(system, 'movement-types', 'Walk');
  ids.longRest = await listItemId(system, 'recharges', 'Long Rest');
  ids.faerieFire = await newPower('Faerie Fire', 1);
  for (const name of ['Acid', 'Fire', 'Poison', 'Necrotic']) ids[name] = await listItemId(system, 'damage-types', name);
});

describe('Elf: three lineages with senses, movement and a casting ability choice', () => {
  it('stores and returns each option\'s mechanics, and the lineage\'s casting abilities', async () => {
    const res = await send('post', at('/races'), admin, {
      name: 'Elf',
      senses: [{ sense: ids.darkvision, range: 60 }],
      movement: [{ movementType: ids.walk, speed: 30, order: 0 }],
      lineages: [await elvenLineage()]
    });
    expect(res.status).toBe(201);
    const lineage = res.body.data.lineages[0];
    expect(lineage.castingAbilities.map((ability: { name: string }) => ability.name)).toEqual(['Intelligence', 'Wisdom', 'Charisma']);
    const [drow, highElf, woodElf] = lineage.options;
    expect(drow.senses).toEqual([{ sense: expect.objectContaining({ id: ids.darkvision, name: 'Darkvision' }), range: 120 }]);
    expect(drow.levels[1].powerGrants[0].casting.ability).toBe('choice');
    expect(woodElf.movement).toEqual([expect.objectContaining({ movementType: expect.objectContaining({ name: 'Walk' }), speed: 35 })]);
    expect(highElf).toMatchObject({ resistances: [], senses: [], movement: [], proficiencies: [] });
  });

  it("a lineage grant's casting ability is 'choice' or one of the lineage's", async () => {
    const sc = await spellcasting(system);
    const lineage = await elvenLineage();
    const drow = (lineage.options as Array<Record<string, unknown>>)[0];
    (drow.levels as Array<Record<string, unknown>>)[1].powerGrants = [
      {
        type: 'fixed',
        powerSystem: sc.id,
        powers: [{ power: ids.faerieFire }],
        alwaysPrepared: true,
        casting: { withoutResource: true, ability: abilityId(system, 'Strength') }
      }
    ];
    const res = await send('patch', at('/races/elf'), admin, { lineages: [lineage] });
    expect(res.status).toBe(400);
    expect(res.body.errors[0].field).toBe('lineages.0.options.0.levels.1.powerGrants');
    expect(res.body.message).toMatch(/"choice" or one of the lineage's casting abilities/);
  });

  it('refuses unknown option fields, at their path', async () => {
    const lineage = await elvenLineage();
    (lineage.options as Array<Record<string, unknown>>)[2].speed = 35;
    const res = await send('patch', at('/races/elf'), admin, { lineages: [lineage] });
    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual([{ field: 'lineages.0.options.2.speed', message: '"Elven Lineage" option 3: unknown field speed' }]);
  });

  it("keeps a sense, a movement type or a casting ability a lineage uses from being deleted", async () => {
    const senses = (await listItems(system, 'sense-types')).filter((item) => item.name !== 'Darkvision');
    // The race's own Darkvision uses it too: take it off first, so only the lineage holds it
    await send('patch', at('/races/elf'), admin, { senses: [] });
    let res = await send('put', at('/lists/sense-types'), admin, { items: senses.map(({ id, name }) => ({ id, name })) });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/race lineage options \(senses\): Elf/);

    const abilities = system.gameplay.abilities.filter((ability) => ability.name !== 'Charisma');
    res = await send('put', at('/abilities'), admin, {
      items: abilities.map(({ id, name }) => ({ id, name, abbr: name.slice(0, 3).toUpperCase() }))
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/race lineages \(casting abilities\): Elf/);
  });
});

describe('Dragonborn and Tiefling: resistances by lineage, trait uses and choices', () => {
  it('Dragonborn: each ancestry resists its damage; Breath Weapon has uses and a shape choice', async () => {
    const trait = (await send('post', at('/traits'), admin, { name: 'Breath Weapon' })).body.data;
    const res = await send('post', at('/races'), admin, {
      name: 'Dragonborn',
      traits: [
        {
          trait: trait.id,
          uses: { amount: { type: 'proficiencyBonus' }, recharge: ids.longRest },
          choices: [
            { name: 'Shape', count: { type: 'fixed', value: 1 }, options: [{ name: '15-foot Cone' }, { name: '30-foot Line' }] }
          ]
        }
      ],
      lineages: [
        {
          name: 'Draconic Ancestry',
          options: [
            { name: 'Black', resistances: [{ damageType: ids.Acid }], levels: [] },
            { name: 'Red', resistances: [{ damageType: ids.Fire }], levels: [] }
          ]
        }
      ]
    });
    expect(res.status).toBe(201);
    const race = res.body.data;
    expect(race.traits[0].uses).toEqual({ amount: { type: 'proficiencyBonus' }, recharge: { id: ids.longRest, name: 'Long Rest', slug: 'long-rest' } });
    expect(race.traits[0].choices[0].options.map((option: { name: string }) => option.name)).toEqual(['15-foot Cone', '30-foot Line']);
    expect(race.lineages[0].options[0].resistances).toEqual([{ damageType: expect.objectContaining({ name: 'Acid' }) }]);

    // Acid can't leave the damage types while Black Dragonborn resists it
    const damageTypes = (await listItems(system, 'damage-types')).filter((item) => item.name !== 'Acid');
    const refused = await send('put', at('/lists/damage-types'), admin, { items: damageTypes.map(({ id, name }) => ({ id, name })) });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/race lineage options \(resistances\): Dragonborn/);
  });

  it('Tiefling: a trait\'s uses can\'t count a class table column (a race has none)', async () => {
    const trait = (await send('post', at('/traits'), admin, { name: 'Otherworldly Presence' })).body.data;
    const res = await send('post', at('/races'), admin, {
      name: 'Tiefling',
      traits: [{ trait: trait.id, uses: { amount: { type: 'column', column: '64b000000000000000000000' }, recharge: ids.longRest } }],
      lineages: [
        {
          name: 'Fiendish Legacy',
          castingAbilities: [abilityId(system, 'Intelligence'), abilityId(system, 'Wisdom'), abilityId(system, 'Charisma')],
          options: [
            { name: 'Abyssal', resistances: [{ damageType: ids.Poison }], levels: [] },
            { name: 'Chthonic', resistances: [{ damageType: ids.Necrotic }], levels: [] },
            { name: 'Infernal', resistances: [{ damageType: ids.Fire }], levels: [] }
          ]
        }
      ]
    });
    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual([{ field: 'traits.0.uses', message: 'uses.amount: there are no class table columns to count' }]);

    const ok = await send('post', at('/races'), admin, {
      name: 'Tiefling',
      traits: [{ trait: trait.id, uses: { amount: { type: 'fixed', value: 1 }, recharge: ids.longRest } }],
      lineages: [
        {
          name: 'Fiendish Legacy',
          options: [
            { name: 'Abyssal', resistances: [{ damageType: ids.Poison }], levels: [] },
            { name: 'Infernal', resistances: [{ damageType: ids.Fire }], levels: [] }
          ]
        }
      ]
    });
    expect(ok.status).toBe(201);
    expect(ok.body.data.lineages[0].options[1].resistances[0].damageType.name).toBe('Fire');
  });
});

describe("Divine Order: a feature option's grants", () => {
  let featureId: string;

  it('Protector grants Martial weapons and Heavy armor training', async () => {
    await send('post', at('/roles'), admin, { name: 'Cleric', hitDie: 8 });
    const martial = await listItemId(system, 'weapon-proficiencies', 'Martial Weapons');
    const heavy = await listItemId(system, 'armor-proficiencies', 'Heavy Armor');
    const res = await send('post', at('/roles/cleric/features'), admin, {
      name: 'Divine Order',
      level: 1,
      choices: [
        {
          name: 'Divine Order',
          count: { type: 'fixed', value: 1 },
          options: [
            {
              name: 'Protector',
              proficiencies: [
                { category: 'weapon', type: 'fixed', options: [martial] },
                { category: 'armor', type: 'fixed', options: [heavy] }
              ]
            },
            { name: 'Thaumaturge', description: '<p>One extra cantrip.</p>' }
          ]
        }
      ]
    });
    expect(res.status).toBe(201);
    featureId = res.body.data.id;
    const protector = res.body.data.choices[0].options[0];
    expect(protector.proficiencies.map((grant: { options: Array<{ name: string }> }) => grant.options[0].name)).toEqual([
      'Martial Weapons',
      'Heavy Armor'
    ]);
    expect(res.body.data.choices[0].options[1]).toMatchObject({ proficiencies: [], featGrants: [], powerGrants: [] });

    // Heavy Armor can't leave its list while Protector grants it
    const armor = (await listItems(system, 'armor-proficiencies')).filter((item) => item.name !== 'Heavy Armor');
    const refused = await send('put', at('/lists/armor-proficiencies'), admin, { items: armor.map(({ id, name }) => ({ id, name })) });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/feature options: Divine Order/);
  });

  it('refuses unknown fields on an option', async () => {
    const res = await send('patch', at(`/roles/cleric/features/${featureId}`), admin, {
      choices: [{ name: 'Divine Order', count: { type: 'fixed', value: 1 }, options: [{ name: 'Protector', armorTraining: 'heavy' }, { name: 'Thaumaturge' }] }]
    });
    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual([
      { field: 'choices.0.options.0.armorTraining', message: 'Choice "Divine Order", option 1: unknown field armorTraining' }
    ]);
  });

  it("an option's feat and power grants keep the feat and power from being deleted, and count for the max level", async () => {
    const sc = await spellcasting(system);
    const category = await listItemId(system, 'feat-categories');
    const feat = (await send('post', at('/feats'), admin, { name: 'Healer', category })).body.data;
    const power = await newPower('Spare the Dying', 0);
    const res = await send('patch', at(`/roles/cleric/features/${featureId}`), admin, {
      choices: [
        {
          name: 'Divine Order',
          count: { type: 'fixed', value: 1 },
          options: [
            { name: 'Protector', featGrants: [{ type: 'fixed', feats: [feat.id] }] },
            {
              name: 'Thaumaturge',
              powerGrants: [{ type: 'fixed', powerSystem: sc.id, powers: [{ power, minLevel: 15 }], alwaysPrepared: true }]
            }
          ]
        }
      ]
    });
    expect(res.status).toBe(200);
    expect(res.body.data.choices[0].options[0].featGrants[0].feats[0].name).toBe('Healer');

    let refused = await send('delete', at('/feats/healer'), admin);
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/feature options \(feat grants\): Divine Order/);
    refused = await send('delete', at('/powers/spare-the-dying'), admin);
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/feature options \(power grants\): Divine Order/);
    refused = await send('patch', at(''), admin, { gameplay: { maxLevel: 10 } });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/Granted powers: feature options \(power grants\): Divine Order/);
  });
});
