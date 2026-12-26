import { Types } from 'mongoose';
import {
  PowerSystemFormulas,
  PowerSystemLabels,
  PowerSystemRules,
  ResourceTableMulticlass,
  SingleTierRow
} from '@mod20/types';
import { fitToLevels } from './systemGameplay';

/**
 * A resource table as stored: its _id is what roles point at. Rows have one
 * entry per character level of the game system.
 */
export type StoredResourceTable = {
  _id: Types.ObjectId;
  name: string;
  recharge: Types.ObjectId; // A recharges item
  multiclass: ResourceTableMulticlass | null;
} & (
  | { kind: 'slots'; rows: number[][] }
  | { kind: 'singleTier'; rows: SingleTierRow[] }
  | { kind: 'pool'; unit: string; rows: number[]; tierCosts: number[] }
  | { kind: 'capacity'; unit: string; rows: number[] }
);

export interface StoredPowerCategory {
  _id: Types.ObjectId;
  name: string;
  description?: string;
}

export interface StoredPowerComponent {
  _id: Types.ObjectId;
  name: string;
  abbreviation: string;
  hasDetails: boolean;
  hasCost: boolean;
  canBeConsumed: boolean;
}

export const DEFAULT_MAX_TIER = 9;

export const DEFAULT_LABELS: PowerSystemLabels = {
  power: { singular: 'Spell', plural: 'Spells' },
  tier: 'Level',
  tierZero: 'Cantrip',
  prepared: 'Prepared',
  focus: 'Spellcasting Focus',
  book: 'Spellbook'
};

export const DEFAULT_RULES: PowerSystemRules = {
  ritual: { enabled: true, label: 'Ritual' },
  concentration: { enabled: true, label: 'Concentration' },
  book: { enabled: true },
  focus: { enabled: true }
};

// 5e: save DC 8 + modifier + proficiency bonus; attack modifier + proficiency bonus
export const DEFAULT_FORMULAS: PowerSystemFormulas = {
  saveDC: { enabled: true, base: 8, addAbility: true, addProficiencyBonus: true },
  attack: { enabled: true, addAbility: true, addProficiencyBonus: true }
};

// The schools of magic (SRD 5.2)
const FIVE_E_CATEGORIES = [
  { name: 'Abjuration', description: '<p>Spells that block, banish or protect.</p>' },
  { name: 'Conjuration', description: '<p>Spells that summon creatures or objects, or transport them.</p>' },
  { name: 'Divination', description: '<p>Spells that reveal information.</p>' },
  { name: 'Enchantment', description: '<p>Spells that affect minds.</p>' },
  { name: 'Evocation', description: '<p>Spells that create powerful energy, such as fire, lightning or healing.</p>' },
  { name: 'Illusion', description: '<p>Spells that deceive the senses or minds of others.</p>' },
  { name: 'Necromancy', description: '<p>Spells that manipulate life and death.</p>' },
  { name: 'Transmutation', description: '<p>Spells that change the properties of a creature, an object or the environment.</p>' }
];

const FIVE_E_COMPONENTS = [
  { name: 'Verbal', abbreviation: 'V', hasDetails: false, hasCost: false, canBeConsumed: false },
  { name: 'Somatic', abbreviation: 'S', hasDetails: false, hasCost: false, canBeConsumed: false },
  { name: 'Material', abbreviation: 'M', hasDetails: true, hasCost: true, canBeConsumed: true }
];

// Uses of each tier from 1st, by class level 1 to 20 (SRD 5.2)
const FULL_CASTER: number[][] = [
  [2],
  [3],
  [4, 2],
  [4, 3],
  [4, 3, 2],
  [4, 3, 3],
  [4, 3, 3, 1],
  [4, 3, 3, 2],
  [4, 3, 3, 3, 1],
  [4, 3, 3, 3, 2],
  [4, 3, 3, 3, 2, 1],
  [4, 3, 3, 3, 2, 1],
  [4, 3, 3, 3, 2, 1, 1],
  [4, 3, 3, 3, 2, 1, 1],
  [4, 3, 3, 3, 2, 1, 1, 1],
  [4, 3, 3, 3, 2, 1, 1, 1],
  [4, 3, 3, 3, 2, 1, 1, 1, 1],
  [4, 3, 3, 3, 3, 1, 1, 1, 1],
  [4, 3, 3, 3, 3, 2, 1, 1, 1],
  [4, 3, 3, 3, 3, 2, 2, 1, 1]
];

// Paladin and Ranger (2024): slots from level 1
const HALF_CASTER: number[][] = [
  [2],
  [2],
  [3],
  [3],
  [4, 2],
  [4, 2],
  [4, 3],
  [4, 3],
  [4, 3, 2],
  [4, 3, 2],
  [4, 3, 3],
  [4, 3, 3],
  [4, 3, 3, 1],
  [4, 3, 3, 1],
  [4, 3, 3, 2],
  [4, 3, 3, 2],
  [4, 3, 3, 3, 1],
  [4, 3, 3, 3, 1],
  [4, 3, 3, 3, 2],
  [4, 3, 3, 3, 2]
];

