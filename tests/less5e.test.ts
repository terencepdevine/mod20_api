import { createAdmin, createSystem, listItemId, send, TestSystem, TestUser } from './helpers';

/**
 * Three places 5e is no longer fixed: labels for more of a system's words,
 * armor that adds any ability and needs any score or skill, and hit dice and
 * hit point rules a system sets. With a system that has no Dexterity, a d20
 * hit die and renamed labels.
 */

let admin: TestUser;
const at = (system: TestSystem, path: string) => `/systems/${system.slug}${path}`;
type Named = { id: string; name: string };

beforeAll(async () => {
  admin = await createAdmin();
});

describe('labels', () => {
  it('stores the new labels and words the navigation with them', async () => {
    const res = await send('post', '/systems', admin, {
      name: 'Renamed Words',
      labels: {
        role: { singular: 'Calling' },
        hitPoints: { singular: 'Stamina', plural: 'Stamina' },
        hitDie: { singular: 'Stamina Die', plural: 'Stamina Dice' },
        armorClass: { singular: 'Defense' },
        proficiencyBonus: { singular: 'Training Bonus' }
      }
    });
    expect(res.status).toBe(201);
    expect(res.body.data.labels).toEqual({
      role: { singular: 'Calling' },
      hitPoints: { singular: 'Stamina', plural: 'Stamina' },
      hitDie: { singular: 'Stamina Die', plural: 'Stamina Dice' },
      armorClass: { singular: 'Defense' },
      proficiencyBonus: { singular: 'Training Bonus' }
    });
    const navigation = (await send('get', at(res.body.data, '/navigation'))).body.data.navigation;
    expect(navigation.map((section: { name: string }) => section.name)).toContain('Callings');
  });

  it('refuses a label for something a system can\'t rename', async () => {
    const res = await send('post', '/systems', admin, { name: 'Unknown Words', labels: { spell: { singular: 'Hex' }, role: { singular: 'Class' } } });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain("labels can't set spell. A system can label race, role, subrole");
    expect(JSON.stringify(res.body)).toContain('labels.spell');
  });
});

describe('armor adds any ability, and needs any score or skill', () => {
  let system: TestSystem;
  let abilities: Named[];
  let skills: Array<Named & { relatedAbility: Named | null }>;
  let lightArmor: string;
  const ability = (name: string) => abilities.find((entry) => entry.name === name)!.id;

  beforeAll(async () => {
    system = await createSystem(admin, 'No Dexterity');
    lightArmor = await listItemId(system, 'armor-categories', 'Light Armor');
    // Agility replaces Dexterity: first the skills stop pointing at it
    skills = (await send('get', at(system, '/skills'))).body.data;
    abilities = (await send('get', at(system, '/abilities'))).body.data;
    const dexterity = ability('Dexterity');
    const saved = await send('put', at(system, '/skills'), admin, {
      items: skills.map(({ id, name, relatedAbility }) => ({ id, name, relatedAbility: relatedAbility?.id === dexterity ? null : (relatedAbility?.id ?? null) }))
    });
    expect(saved.status).toBe(200);
    const swapped = await send('put', at(system, '/abilities'), admin, {
      items: [
        ...abilities.filter((entry) => entry.name !== 'Dexterity').map(({ id, name }) => ({ id, name, abbr: name.slice(0, 3).toUpperCase() })),
        { name: 'Agility', abbr: 'AGI' }
      ]
    });
    expect(swapped.status).toBe(200);
    abilities = swapped.body.data;
    skills = (await send('get', at(system, '/skills'))).body.data;
  });

  const armor = (fields: Record<string, unknown>) =>
    send('post', at(system, '/equipment'), admin, {
      name: `Armor ${Math.random().toString(36).slice(2, 8)}`,
      type: 'armor',
      armor: { category: lightArmor, armorClass: { base: 11, isBonus: false }, ...fields }
    });

  it('Studded Leather adds Agility, Half Plate needs Strength and hinders Stealth', async () => {
    const studded = await armor({ armorClass: { base: 12, ability: { ability: ability('Agility') }, isBonus: false } });
    expect(studded.status).toBe(201);
    expect(studded.body.data.armor.armorClass).toEqual({ base: 12, ability: { ability: expect.objectContaining({ name: 'Agility', abbr: 'AGI' }) }, isBonus: false });

    const stealth = skills.find((skill) => skill.name === 'Stealth')!.id;
    const half = await armor({
      armorClass: { base: 15, ability: { ability: ability('Agility'), max: 2 }, isBonus: false },
      requirement: { ability: ability('Strength'), score: 13 },
      disadvantageSkill: stealth
    });
    expect(half.status).toBe(201);
    expect(half.body.data.armor).toMatchObject({
      armorClass: { base: 15, ability: { ability: { name: 'Agility' }, max: 2 } },
      requirement: { ability: { name: 'Strength' }, score: 13 },
      disadvantageSkill: { name: 'Stealth' }
    });

    // The list rows carry the same, as summaries
    const rows = (await send('get', at(system, '/equipment?type=armor'))).body.data;
    expect(rows.find((row: { id: string }) => row.id === half.body.data.id).armor).toMatchObject({
      armorClass: { ability: { ability: { name: 'Agility', abbr: 'AGI' }, max: 2 } },
      requirement: { ability: { name: 'Strength' }, score: 13 },
      disadvantageSkill: { name: 'Stealth' }
    });
  });

  it.each([
    [{ armorClass: { base: 2, ability: { ability: 'AGI' }, isBonus: true } }, 'A bonus to Armor Class (a shield) adds no ability modifier'],
    [{ armorClass: { base: 11, ability: { ability: '64b000000000000000000000' }, isBonus: false } }, "armor.armorClass.ability.ability must be one of this system's abilities"],
    [{ armorClass: { base: 11, ability: { ability: 'AGI', max: 11 }, isBonus: false } }, 'armor.armorClass.ability.max'],
    [{ requirement: { ability: 'STR', score: 31 } }, 'armor.requirement.score'],
    [{ disadvantageSkill: '64b000000000000000000000' }, "armor.disadvantageSkill must be one of this system's skills"],
    [{ armorClass: { base: 11, addDex: true, isBonus: false } }, undefined]
  ])('checks %j', async (fields, message) => {
    const swap = (value: unknown): unknown =>
      value === 'AGI' ? ability('Agility') : value === 'STR' ? ability('Strength') : value && typeof value === 'object'
        ? Object.fromEntries(Object.entries(value).map(([key, child]) => [key, swap(child)]))
        : value;
    const res = await armor(swap(fields) as Record<string, unknown>);
    if (!message) {
      // The old field is not stored
      expect(res.status).toBe(201);
      expect(res.body.data.armor.armorClass).toEqual({ base: 11, isBonus: false });
      return;
    }
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain(message);
  });

  it("keeps an ability or skill armor uses from being deleted", async () => {
    const withoutAgility = await send('put', at(system, '/abilities'), admin, {
      items: abilities.filter((entry) => entry.name !== 'Agility').map(({ id, name }) => ({ id, name, abbr: name.slice(0, 3).toUpperCase() }))
    });
    expect(withoutAgility.status).toBe(400);
    expect(withoutAgility.body.message).toMatch(/"Agility" is used by armor \(Armor Class\)/);

    const withoutStrength = await send('put', at(system, '/abilities'), admin, {
      items: abilities.filter((entry) => entry.name !== 'Strength').map(({ id, name }) => ({ id, name, abbr: name.slice(0, 3).toUpperCase() }))
    });
    expect(withoutStrength.body.message).toMatch(/"Strength" is used by armor \(requirements\)/);

    const withoutStealth = await send('put', at(system, '/skills'), admin, {
      items: skills.filter((skill) => skill.name !== 'Stealth').map(({ id, name, relatedAbility }) => ({ id, name, relatedAbility: relatedAbility?.id ?? null }))
    });
    expect(withoutStealth.status).toBe(400);
    expect(withoutStealth.body.message).toMatch(/"Stealth" is used by armor \(disadvantage\)/);
  });
});

