import { abilityId, createAdmin, createSystem, listItems, send, spellcasting, TestSystem, TestUser } from './helpers';

/**
 * The power model for 2024 spells: area measurements, triggers, long ranges,
 * damage and healing effects and save effects, with Fireball, Fire Bolt,
 * Flame Strike, Lightning Bolt, Divine Smite, Cure Wounds and Project Image.
 */

let admin: TestUser;
let system: TestSystem;
let powerSystem: { id: string; categories: Array<{ id: string; name: string }> };
const at = (path: string) => `/systems/${system.slug}${path}`;
const ids: Record<string, string> = {};

const create = (fields: Record<string, unknown>) =>
  send('post', at('/powers'), admin, {
    powerSystem: powerSystem.id,
    category: powerSystem.categories[0].id,
    castingTime: { amount: 1, unit: ids.Action },
    range: { type: 'self' },
    duration: { type: 'instantaneous' },
    ...fields
  });

const fireball = () => ({
  name: 'Fireball',
  tier: 3,
  range: { type: 'distance', distance: 150, unit: 'distance' },
  area: { shape: ids.Sphere, measurements: { radius: 20 } },
  effects: [{ kind: 'damage', dice: '8d6', damageTypes: [ids.Fire], perHigherTier: '1d6' }],
  savingThrow: abilityId(system, 'Dexterity'),
  saveEffect: 'half'
});

beforeAll(async () => {
  admin = await createAdmin();
  system = await createSystem(admin, 'Power Details');
  powerSystem = await spellcasting(system);
  for (const kind of ['time-units', 'area-shapes', 'damage-types']) {
    for (const item of await listItems(system, kind)) ids[item.name] = item.id;
  }
});

