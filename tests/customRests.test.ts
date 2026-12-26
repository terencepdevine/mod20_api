import { abilityId, createAdmin, createSystem, listItems, send, TestSystem, TestUser } from './helpers';
import { calculateScalingAmount, ScalingAmountContext } from '../utils/scalingAmount';
import { ScalingAmountInput } from '@mod20/types';

/**
 * Recharges as a system list (Short Rest, Long Rest, or a system's own
 * Dawn), and amounts that scale in more ways: level divisors and rounding,
 * a plus, and a minimum of 0.
 */

let admin: TestUser;
let system: TestSystem;
const at = (path: string) => `/systems/${system.slug}${path}`;
const ids: Record<string, string> = {};
const values = (value: string) => Array(system.gameplay.maxLevel).fill(value);
// The seeded power system (Psionics, added below, sorts before it)
const spellcasting = async (target: TestSystem) => (await send('get', `/systems/${target.slug}/power-systems/spellcasting`)).body.data;
const ref = (name: string) => ({ id: ids[name], name, slug: name.toLowerCase().replace(/ /g, '-') });

const saveRecharges = async (edit: (list: Array<{ id?: string; name: string }>) => Array<{ id?: string; name: string }>) => {
  const current = (await listItems(system, 'recharges')).map(({ id, name }) => ({ id, name }));
  return send('put', at('/lists/recharges'), admin, { items: edit(current) });
};

let rages: string;
let sneakAttack: string;
let rage: { id: string };

beforeAll(async () => {
  admin = await createAdmin();
  system = await createSystem(admin, 'Custom Rests');
  for (const item of await listItems(system, 'recharges')) ids[item.name] = item.id;
  const role = (
    await send('post', at('/roles'), admin, {
      name: 'Barbarian',
      hitDie: 12,
      columns: [
        { name: 'Rages', format: 'number', values: values('3') },
        { name: 'Sneak Attack', format: 'dice', values: values('1d6') },
        { name: 'Notes', format: 'text', values: values('Wild') }
      ]
    })
  ).body.data;
  const column = (name: string) => role.columns.find((entry: { name: string }) => entry.name === name).id;
  rages = column('Rages');
  sneakAttack = column('Sneak Attack');
  ids.notes = column('Notes');
});

