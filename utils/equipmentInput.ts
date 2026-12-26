import { Types } from 'mongoose';
import { EquipmentKind, SystemListKind, WeaponKind } from '@mod20/types';
import { assertSystemListItem } from './systemListRefs';
import { OrderedImage, parseOrderedImages } from './mediaInput';
import { assertMediaInSystem } from './mediaRefs';
import { parseRichText } from './richText';
import { isHexId } from './objectId';

import { FieldErrors } from './fieldErrors';

const AppError = require('./appError');

export const EQUIPMENT_KINDS: readonly EquipmentKind[] = ['weapon', 'armor', 'tool', 'gear', 'pack'];
export const WEAPON_KINDS: readonly WeaponKind[] = ['melee', 'ranged'];
export const EQUIPMENT_NAME_MIN_LENGTH = 2;
export const EQUIPMENT_NAME_MAX_LENGTH = 60;

const MAX_COST = 1_000_000;
const MAX_WEIGHT = 100_000;
const MAX_WEAPON_PROPERTIES = 10;
const MAX_RANGE = 10_000;
const MAX_ARMOR_CLASS = 30;
const MAX_ABILITY_BONUS = 10;
const MAX_SCORE = 30;
const MAX_UTILIZE = 10;
const UTILIZE_TEXT_MAX_LENGTH = 200;
const MAX_DC = 30;
const MAX_CRAFT = 50;
const MAX_PACK_CONTENTS = 50;
const MAX_PACK_QUANTITY = 1000;

const DICE_PATTERN = /^[1-9]\d{0,2}d[1-9]\d{0,2}$/i;
const FLAT_DAMAGE_PATTERN = /^[1-9]\d{0,2}$/;

export const isEquipmentKind = (value: unknown): value is EquipmentKind =>
  typeof value === 'string' && (EQUIPMENT_KINDS as readonly string[]).includes(value);

// Stored details, with ids as strings (Mongoose casts them)
interface WeaponData {
  category: string;
  kind: WeaponKind;
  damage: { dice: string; damageType: string };
  properties: Array<{
    property: string;
    range?: { normal: number; long: number };
    versatileDice?: string;
    ammunition?: string;
  }>;
  mastery?: string;
}
interface ArmorData {
  category: string;
  armorClass: { base: number; ability?: { ability: string; max?: number }; isBonus: boolean };
  requirement?: { ability: string; score: number };
  disadvantageSkill?: string;
}
interface ToolData {
  proficiency: string;
  ability: string;
  utilize: Array<{ text: string; dc?: number }>;
  craft: string[];
}
interface GearData {
  category: string;
}
interface PackData {
  contents: Array<{ item: string; quantity: number }>;
}

/**
 * What an item create or update may save. Fields left out of the request are
 * left out here, so an update keeps their stored values; `unset` names the
 * fields the request clears (cost: null, weight: null).
 */
export interface EquipmentSaveData {
  name?: string;
  type?: EquipmentKind;
  description?: string;
  cost?: { amount: number; currency: string };
  weight?: number;
  images?: OrderedImage[];
  weapon?: WeaponData;
  armor?: ArmorData;
  tool?: ToolData;
  gear?: GearData;
  pack?: PackData;
}

export interface ParsedEquipment {
  data: EquipmentSaveData;
  unset: Array<'cost' | 'weight'>;
}

export interface EquipmentSystemContext {
  id: Types.ObjectId;
  currencyIds: Types.ObjectId[]; // The system's currencies
}

// The stored item an update applies to (none for a create)
export interface StoredEquipment {
  id: Types.ObjectId;
  type: EquipmentKind;
}

type Fields = Record<string, unknown>;

const asObject = (value: unknown, label: string): Fields => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError(`${label} must be an object`, 400);
  }
  return value as Fields;
};