// Eldritch Knight and Arcane Trickster: slots from level 3
const THIRD_CASTER: number[][] = [
  [],
  [],
  [2],
  [3],
  [3],
  [3],
  [4, 2],
  [4, 2],
  [4, 2],
  [4, 3],
  [4, 3],
  [4, 3],
  [4, 3, 2],
  [4, 3, 2],
  [4, 3, 2],
  [4, 3, 3],
  [4, 3, 3],
  [4, 3, 3],
  [4, 3, 3, 1],
  [4, 3, 3, 1]
];

// Warlock: 1 slot, then 2 (levels 2-10), 3 (11-16) and 4 (17+); the slot
// level rises every other level to 5th at 9
const PACT_MAGIC: SingleTierRow[] = Array.from({ length: 20 }, (_, index) => {
  const level = index + 1;
  return {
    uses: level === 1 ? 1 : level <= 10 ? 2 : level <= 16 ? 3 : 4,
    tier: Math.min(Math.ceil(level / 2), 5)
  };
});

/**
 * The ids of the recharges a new game system was just seeded with, for the
 * 5e tables: slots come back on a Long Rest, Pact Magic on a Short Rest
 */
export interface SeededRecharges {
  longRest: Types.ObjectId;
  shortRest: Types.ObjectId;
}

/**
 * The 5e resource tables (SRD 5.2), rows for levels 1 to 20. Full, Half and
 * Third Caster count toward multiclassing; Pact Magic is kept separate.
 * recharge names which of the seeded recharges restores them.
 */
export const FIVE_E_RESOURCE_TABLES = [
  {
    name: 'Full Caster',
    kind: 'slots' as const,
    recharge: 'longRest' as const,
    rows: FULL_CASTER,
    multiclass: { fraction: 1 as const, rounding: 'down' as const }
  },
  {
    name: 'Half Caster',
    kind: 'slots' as const,
    recharge: 'longRest' as const,
    rows: HALF_CASTER,
    multiclass: { fraction: 0.5 as const, rounding: 'up' as const }
  },
  {
    name: 'Third Caster',
    kind: 'slots' as const,
    recharge: 'longRest' as const,
    rows: THIRD_CASTER,
    multiclass: { fraction: 0.333 as const, rounding: 'down' as const }
  },
  { name: 'Pact Magic', kind: 'singleTier' as const, recharge: 'shortRest' as const, rows: PACT_MAGIC, multiclass: null }
];
const FIVE_E_MULTICLASS_TABLE = 'Full Caster';

// A row of exactly maxTier numbers: missing tiers are 0, extra ones dropped
export const fitTierWidth = (row: number[], maxTier: number): number[] =>
  Array.from({ length: maxTier }, (_, index) => row[index] ?? 0);

/**
 * A table's rows fitted to maxLevel: extra levels repeat the last row (or an
 * empty one), levels past maxLevel are dropped. Tier widths are left alone.
 */
export const fitTableToLevels = (table: StoredResourceTable, maxLevel: number): StoredResourceTable => {
  switch (table.kind) {
    case 'slots':
      return { ...table, rows: fitToLevels(table.rows, maxLevel, [] as number[]).map((row) => [...row]) };
    case 'singleTier':
      return { ...table, rows: fitToLevels(table.rows, maxLevel, { uses: 0, tier: 1 }).map((row) => ({ ...row })) };
    default:
      return { ...table, rows: fitToLevels(table.rows, maxLevel, 0) };
  }
};

/**
 * The 5e Spellcasting power system (2024 rules, SRD 5.2) with new ids and
 * rows fitted to maxLevel (past level 20 each table repeats its level 20
 * row). Every new game system starts with it, its tables restored by the
 * recharges the system was just seeded with.
 */
export const fiveEPowerSystem = (maxLevel: number, recharges: SeededRecharges) => {
  const resourceTables: StoredResourceTable[] = FIVE_E_RESOURCE_TABLES.map((table) => {
    const stored = { ...table, recharge: recharges[table.recharge], _id: new Types.ObjectId() } as StoredResourceTable;
    const fitted = fitTableToLevels(stored, maxLevel);
    return fitted.kind === 'slots'
      ? { ...fitted, rows: fitted.rows.map((row) => fitTierWidth(row, DEFAULT_MAX_TIER)) }
      : fitted;
  });
  return {
    name: 'Spellcasting',
    description:
      '<p>Spellcasters cast spells by expending spell slots. Cantrips can be cast at will. A spell with the Ritual tag can be cast as a ritual, taking 10 minutes longer and no slot; a spell that needs Concentration ends if you lose concentration or cast another such spell.</p>',
    labels: DEFAULT_LABELS,
    maxTier: DEFAULT_MAX_TIER,
    rules: DEFAULT_RULES,
    formulas: DEFAULT_FORMULAS,
    categories: FIVE_E_CATEGORIES.map((category) => ({ ...category, _id: new Types.ObjectId() })),
    components: FIVE_E_COMPONENTS.map((component) => ({ ...component, _id: new Types.ObjectId() })),
    resourceTables,
    multiclassTable: resourceTables.find((table) => table.name === FIVE_E_MULTICLASS_TABLE)!._id,
    order: 0
  };
};