describe('recharges: a system list', () => {
  it('seeds Short Rest and Long Rest with 2024 descriptions', async () => {
    const recharges = await listItems(system, 'recharges');
    expect(recharges.map((item) => item.name)).toEqual(['Short Rest', 'Long Rest']);
    expect((recharges as Array<{ description?: string }>).every((item) => /Hit Point Dice/.test(item.description ?? ''))).toBe(true);
  });

  it('restores the seeded 5e tables: slots on a Long Rest, Pact Magic on a Short Rest', async () => {
    const sc = await spellcasting(system);
    const byName = Object.fromEntries(sc.resourceTables.map((table: { name: string; recharge: unknown }) => [table.name, table.recharge]));
    expect(byName['Full Caster']).toEqual(ref('Long Rest'));
    expect(byName['Pact Magic']).toEqual(ref('Short Rest'));
  });

  it('Rage: all uses on a Long Rest, 1 on a Short Rest', async () => {
    const res = await send('post', at('/roles/barbarian/features'), admin, {
      name: 'Rage',
      level: 1,
      uses: {
        amount: { type: 'column', column: rages },
        recharge: ids['Long Rest'],
        partialRegain: { recharge: ids['Short Rest'], amount: { type: 'fixed', value: 1 } }
      }
    });
    expect(res.status).toBe(201);
    rage = res.body.data;
    expect(res.body.data.uses).toEqual({
      amount: { type: 'column', column: rages },
      recharge: ref('Long Rest'),
      partialRegain: { recharge: ref('Short Rest'), amount: { type: 'fixed', value: 1 } }
    });
  });

  it.each([
    [{ recharge: 'longRest' }, 'uses.recharge', "uses.recharge must be one of this system's recharges"],
    [{ partialRegain: { recharge: 'LONG', amount: { type: 'fixed', value: 1 } } }, 'uses.partialRegain.recharge', /must be one of this system's recharges/],
    [{ partialRegain: { amount: { type: 'fixed', value: 1 } }, sameRecharge: true }, 'uses.partialRegain.recharge', /needs a different recharge/],
    [{ shortRestRegain: { type: 'fixed', value: 1 } }, undefined, undefined]
  ])('checks uses %j', async (change, field, message) => {
    const { sameRecharge, ...fields } = change as Record<string, unknown> & { sameRecharge?: boolean };
    const uses: Record<string, unknown> = { amount: { type: 'fixed', value: 2 }, recharge: ids['Long Rest'], ...fields };
    if (sameRecharge) uses.partialRegain = { ...(uses.partialRegain as object), recharge: ids['Long Rest'] };
    const res = await send('post', at('/roles/barbarian/features'), admin, { name: `Check ${JSON.stringify(change)}`.slice(0, 60), level: 2, uses });
    if (!field) {
      // An old field is ignored, not stored
      expect(res.status).toBe(201);
      expect(res.body.data.uses).not.toHaveProperty('shortRestRegain');
      return;
    }
    expect(res.status).toBe(400);
    if (typeof message === 'string') expect(res.body.message).toBe(message);
    else expect(res.body.message).toMatch(message!);
    expect(JSON.stringify(res.body.errors ?? [{ field: res.body.field }])).toContain(field);
  });

  it("refuses another system's recharge", async () => {
    const other = await createSystem(admin, 'Other Rests');
    const theirs = (await listItems(other, 'recharges'))[0].id;
    const res = await send('post', at('/roles/barbarian/features'), admin, {
      name: 'Borrowed',
      level: 3,
      uses: { amount: { type: 'fixed', value: 1 }, recharge: theirs }
    });
    expect(res.status).toBe(400);
  });

  it('a custom recharge works like the seeds, and a rename shows everywhere', async () => {
    const added = await saveRecharges((list) => [...list, { name: 'Dawn' }]);
    expect(added.status).toBe(200);
    ids.Dawn = added.body.data.find((item: { name: string }) => item.name === 'Dawn').id;

    // A power system's table and a race trait's granted casting use it
    const psionics = await send('post', at('/power-systems'), admin, {
      name: 'Psionics',
      resourceTables: [{ name: 'Psi', kind: 'capacity', unit: 'Psi', recharge: ids.Dawn, rows: values('1').map(Number), multiclass: null }]
    });
    expect(psionics.status).toBe(201);
    expect(psionics.body.data.resourceTables[0].recharge).toEqual(ref('Dawn'));

    const renamed = await saveRecharges((list) => list.map((item) => (item.name === 'Long Rest' ? { ...item, name: 'Full Night' } : item)));
    expect(renamed.status).toBe(200);
    const feature = await send('get', at(`/roles/barbarian/features/${rage.id}`));
    expect(feature.body.data.uses.recharge).toEqual({ id: ids['Long Rest'], name: 'Full Night', slug: 'full-night' });
    // The seeded tables follow the item, not its name
    const sc = await spellcasting(system);
    expect(sc.resourceTables[0].recharge.name).toBe('Full Night');
    await saveRecharges((list) => list.map((item) => (item.name === 'Full Night' ? { ...item, name: 'Long Rest' } : item)));
  });

  it('changePrepared.when is a recharge or levelUp', async () => {
    const sc = await spellcasting(system);
    const casting = (when: unknown) => [
      {
        powerSystem: sc.id,
        ability: abilityId(system, 'Intelligence'),
        startLevel: 1,
        resourceTable: sc.resourceTables[0].id,
        prepared: { type: 'level', multiplier: 1, divisor: 2, rounding: 'up' },
        changePrepared: { when, count: 1 },
        ritual: 'none',
        focus: [],
        book: false
      }
    ];
    const wizard = await send('post', at('/roles'), admin, { name: 'Wizard', hitDie: 6, casting: casting(ids['Long Rest']) });
    expect(wizard.status).toBe(201);
    expect(wizard.body.data.casting[0].changePrepared).toEqual({ when: ref('Long Rest'), count: 1 });
    expect(wizard.body.data.casting[0].prepared).toEqual({ type: 'level', multiplier: 1, divisor: 2, rounding: 'up' });

    const sorcerer = await send('post', at('/roles'), admin, { name: 'Sorcerer', hitDie: 6, casting: casting('levelUp') });
    expect(sorcerer.body.data.casting[0].changePrepared).toEqual({ when: 'levelUp', count: 1 });

    const refused = await send('post', at('/roles'), admin, { name: 'Warlock', hitDie: 8, casting: casting('shortRest') });
    expect(refused.status).toBe(400);
    expect(refused.body.errors).toEqual([
      { field: 'casting.0.changePrepared.when', message: "Role: Spellcasting: changePrepared.when must be one of this system's recharges or levelUp" }
    ]);
  });

  it("recharges in use can't be deleted, and the message names what uses them", async () => {
    const res = await saveRecharges((list) => list.filter((item) => item.name !== 'Long Rest'));
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/"Long Rest" is used by features \(uses\): Rage/);
    expect(res.body.message).toMatch(/"Long Rest" is used by power systems \(resource tables\): Spellcasting/);
    expect(res.body.message).toMatch(/"Long Rest" is used by roles \(changing prepared powers\): Wizard/);

    const short = await saveRecharges((list) => list.filter((item) => item.name !== 'Short Rest'));
    expect(short.body.message).toMatch(/"Short Rest" is used by features \(partial regain\): Rage/);

    // An unused recharge can go
    const scene = await saveRecharges((list) => [...list, { name: 'Scene' }]);
    expect(scene.status).toBe(200);
    const removed = await saveRecharges((list) => list.filter((item) => item.name !== 'Scene'));
    expect(removed.status).toBe(200);
  });
});