const asArray = (value: unknown, label: string, max: number): unknown[] => {
  if (!Array.isArray(value)) throw new AppError(`${label} must be a list`, 400);
  if (value.length > max) throw new AppError(`${label} can have at most ${max} entries`, 400);
  return value;
};

const wholeNumber = (value: unknown, min: number, max: number, label: string): number => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new AppError(`${label} must be a whole number from ${min} to ${max}`, 400);
  }
  return value;
};

const optionalBoolean = (value: unknown, label: string): boolean => {
  if (value === undefined) return false;
  if (typeof value !== 'boolean') throw new AppError(`${label} must be true or false`, 400);
  return value;
};

const diceText = (value: unknown, label: string, allowFlat: boolean): string => {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (DICE_PATTERN.test(text) || (allowFlat && FLAT_DAMAGE_PATTERN.test(text))) return text;
  throw new AppError(`${label} must be dice such as 1d8${allowFlat ? ' or a flat number such as 1' : ''}`, 400);
};

const idText = (value: unknown, label: string): string => {
  if (typeof value !== 'string' || !isHexId(value)) throw new AppError(`${label} must be an id`, 400);
  return value;
};

/**
 * Collects the ids a request points at, then checks them against the
 * system in one pass: list items by kind, abilities, and other items (with
 * the types they may have).
 */
class ReferenceChecks {
  private listItems: Array<{ id: string; kind: SystemListKind; label: string }> = [];
  private abilities: Array<{ id: string; label: string }> = [];
  private skills: Array<{ id: string; label: string }> = [];
  private items: Array<{ id: string; label: string; allowed: readonly EquipmentKind[] }> = [];

  listItem(value: unknown, kind: SystemListKind, label: string): string {
    const id = idText(value, label);
    this.listItems.push({ id, kind, label });
    return id;
  }

  ability(value: unknown, label: string): string {
    const id = idText(value, label);
    this.abilities.push({ id, label });
    return id;
  }

  skill(value: unknown, label: string): string {
    const id = idText(value, label);
    this.skills.push({ id, label });
    return id;
  }

  item(value: unknown, label: string, allowed: readonly EquipmentKind[]): string {
    const id = idText(value, label);
    this.items.push({ id, label, allowed });
    return id;
  }

  async run(systemId: Types.ObjectId, self?: Types.ObjectId): Promise<void> {
    for (const { id, kind, label } of this.listItems) {
      await assertSystemListItem(systemId, kind, id, label);
    }

    const Ability = require('../models/abilityModel');
    for (const { id, label } of this.abilities) {
      if (!(await Ability.exists({ _id: id, system: systemId }))) {
        throw new AppError(`${label} must be one of this system's abilities`, 400);
      }
    }

    const Skill = require('../models/skillModel');
    for (const { id, label } of this.skills) {
      if (!(await Skill.exists({ _id: id, system: systemId }))) {
        throw new AppError(`${label} must be one of this system's skills`, 400);
      }
    }

    if (!this.items.length) return;
    const Equipment = require('../models/equipmentModel');
    const found: Array<{ _id: Types.ObjectId; name: string; type: EquipmentKind }> = await Equipment.find(
      { _id: { $in: this.items.map(({ id }) => id) }, system: systemId },
      'name type',
      { skipPopulation: true }
    ).lean();
    for (const { id, label, allowed } of this.items) {
      if (self?.equals(id)) throw new AppError(`${label} can't be the item itself`, 400);
      const item = found.find((entry) => entry._id.equals(id));
      if (!item) throw new AppError(`${label} must be an item of this system`, 400);
      if (!allowed.includes(item.type)) {
        throw new AppError(`${label} must be ${allowed.join(' or ')}, and "${item.name}" is ${item.type}`, 400);
      }
    }
  }
}

const ITEMS_BUT_PACKS = EQUIPMENT_KINDS.filter((kind) => kind !== 'pack');