describe('hit dice and hit points', () => {
  let system: TestSystem;

  beforeAll(async () => {
    system = await createSystem(admin, 'Big Dice');
  });

  it('seeds the 5e dice and hit point rules', () => {
    expect(system.gameplay.hitDice).toEqual([4, 6, 8, 10, 12]);
    expect(system.gameplay.hitPoints).toEqual({ firstLevel: 'max', perLevel: 'either' });
  });

  it('a system of d6 and d20: roles take one of them, and a die in use stays', async () => {
    const dice = await send('patch', at(system, ''), admin, { gameplay: { hitDice: [20, 6] } });
    expect(dice.status).toBe(200);
    expect(dice.body.data.gameplay.hitDice).toEqual([6, 20]);

    const giant = await send('post', at(system, '/roles'), admin, { name: 'Giant', hitDie: 20 });
    expect(giant.status).toBe(201);
    expect(giant.body.data.hitDie).toBe(20);

    const d8 = await send('post', at(system, '/roles'), admin, { name: 'Fighter', hitDie: 8 });
    expect(d8.status).toBe(400);
    expect(JSON.stringify(d8.body)).toContain("hitDie must be one of this system's hit dice: d6, d20");
    const none = await send('post', at(system, '/roles'), admin, { name: 'Rogue' });
    expect(none.status).toBe(400);
    expect(JSON.stringify(none.body)).toContain("A role needs a hitDie, one of this system's hit dice: d6, d20");

    const removed = await send('patch', at(system, ''), admin, { gameplay: { hitDice: [6] } });
    expect(removed.status).toBe(400);
    expect(JSON.stringify(removed.body)).toContain("Can't remove hit dice that roles use: Giant (d20)");
  });

  it.each([
    [{ hitDice: [] }, 'hitDice must be 1 to 10 different whole numbers from 2 to 100'],
    [{ hitDice: [6, 6] }, 'hitDice must be 1 to 10'],
    [{ hitDice: [1] }, 'hitDice must be 1 to 10'],
    [{ hitDice: [101] }, 'hitDice must be 1 to 10'],
    [{ hitPoints: { firstLevel: 'half' } }, 'hitPoints.firstLevel must be max, average or roll'],
    [{ hitPoints: { perLevel: 'max' } }, 'hitPoints.perLevel must be average, roll or either'],
    [{ hitPoints: { perLevelFixed: 0 } }, 'hitPoints.perLevelFixed must be a whole number from 1 to 999, or null']
  ])('refuses %j', async (gameplay, message) => {
    const res = await send('patch', at(system, ''), admin, { gameplay });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain(message);
  });

  it('sets the hit point rules, with a fixed amount per level, and removes it', async () => {
    const set = await send('patch', at(system, ''), admin, { gameplay: { hitPoints: { firstLevel: 'average', perLevelFixed: 7 } } });
    expect(set.status).toBe(200);
    expect(set.body.data.gameplay.hitPoints).toEqual({ firstLevel: 'average', perLevel: 'either', perLevelFixed: 7 });

    const removed = await send('patch', at(system, ''), admin, { gameplay: { hitPoints: { perLevelFixed: null, perLevel: 'roll' } } });
    expect(removed.body.data.gameplay.hitPoints).toEqual({ firstLevel: 'average', perLevel: 'roll' });
  });
});