describe('scaling amounts', () => {
  const feature = (name: string, amount: unknown) =>
    send('post', at('/roles/barbarian/features'), admin, { name, level: 1, uses: { amount, recharge: ids['Long Rest'] } });

  it('stores half your level rounded up, and twice your level plus a modifier', async () => {
    const half = await feature('Half', { type: 'level', multiplier: 1, divisor: 2, rounding: 'up' });
    expect(half.status).toBe(201);
    expect(half.body.data.uses.amount).toEqual({ type: 'level', multiplier: 1, divisor: 2, rounding: 'up' });

    const twice = await feature('Twice', {
      type: 'level',
      multiplier: 2,
      plus: { type: 'abilityModifier', ability: abilityId(system, 'Intelligence'), minimum: 0 }
    });
    expect(twice.status).toBe(201);
    expect(twice.body.data.uses.amount).toMatchObject({
      type: 'level',
      multiplier: 2,
      plus: { type: 'abilityModifier', ability: { name: 'Intelligence' }, minimum: 0 }
    });
  });

  it('stores rounding only as up (down is the default), and a divisor only above 1', async () => {
    const down = await feature('Down', { type: 'level', multiplier: 1, divisor: 3, rounding: 'down' });
    expect(down.body.data.uses.amount).toEqual({ type: 'level', multiplier: 1, divisor: 3 });
    const one = await feature('One', { type: 'level', multiplier: 2, divisor: 1 });
    expect(one.body.data.uses.amount).toEqual({ type: 'level', multiplier: 2 });
  });

  it.each([
    [{ type: 'level', multiplier: 1, divisor: 0 }, 'divisor must be a whole number of 1 or more'],
    [{ type: 'level', multiplier: 1, divisor: 1.5 }, 'divisor must be a whole number of 1 or more'],
    [{ type: 'level', multiplier: 1, rounding: 'up' }, 'rounding needs a divisor of 2 or more'],
    [{ type: 'level', multiplier: 1, divisor: 2, rounding: 'nearest' }, 'rounding must be down or up'],
    [{ type: 'fixed', value: 1, plus: { type: 'fixed', value: 1, plus: { type: 'fixed', value: 1 } } }, "plus can't have a plus of its own"],
    [{ type: 'proficiencyBonus', plus: { type: 'nope' } }, 'uses.amount: plus: type must be one of'],
    [{ type: 'abilityModifier', ability: 'x', minimum: -1 }, "ability must be one of this system's abilities"],
    [{ type: 'column', column: 'sneak' }, 'the Sneak Attack column holds dice, not numbers'],
    [{ type: 'column', column: 'notes' }, 'the Notes column holds text, not numbers'],
    [{ type: 'fixed', value: 2, plus: { type: 'column', column: 'sneak' } }, 'uses.amount: plus: the Sneak Attack column holds dice']
  ])('refuses %j', async (amount, message) => {
    const swap = (value: Record<string, unknown>): Record<string, unknown> => ({
      ...value,
      ...(value.column === 'sneak' && { column: sneakAttack }),
      ...(value.column === 'notes' && { column: ids.notes }),
      ...(value.plus ? { plus: swap(value.plus as Record<string, unknown>) } : {})
    });
    const res = await feature(`Refused ${Math.random()}`.slice(0, 20), swap(amount as Record<string, unknown>));
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain(message);
  });

  it('refuses a minimum below 0, and two minimums', async () => {
    const int = abilityId(system, 'Intelligence');
    const below = await feature('Below', { type: 'abilityModifier', ability: int, minimum: -1 });
    expect(JSON.stringify(below.body)).toContain('minimum must be a whole number of 0 or more');
    const two = await feature('Two', {
      type: 'abilityModifier',
      ability: int,
      minimum: 1,
      plus: { type: 'abilityModifier', ability: abilityId(system, 'Wisdom'), minimum: 0 }
    });
    expect(JSON.stringify(two.body)).toContain('only one part can have a minimum');
  });

  it("refuses changing a counted column's format, naming the column and what counts it", async () => {
    const role = (await send('get', at('/roles/barbarian'))).body.data;
    const columns = role.columns.map((column: { id: string; name: string; format: string; values: string[] }) =>
      column.name === 'Rages' ? { ...column, format: 'dice', values: values('1d6') } : column
    );
    const res = await send('patch', at('/roles/barbarian'), admin, { columns });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain("The Rages column can't hold dice while amounts count it. It is counted by features: Rage");

    // Another numeric format is fine
    const bonus = role.columns.map((column: { id: string; name: string; format: string; values: string[] }) =>
      column.name === 'Rages' ? { ...column, format: 'bonus', values: values('+3') } : column
    );
    expect((await send('patch', at('/roles/barbarian'), admin, { columns: bonus })).status).toBe(200);
  });
});