const parseWeapon = (raw: unknown, refs: ReferenceChecks): WeaponData => {
  const input = asObject(raw, 'weapon');
  const kind = input.kind;
  if (!WEAPON_KINDS.includes(kind as WeaponKind)) throw new AppError('weapon.kind must be "melee" or "ranged"', 400);

  const damage = asObject(input.damage, 'weapon.damage');
  const seenProperties = new Set<string>();
  const detailOwners: Record<'range' | 'versatileDice' | 'ammunition', number | null> = {
    range: null,
    versatileDice: null,
    ammunition: null
  };

  const properties = asArray(input.properties ?? [], 'weapon.properties', MAX_WEAPON_PROPERTIES).map((rawEntry, index) => {
    const label = `weapon.properties ${index + 1}`;
    const entry = asObject(rawEntry, label);
    const property = refs.listItem(entry.property, 'weapon-properties', `${label}: property`);
    if (seenProperties.has(property)) throw new AppError(`${label}: the weapon already has this property`, 400);
    seenProperties.add(property);

    // Each detail belongs to one property: "Ammunition (Range 80/320; Arrow)"
    for (const detail of ['range', 'versatileDice', 'ammunition'] as const) {
      if (entry[detail] === undefined) continue;
      if (detailOwners[detail] !== null) {
        throw new AppError(`Only one property of a weapon can have ${detail} (properties ${detailOwners[detail]! + 1} and ${index + 1} do)`, 400);
      }
      detailOwners[detail] = index;
    }

    let range: { normal: number; long: number } | undefined;
    if (entry.range !== undefined) {
      const rawRange = asObject(entry.range, `${label}: range`);
      const normal = wholeNumber(rawRange.normal, 1, MAX_RANGE, `${label}: normal range`);
      range = { normal, long: wholeNumber(rawRange.long, normal, MAX_RANGE, `${label}: long range`) };
    }

    return {
      property,
      ...(range && { range }),
      ...(entry.versatileDice !== undefined && {
        versatileDice: diceText(entry.versatileDice, `${label}: versatile damage`, false)
      }),
      ...(entry.ammunition !== undefined && {
        ammunition: refs.item(entry.ammunition, `${label}: ammunition`, ['gear'])
      })
    };
  });

  if (kind === 'ranged' && detailOwners.range === null) {
    throw new AppError('A ranged weapon needs a range on one of its properties (Ammunition or Thrown)', 400);
  }

  return {
    category: refs.listItem(input.category, 'weapon-categories', 'weapon.category'),
    kind: kind as WeaponKind,
    damage: {
      dice: diceText(damage.dice, 'weapon.damage.dice', true),
      damageType: refs.listItem(damage.damageType, 'damage-types', 'weapon.damage.damageType')
    },
    properties,
    ...(input.mastery !== undefined && {
      mastery: refs.listItem(input.mastery, 'mastery-properties', 'weapon.mastery')
    })
  };
};

/**
 * Armor: its category; its Armor Class, a base plus optionally an ability's
 * modifier (up to max), or a bonus (a shield) that adds no ability; an
 * ability score its wearer needs; and a skill its wearer has Disadvantage
 * on. Abilities and skills are the system's.
 */