describe('areas: each shape lists its measurements', () => {
  it('seeds the 2024 shapes with theirs', async () => {
    const shapes = (await send('get', at('/lists/area-shapes'))).body.data;
    expect(Object.fromEntries(shapes.map((shape: { name: string; measurements: string[] }) => [shape.name, shape.measurements]))).toEqual({
      Cone: ['length'],
      Cube: ['size'],
      Cylinder: ['radius', 'height'],
      Emanation: ['distance'],
      Line: ['length', 'width'],
      Sphere: ['radius']
    });
  });

  it('Fireball: a 20-foot-radius Sphere, 8d6 Fire plus 1d6 per higher level, half on a save', async () => {
    const res = await create(fireball());
    expect(res.status).toBe(201);
    const power = res.body.data;
    expect(power.area).toEqual({ shape: expect.objectContaining({ name: 'Sphere', measurements: ['radius'] }), measurements: { radius: 20 } });
    expect(power.range).toEqual({ type: 'distance', distance: 150, unit: 'distance' });
    expect(power.effects).toEqual([
      { kind: 'damage', dice: '8d6', addAbility: false, damageTypes: [expect.objectContaining({ name: 'Fire' })], perHigherTier: '1d6', atLevels: [] }
    ]);
    expect(power.saveEffect).toBe('half');
    // damageTypes, for filtering, comes from the effects
    expect(power.damageTypes.map((type: { name: string }) => type.name)).toEqual(['Fire']);
  });

  it('Flame Strike: a Cylinder needs both its radius and its height', async () => {
    const flameStrike = {
      name: 'Flame Strike',
      tier: 5,
      range: { type: 'distance', distance: 60, unit: 'distance' },
      effects: [
        { kind: 'damage', dice: '5d6', damageTypes: [ids.Fire], perHigherTier: '1d6' },
        { kind: 'damage', dice: '5d6', damageTypes: [ids.Radiant], perHigherTier: '1d6' }
      ],
      savingThrow: abilityId(system, 'Dexterity'),
      saveEffect: 'half'
    };
    const missing = await create({ ...flameStrike, area: { shape: ids.Cylinder, measurements: { radius: 10 } } });
    expect(missing.status).toBe(400);
    expect(missing.body.errors).toEqual([{ field: 'area.measurements.height', message: expect.stringMatching(/Cylinder's height/) }]);

    const extra = await create({ ...flameStrike, area: { shape: ids.Cylinder, measurements: { radius: 10, height: 40, width: 5 } } });
    expect(extra.status).toBe(400);
    expect(extra.body.errors[0].field).toBe('area.measurements.width');

    const res = await create({ ...flameStrike, area: { shape: ids.Cylinder, measurements: { radius: 10, height: 40 } } });
    expect(res.status).toBe(201);
    expect(res.body.data.area.measurements).toEqual({ radius: 10, height: 40 });
    expect(res.body.data.damageTypes.map((type: { name: string }) => type.name)).toEqual(['Fire', 'Radiant']);
  });

  it('Lightning Bolt: a Line 100 feet long and 5 feet wide', async () => {
    const res = await create({
      name: 'Lightning Bolt',
      tier: 3,
      area: { shape: ids.Line, measurements: { length: 100, width: 5 } },
      effects: [{ kind: 'damage', dice: '8d6', damageTypes: [ids.Lightning], perHigherTier: '1d6' }],
      savingThrow: abilityId(system, 'Dexterity'),
      saveEffect: 'half'
    });
    expect(res.status).toBe(201);
    expect(res.body.data.area.measurements).toEqual({ length: 100, width: 5 });
  });

  it("refuses to change a shape's measurements while powers use it, and allows a reorder", async () => {
    const shapes = (await send('get', at('/lists/area-shapes'))).body.data;
    const save = (cylinder: string[]) =>
      send('put', at('/lists/area-shapes'), admin, {
        items: shapes.map((shape: { id: string; name: string; measurements: string[] }) => ({
          id: shape.id,
          name: shape.name,
          measurements: shape.name === 'Cylinder' ? cylinder : shape.measurements
        }))
      });
    const removed = await save(['radius']);
    expect(removed.status).toBe(400);
    expect(removed.body.message).toMatch(/remove height from Cylinder while these powers use it: Flame Strike/);
    expect(removed.body.errors[0].field).toBe(`items.${shapes.findIndex((shape: { name: string }) => shape.name === 'Cylinder')}.measurements`);
    expect((await save(['radius', 'height', 'diameter'])).body.message).toMatch(/add diameter to Cylinder/);
    expect((await save(['height', 'radius'])).status).toBe(200);
  });

  it('custom shapes list their measurements too', async () => {
    const shapes = (await send('get', at('/lists/area-shapes'))).body.data;
    const items = shapes.map((shape: { id: string; name: string; measurements: string[] }) => ({
      id: shape.id,
      name: shape.name,
      measurements: shape.measurements
    }));
    const none = await send('put', at('/lists/area-shapes'), admin, { items: [...items, { name: 'Ring' }] });
    expect(none.status).toBe(400);
    expect(none.body.message).toMatch(/"Ring": measurements must be 1 to 3 distinct/);
    const res = await send('put', at('/lists/area-shapes'), admin, { items: [...items, { name: 'Ring', measurements: ['diameter', 'width'] }] });
    expect(res.status).toBe(200);
    const ring = res.body.data.find((shape: { name: string }) => shape.name === 'Ring');
    const power = await create({ name: 'Ring of Fire', tier: 2, area: { shape: ring.id, measurements: { diameter: 30, width: 5 } } });
    expect(power.status).toBe(201);
    // Other lists have no measurements
    const sizes = await send('put', at('/lists/sizes'), admin, { items: [{ name: 'Medium', measurements: ['size'] }] });
    expect(sizes.body.message).toBe('The sizes list has no measurements');
  });
});

describe('triggers', () => {
  it('Divine Smite: a Bonus Action with a trigger', async () => {
    const res = await create({
      name: 'Divine Smite',
      tier: 1,
      castingTime: {
        amount: 1,
        unit: ids['Bonus Action'],
        trigger: 'which you take immediately after hitting a target with a Melee weapon or an Unarmed Strike'
      },
      effects: [{ kind: 'damage', dice: '2d8', damageTypes: [ids.Radiant], perHigherTier: '1d8' }]
    });
    expect(res.status).toBe(201);
    expect(res.body.data.castingTime.trigger).toMatch(/^which you take immediately after hitting/);
  });

  it('a reaction needs its trigger, and a length of time has none', async () => {
    const reaction = await create({ name: 'Shield', tier: 1, castingTime: { amount: 1, unit: ids.Reaction } });
    expect(reaction.status).toBe(400);
    expect(reaction.body.errors).toEqual([{ field: 'castingTime', message: 'A Reaction needs its trigger (castingTime.trigger)' }]);
    const minute = await create({ name: 'Alarm', tier: 1, castingTime: { amount: 1, unit: ids.Minute, trigger: 'when a creature enters' } });
    expect(minute.body.errors[0]).toEqual({ field: 'castingTime', message: 'castingTime.trigger is for actions and reactions, not Minute' });
  });
});

describe('ranges in the long distance unit', () => {
  it('a new system has miles beside feet', () => {
    expect(system.gameplay).toMatchObject({
      units: {
        distance: { name: 'foot', plural: 'feet', abbreviation: 'ft' },
        longDistance: { name: 'mile', plural: 'miles', abbreviation: 'mi', perDistance: 5280 },
        weight: { name: 'pound', plural: 'pounds', abbreviation: 'lb' }
      }
    });
  });

  it('Project Image: 500 miles, and the unit stays while it is used', async () => {
    const res = await create({ name: 'Project Image', tier: 7, range: { type: 'distance', distance: 500, unit: 'longDistance' } });
    expect(res.status).toBe(201);
    expect(res.body.data.range).toEqual({ type: 'distance', distance: 500, unit: 'longDistance' });

    const noUnit = await create({ name: 'Far Step', tier: 2, range: { type: 'distance', distance: 60 } });
    expect(noUnit.body.errors[0]).toEqual({ field: 'range', message: 'range.unit must be "distance" or "longDistance"' });

    const removed = await send('patch', at(''), admin, { gameplay: { units: { longDistance: null } } });
    expect(removed.status).toBe(400);
    expect(removed.body.message).toMatch(/Can't remove the long distance unit while these powers' ranges use it: Project Image/);

    const renamed = await send('patch', at(''), admin, { gameplay: { units: { longDistance: { perDistance: 5000 } } } });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data.gameplay.units.longDistance).toEqual({ name: 'mile', plural: 'miles', abbreviation: 'mi', perDistance: 5000 });
  });

  it('a system without a long distance unit refuses ranges in it', async () => {
    const other = await createSystem(admin, 'No Miles');
    const removed = await send('patch', `/systems/${other.slug}`, admin, { gameplay: { units: { longDistance: null } } });
    expect(removed.status).toBe(200);
    expect(removed.body.data.gameplay.units.longDistance).toBeUndefined();
    const otherSystem = await spellcasting(other);
    const action = (await listItems(other, 'time-units'))[0].id;
    const res = await send('post', `/systems/${other.slug}/powers`, admin, {
      powerSystem: otherSystem.id,
      category: otherSystem.categories[0].id,
      name: 'Project Image',
      tier: 7,
      castingTime: { amount: 1, unit: action },
      range: { type: 'distance', distance: 500, unit: 'longDistance' },
      duration: { type: 'instantaneous' }
    });
    expect(res.body.errors[0].message).toMatch(/this system has no long distance unit/);
  });
});

describe('damage and healing', () => {
  it('Fire Bolt: a cantrip whose dice grow at levels 5, 11 and 17', async () => {
    const res = await create({
      name: 'Fire Bolt',
      tier: 0,
      range: { type: 'distance', distance: 120, unit: 'distance' },
      attack: 'ranged',
      effects: [
        {
          kind: 'damage',
          dice: '1d10',
          damageTypes: [ids.Fire],
          atLevels: [
            { level: 5, dice: '2d10' },
            { level: 11, dice: '3d10' },
            { level: 17, dice: '4d10' }
          ]
        }
      ]
    });
    expect(res.status).toBe(201);
    expect(res.body.data.effects[0].atLevels).toEqual([
      { level: 5, dice: '2d10' },
      { level: 11, dice: '3d10' },
      { level: 17, dice: '4d10' }
    ]);

    // Its levels join the max level checks
    const lowered = await send('patch', at(''), admin, { gameplay: { maxLevel: 15 } });
    expect(lowered.status).toBe(400);
    expect(lowered.body.message).toMatch(/Power effects: Fire Bolt \(level 17\)/);
  });

  it('Cure Wounds: 2d8 plus the ability modifier, 2d8 per higher level, healing has no damage type', async () => {
    const cure = { name: 'Cure Wounds', tier: 1, castingTime: { amount: 1, unit: ids.Action }, range: { type: 'touch' } };
    const typed = await create({ ...cure, effects: [{ kind: 'healing', dice: '2d8', damageTypes: [ids.Radiant] }] });
    expect(typed.body.errors[0]).toEqual({ field: 'effects.0.damageTypes', message: 'Effect 1: healing has no damage types' });
    const res = await create({ ...cure, effects: [{ kind: 'healing', dice: '2d8', addAbility: true, perHigherTier: '2d8' }] });
    expect(res.status).toBe(201);
    expect(res.body.data.effects).toEqual([{ kind: 'healing', dice: '2d8', addAbility: true, damageTypes: [], perHigherTier: '2d8', atLevels: [] }]);
    expect(res.body.data.damageTypes).toEqual([]);
  });

  it('checks dice, the tier rules, the limit and unknown fields', async () => {
    const damage = { kind: 'damage', damageTypes: [ids.Fire] };
    const cases: Array<[Record<string, unknown>, string, RegExp]> = [
      [{ tier: 3, effects: [{ ...damage, dice: '8d' }] }, 'effects.0.dice', /must be dice such as "8d6"/],
      [{ tier: 3, effects: [{ ...damage, dice: 0 }] }, 'effects.0.dice', /dice must be a whole number from 1 to 999/],
      [{ tier: 3, effects: [{ ...damage, dice: 10, atLevels: [{ level: 5, dice: '2d10' }] }] }, 'effects.0.atLevels', /atLevels is for tier 0/],
      [{ tier: 0, effects: [{ ...damage, dice: '1d10', perHigherTier: '1d10' }] }, 'effects.0.perHigherTier', /perHigherTier is for tier 1 and up/],
      [
        { tier: 0, effects: [{ ...damage, dice: '1d10', atLevels: [{ level: 11, dice: '3d10' }, { level: 5, dice: '2d10' }] }] },
        'effects.0.atLevels.1.level',
        /ascending/
      ],
      [{ tier: 0, effects: [{ ...damage, dice: '1d10', atLevels: [{ level: 21, dice: '5d10' }] }] }, 'effects.0.atLevels.0.level', /from 2 to 20/],
      [{ tier: 3, effects: [{ kind: 'damage', dice: '8d6' }] }, 'effects.0.damageTypes', /damage needs a damage type/],
      [{ tier: 3, effects: [{ ...damage, dice: '8d6', save: 'half' }] }, 'effects.0.save', /Effect 1: unknown field save/],
      [{ tier: 3, effects: Array.from({ length: 7 }, () => ({ ...damage, dice: '1d6' })) }, 'effects', /at most 6/],
      [{ tier: 3, effects: [{ ...damage, dice: '8d6' }], damageTypes: [ids.Cold] }, 'damageTypes', /comes from the power's effects/]
    ];
    for (const [fields, field, message] of cases) {
      const res = await create({ name: 'Test Blast', ...fields });
      expect({ status: res.status, field: res.body.errors?.[0].field }).toEqual({ status: 400, field });
      expect(res.body.errors[0].message).toMatch(message);
    }
  });

  it("an update that changes the tier checks the stored effects' scaling", async () => {
    const res = await send('patch', at('/powers/fireball'), admin, { tier: 0 });
    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual([
      { field: 'effects.0.perHigherTier', message: expect.stringMatching(/perHigherTier is for tier 1 and up/) }
    ]);
  });

  it("a damage type an effect uses can't be removed", async () => {
    const types = (await send('get', at('/lists/damage-types'))).body.data;
    const res = await send('put', at('/lists/damage-types'), admin, {
      items: types.filter((type: { name: string }) => type.name !== 'Lightning').map(({ id, name }: { id: string; name: string }) => ({ id, name }))
    });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Lightning.*powers \(damage\): Lightning Bolt/);
  });

  it('filters powers by damage type', async () => {
    const res = await send('get', at(`/powers?damageType=${ids.Fire}`));
    expect(res.body.data.map((power: { name: string }) => power.name).sort()).toEqual(['Fire Bolt', 'Fireball', 'Flame Strike']);
    expect(res.body.included.terms).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'Sphere', measurements: ['radius'] })])
    );
  });
});

describe('save effects', () => {
  it('only with a saving throw', async () => {
    const res = await create({ name: 'Burning Hands', tier: 1, saveEffect: 'half' });
    expect(res.status).toBe(400);
    expect(res.body.errors).toEqual([{ field: 'saveEffect', message: expect.stringMatching(/needs a savingThrow/) }]);

    const cleared = await send('patch', at('/powers/fireball'), admin, { savingThrow: null });
    expect(cleared.body.errors[0].field).toBe('saveEffect');
    const both = await send('patch', at('/powers/fireball'), admin, { savingThrow: null, saveEffect: null });
    expect(both.status).toBe(200);
    expect(both.body.data.saveEffect).toBeNull();

    const bad = await send('patch', at('/powers/fireball'), admin, { savingThrow: abilityId(system, 'Dexterity'), saveEffect: 'quarter' });
    expect(bad.body.errors[0]).toEqual({ field: 'saveEffect', message: 'saveEffect must be "none", "half", "special" or null' });
  });
});
