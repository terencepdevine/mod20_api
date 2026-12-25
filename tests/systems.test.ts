import { SYSTEM_LIST_DEFAULTS, SYSTEM_LIST_KINDS } from '../utils/systemListKinds';
import { createAdmin, createSystem, listItems, send, spellcasting, TestUser } from './helpers';

let admin: TestUser;
beforeAll(async () => {
  admin = await createAdmin();
});

describe('creating a system', () => {
  it('seeds every list, abilities, skills, languages and the Spellcasting power system', async () => {
    const system = await createSystem(admin, 'Seeded System');

    for (const kind of SYSTEM_LIST_KINDS) {
      const items = await listItems(system, kind);
      expect({ kind, count: items.length }).toEqual({ kind, count: SYSTEM_LIST_DEFAULTS[kind].length });
    }

    expect(system.gameplay.abilities.map((ability) => ability.name)).toEqual([
      'Strength',
      'Dexterity',
      'Constitution',
      'Intelligence',
      'Wisdom',
      'Charisma'
    ]);
    expect(system.gameplay.skills).toHaveLength(18);
    expect(system.gameplay.languages.length).toBeGreaterThan(0);
    expect(system.gameplay.languages.map((language) => language.name)).toContain('Common');

    const powerSystems = (await send('get', `/systems/${system.slug}/power-systems`)).body.data;
    expect(powerSystems.map((entry: { name: string }) => entry.name)).toEqual(['Spellcasting']);
    const sc = await spellcasting(system);
    expect(sc.resourceTables.length).toBeGreaterThan(0);
  });
});

describe('changing the max level', () => {
  it('keeps every per-level table the right length going 20 -> 30 -> 5 -> 20', async () => {
    const system = await createSystem(admin, 'Max Level System');
    const roleRes = await send('post', `/systems/${system.slug}/roles`, admin, {
      name: 'Fighter',
      hitDie: 10,
      columns: [{ name: 'Attacks', format: 'number', values: Array(20).fill('1') }]
    });
    expect(roleRes.status).toBe(201);

    const lengths = async () => {
      const sys = (await send('get', `/systems/${system.slug}`)).body.data;
      const role = (await send('get', `/systems/${system.slug}/roles/fighter`)).body.data;
      const sc = await spellcasting(system);
      return {
        maxLevel: sys.gameplay.maxLevel,
        proficiencyBonus: sys.gameplay.proficiencyBonus.length,
        roleColumn: role.columns[0].values.length,
        resourceTables: [...new Set(sc.resourceTables.map((table: { rows: unknown[] }) => table.rows.length))]
      };
    };
    const setMaxLevel = (maxLevel: number) => send('patch', `/systems/${system.slug}`, admin, { gameplay: { maxLevel } });

    expect(await lengths()).toEqual({ maxLevel: 20, proficiencyBonus: 20, roleColumn: 20, resourceTables: [20] });
    for (const maxLevel of [30, 5, 20]) {
      const res = await setMaxLevel(maxLevel);
      expect(res.status).toBe(200);
      expect(await lengths()).toEqual({ maxLevel, proficiencyBonus: maxLevel, roleColumn: maxLevel, resourceTables: [maxLevel] });
    }
  });
});