const parseArmor = (raw: unknown, refs: ReferenceChecks): ArmorData => {
  const input = asObject(raw, 'armor');
  const armorClass = asObject(input.armorClass, 'armor.armorClass');
  const isBonus = optionalBoolean(armorClass.isBonus, 'armor.armorClass.isBonus');

  let ability: ArmorData['armorClass']['ability'];
  if (armorClass.ability !== undefined && armorClass.ability !== null) {
    if (isBonus) throw new AppError('A bonus to Armor Class (a shield) adds no ability modifier', 400, 'armor.armorClass.ability');
    const added = asObject(armorClass.ability, 'armor.armorClass.ability');
    ability = {
      ability: refs.ability(added.ability, 'armor.armorClass.ability.ability'),
      ...(added.max !== undefined && added.max !== null && {
        max: wholeNumber(added.max, 0, MAX_ABILITY_BONUS, 'armor.armorClass.ability.max')
      })
    };
  }

  let requirement: ArmorData['requirement'];
  if (input.requirement !== undefined && input.requirement !== null) {
    const needed = asObject(input.requirement, 'armor.requirement');
    requirement = {
      ability: refs.ability(needed.ability, 'armor.requirement.ability'),
      score: wholeNumber(needed.score, 1, MAX_SCORE, 'armor.requirement.score')
    };
  }

  return {
    category: refs.listItem(input.category, 'armor-categories', 'armor.category'),
    armorClass: {
      base: wholeNumber(armorClass.base, 0, MAX_ARMOR_CLASS, 'armor.armorClass.base'),
      ...(ability && { ability }),
      isBonus
    },
    ...(requirement && { requirement }),
    ...(input.disadvantageSkill !== undefined && input.disadvantageSkill !== null && {
      disadvantageSkill: refs.skill(input.disadvantageSkill, 'armor.disadvantageSkill')
    })
  };
};

const parseTool = (raw: unknown, refs: ReferenceChecks): ToolData => {
  const input = asObject(raw, 'tool');

  const utilize = asArray(input.utilize ?? [], 'tool.utilize', MAX_UTILIZE).map((rawEntry, index) => {
    const label = `tool.utilize ${index + 1}`;
    const entry = asObject(rawEntry, label);
    const text = typeof entry.text === 'string' ? entry.text.trim() : '';
    if (!text || text.length > UTILIZE_TEXT_MAX_LENGTH) {
      throw new AppError(`${label} needs text of 1 to ${UTILIZE_TEXT_MAX_LENGTH} characters`, 400);
    }
    return { text, ...(entry.dc !== undefined && { dc: wholeNumber(entry.dc, 1, MAX_DC, `${label}: DC`) }) };
  });

  const craftIds = asArray(input.craft ?? [], 'tool.craft', MAX_CRAFT);
  if (new Set(craftIds).size !== craftIds.length) throw new AppError('tool.craft lists an item twice', 400);

  return {
    proficiency: refs.listItem(input.proficiency, 'tool-proficiencies', 'tool.proficiency'),
    ability: refs.ability(input.ability, 'tool.ability'),
    utilize,
    craft: craftIds.map((id, index) => refs.item(id, `tool.craft ${index + 1}`, ITEMS_BUT_PACKS))
  };
};

const parseGear = (raw: unknown, refs: ReferenceChecks): GearData => {
  const input = asObject(raw, 'gear');
  return { category: refs.listItem(input.category, 'gear-categories', 'gear.category') };
};

const parsePack = (raw: unknown, refs: ReferenceChecks): PackData => {
  const input = asObject(raw, 'pack');
  const entries = asArray(input.contents, 'pack.contents', MAX_PACK_CONTENTS);
  if (!entries.length) throw new AppError('A pack needs at least one item', 400);

  const seen = new Set<unknown>();
  return {
    contents: entries.map((rawEntry, index) => {
      const label = `pack.contents ${index + 1}`;
      const entry = asObject(rawEntry, label);
      if (seen.has(entry.item)) throw new AppError(`${label}: the pack already has this item`, 400);
      seen.add(entry.item);
      return {
        // No packs inside packs
        item: refs.item(entry.item, label, ITEMS_BUT_PACKS),
        quantity: wholeNumber(entry.quantity, 1, MAX_PACK_QUANTITY, `${label}: quantity`)
      };
    })
  };
};

const DETAIL_PARSERS: {
  [K in EquipmentKind]: (raw: unknown, refs: ReferenceChecks) => NonNullable<EquipmentSaveData[K]>;
} = {
  weapon: parseWeapon,
  armor: parseArmor,
  tool: parseTool,
  gear: parseGear,
  pack: parsePack
};