describe('calculateScalingAmount at levels 1, 5 and 20', () => {
  // Proficiency Bonus by level, Intelligence +3, Charisma -1, Rages 2/3/6
  const context = (level: number): ScalingAmountContext => ({
    level,
    proficiencyBonus: Math.ceil(level / 4) + 1,
    abilityModifier: (ability) => ({ int: 3, cha: -1 })[ability as 'int' | 'cha'],
    columnValue: (column) => (column === 'rages' ? String(level >= 20 ? 6 : level >= 5 ? 3 : 2) : column === 'bonus' ? '+2' : '')
  });
  const at3 = (amount: ScalingAmountInput) => [1, 5, 20].map((level) => calculateScalingAmount(amount, context(level)));

  it.each<[string, ScalingAmountInput, number[]]>([
    ['a fixed number', { type: 'fixed', value: 2 }, [2, 2, 2]],
    ['your Proficiency Bonus', { type: 'proficiencyBonus' }, [2, 3, 6]],
    ['your level', { type: 'level', multiplier: 1 }, [1, 5, 20]],
    ['5 x your level (Lay on Hands)', { type: 'level', multiplier: 5 }, [5, 25, 100]],
    ['half your level, rounded down (never below 1)', { type: 'level', multiplier: 1, divisor: 2 }, [1, 2, 10]],
    ['half your level, rounded up', { type: 'level', multiplier: 1, divisor: 2, rounding: 'up' }, [1, 3, 10]],
    ['a third of your level, rounded down', { type: 'level', multiplier: 1, divisor: 3 }, [1, 1, 6]],
    ['the Rages column', { type: 'column', column: 'rages' }, [2, 3, 6]],
    ['a bonus column (+2)', { type: 'column', column: 'bonus' }, [2, 2, 2]],
    ['an empty column value counts 0, so 1', { type: 'column', column: 'none' }, [1, 1, 1]],
    ['your Intelligence modifier', { type: 'abilityModifier', ability: 'int' }, [3, 3, 3]],
    ['your Charisma modifier (-1) is at least 1', { type: 'abilityModifier', ability: 'cha' }, [1, 1, 1]],
    ['your Charisma modifier, minimum 0', { type: 'abilityModifier', ability: 'cha', minimum: 0 }, [0, 0, 0]],
    ['your Charisma modifier, minimum 2', { type: 'abilityModifier', ability: 'cha', minimum: 2 }, [2, 2, 2]],
    [
      'twice your level plus your Intelligence modifier',
      { type: 'level', multiplier: 2, plus: { type: 'abilityModifier', ability: 'int' } },
      [5, 13, 43]
    ],
    ['your Proficiency Bonus plus your Charisma modifier', { type: 'proficiencyBonus', plus: { type: 'abilityModifier', ability: 'cha' } }, [1, 2, 5]],
    [
      'your Charisma modifier plus 1, minimum 0 on the plus',
      { type: 'fixed', value: 1, plus: { type: 'abilityModifier', ability: 'cha', minimum: 0 } },
      [0, 0, 0]
    ]
  ])('%s', (_name, amount, expected) => {
    expect(at3(amount)).toEqual(expected);
  });
});