/**
 * Validates an item create or update body (EquipmentInput) against its
 * system. Only the fields below are read; anything else (slug, system, _id,
 * timestamps) is ignored. A create needs a name, a type and the type's
 * details. An update can't change the type, and replaces the details it
 * sends whole. Details of another type are refused, every list item,
 * ability and currency must be the system's, and items it points at must be
 * of the system (ammunition: gear; pack contents: no packs). Name length is
 * also checked by the model; the controller checks the name is free.
 */
export const parseEquipmentInput = async (
  body: unknown,
  system: EquipmentSystemContext,
  stored?: StoredEquipment
): Promise<ParsedEquipment> => {
  const input = (body ?? {}) as Fields;
  const has = (field: string) => input[field] !== undefined;
  const problems = new FieldErrors();
  const data: EquipmentSaveData = {};
  const unset: ParsedEquipment['unset'] = [];
  const refs = new ReferenceChecks();

  if (has('name')) {
    await problems.check('name', () => {
      const name = typeof input.name === 'string' ? input.name.trim() : '';
      if (name.length < EQUIPMENT_NAME_MIN_LENGTH || name.length > EQUIPMENT_NAME_MAX_LENGTH) {
        throw new AppError(
          `An item name must have ${EQUIPMENT_NAME_MIN_LENGTH} to ${EQUIPMENT_NAME_MAX_LENGTH} characters`,
          400
        );
      }
      data.name = name;
    });
  } else if (!stored) {
    problems.add('name', 'An item must have a name');
  }

  // The type decides which details are read: nothing more is checked without it
  let type: EquipmentKind;
  if (stored) {
    if (has('type') && input.type !== stored.type) {
      problems.add('type', `An item's type can't change (this one is ${stored.type})`);
    }
    type = stored.type;
  } else {
    if (!isEquipmentKind(input.type)) {
      problems.add('type', `An item needs a type: ${EQUIPMENT_KINDS.join(', ')}`);
      problems.throwIfAny();
    }
    type = input.type as EquipmentKind;
    data.type = type;
  }

  const otherDetails = EQUIPMENT_KINDS.find((kind) => kind !== type && has(kind));
  if (otherDetails) problems.add(otherDetails, `A ${type} item can't have ${otherDetails} details`);
  if (has(type)) {
    // Narrowed per type by DETAIL_PARSERS
    await problems.check(type, () => {
      (data as Record<EquipmentKind, unknown>)[type] = DETAIL_PARSERS[type](input[type], refs);
    });
  } else if (!stored) {
    problems.add(type, `A ${type} item needs its ${type} details`);
  }

  if (has('description')) await problems.check('description', () => { data.description = parseRichText(input.description, 'description') ?? ''; });

  if (input.cost === null) {
    unset.push('cost');
  } else if (has('cost')) {
    await problems.check('cost', () => {
      const cost = asObject(input.cost, 'cost');
      const currency = idText(cost.currency, 'cost.currency');
      if (!system.currencyIds.some((id) => id.equals(currency))) {
        throw new AppError("cost.currency must be one of this system's currencies", 400);
      }
      data.cost = { amount: wholeNumber(cost.amount, 0, MAX_COST, 'cost.amount'), currency };
    });
  }

  if (input.weight === null) {
    unset.push('weight');
  } else if (has('weight')) {
    await problems.check('weight', () => {
      const weight = input.weight;
      if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 0 || weight > MAX_WEIGHT) {
        throw new AppError(`weight must be a number from 0 to ${MAX_WEIGHT}`, 400);
      }
      data.weight = weight;
    });
  }

  if (has('images')) await problems.check('images', () => { data.images = parseOrderedImages(input.images); });
  await problems.check('', () => assertMediaInSystem(system.id, data));
  problems.throwIfAny();

  // References to the system's lists and items, once every field is valid
  await refs.run(system.id, stored?.id);

  return { data, unset };
};
