import { Types } from 'mongoose';
import { SystemLongDistanceUnit, SystemUnit, SystemUnits } from '@mod20/types';
import { findItemsInUse, ItemReference } from './systemListRefs';

const AppError = require('./appError');

export const MAX_CURRENCIES = 10;
export const CURRENCY_NAME_MAX_LENGTH = 30;
export const ABBREVIATION_MAX_LENGTH = 5;
export const UNIT_NAME_MAX_LENGTH = 20;
export const PER_DISTANCE_MIN = 2;
export const PER_DISTANCE_MAX = 999999;

/**
 * A currency as stored: its _id is what prices point at
 */
export interface StoredCurrency {
  _id: Types.ObjectId;
  name: string;
  abbreviation: string;
  value: number;
}

export interface CurrencySettings {
  currencies: StoredCurrency[];
  displayCurrency: Types.ObjectId;
}

// The 5e coins, valued in copper
const FIVE_E_CURRENCIES = [
  { name: 'Copper Piece', abbreviation: 'CP', value: 1 },
  { name: 'Silver Piece', abbreviation: 'SP', value: 10 },
  { name: 'Electrum Piece', abbreviation: 'EP', value: 50 },
  { name: 'Gold Piece', abbreviation: 'GP', value: 100 },
  { name: 'Platinum Piece', abbreviation: 'PP', value: 1000 }
];
const FIVE_E_DISPLAY_CURRENCY = 'GP';

// A new system's units; existing systems keep theirs
export const DEFAULT_UNITS: Required<SystemUnits> = {
  distance: { name: 'foot', plural: 'feet', abbreviation: 'ft' },
  longDistance: { name: 'mile', plural: 'miles', abbreviation: 'mi', perDistance: 5280 },
  weight: { name: 'pound', plural: 'pounds', abbreviation: 'lb' }
};

/**
 * The 5e coins with new ids, displaying gold. A new system starts with them;
 * scripts/migrateSystemCurrencies.js gives them to existing systems.
 */
export const defaultCurrencies = (): CurrencySettings => {
  const currencies = FIVE_E_CURRENCIES.map((currency) => ({ ...currency, _id: new Types.ObjectId() }));
  const display = currencies.find((currency) => currency.abbreviation === FIVE_E_DISPLAY_CURRENCY)!;
  return { currencies, displayCurrency: display._id };
};

/**
 * Every field that stores a currency id (prices). Saving a system's
 * currencies refuses to remove one still referenced here.
 */
export const CURRENCY_REFERENCES: ItemReference[] = [
  { modelName: 'Equipment', path: 'cost.currency', usedBy: 'equipment' },
  { modelName: 'Role', path: 'startingEquipment.options.money.currency', usedBy: 'roles (starting equipment)' },
  { modelName: 'Background', path: 'startingEquipment.options.money.currency', usedBy: 'backgrounds (starting equipment)' },
  { modelName: 'Power', path: 'components.cost.currency', usedBy: 'powers (component costs)' }
];

// A trimmed text of 1 to max characters, or a 400
const requireText = (value: unknown, max: number, label: string): string => {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > max) throw new AppError(`${label} must have 1 to ${max} characters`, 400);
  return text;
};

// Throws a 400 unless the values are distinct, ignoring case
const assertDistinct = (values: string[], label: string) => {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value.toLowerCase())) throw new AppError(`Two currencies have the ${label} "${value}"`, 400);
    seen.add(value.toLowerCase());
  }
};

/**
 * Validates a currencies save (SystemCurrencyInput[]) against the stored
 * ones: 1 to 10 currencies with names and abbreviations unique in the system
 * (ignoring case), whole values of 1 or more with the smallest worth 1, and
 * exactly one display currency. Currencies sent with an id keep it (it must
 * be one of the stored ones); new ones get an id here, so the display
 * currency can point at them. Removing a currency something still prices in
 * is refused. Returns the currencies in the order sent.
 */
export const parseCurrencies = async (raw: unknown, stored: StoredCurrency[]): Promise<CurrencySettings> => {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > MAX_CURRENCIES) {
    throw new AppError(`currencies must be a list of 1 to ${MAX_CURRENCIES} currencies`, 400);
  }

  const storedIds = stored.map((currency) => currency._id.toString());
  const keptIds = new Set<string>();
  let displayCurrency: Types.ObjectId | null = null;

  const currencies = raw.map((entry: unknown, index: number) => {
    const { id, name, abbreviation, value, display } = (entry ?? {}) as Record<string, unknown>;
    const label = `Currency ${index + 1}`;

    if (id !== undefined && id !== null && id !== '') {
      if (typeof id !== 'string' || !storedIds.includes(id)) {
        throw new AppError(`${label} is not one of this system's currencies`, 400);
      }
      if (keptIds.has(id)) throw new AppError(`${label} appears twice`, 400);
      keptIds.add(id);
    }
    if (!Number.isInteger(value) || (value as number) < 1) {
      throw new AppError(`${label}: value must be a whole number of 1 or more`, 400);
    }
    if (display !== undefined && typeof display !== 'boolean') {
      throw new AppError(`${label}: display must be true or false`, 400);
    }

    const currency: StoredCurrency = {
      _id: typeof id === 'string' && id ? new Types.ObjectId(id) : new Types.ObjectId(),
      name: requireText(name, CURRENCY_NAME_MAX_LENGTH, `${label}: name`),
      abbreviation: requireText(abbreviation, ABBREVIATION_MAX_LENGTH, `${label}: abbreviation`),
      value: value as number
    };
    if (display) {
      if (displayCurrency) throw new AppError('Only one currency can be the display currency', 400);
      displayCurrency = currency._id;
    }
    return currency;
  });

  assertDistinct(currencies.map((currency) => currency.name), 'name');
  assertDistinct(currencies.map((currency) => currency.abbreviation), 'abbreviation');
  if (Math.min(...currencies.map((currency) => currency.value)) !== 1) {
    throw new AppError('The smallest currency must have a value of 1 (other values count it)', 400);
  }
  if (!displayCurrency) throw new AppError('Choose the currency prices are shown in (display)', 400);

  const removed = stored.filter((currency) => !keptIds.has(currency._id.toString()));
  if (removed.length) {
    const inUse = await findItemsInUse(CURRENCY_REFERENCES, removed);
    if (inUse.length) throw new AppError(`Can't remove currencies that are in use. ${inUse.join('. ')}.`, 400);
  }

  return { currencies, displayCurrency };
};

// A unit's fields sent, each merged over the stored one (all needed for a new unit)
const parseUnit = (raw: unknown, stored: Partial<SystemUnit>, label: string): SystemUnit => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new AppError(`${label} must be { name, plural, abbreviation }`, 400);
  }
  const input = raw as Record<string, unknown>;
  const field = (key: 'name' | 'plural' | 'abbreviation', max: number) =>
    input[key] === undefined && stored[key] ? stored[key]! : requireText(input[key], max, `${label}.${key}`);
  return {
    name: field('name', UNIT_NAME_MAX_LENGTH),
    plural: field('plural', UNIT_NAME_MAX_LENGTH),
    abbreviation: field('abbreviation', ABBREVIATION_MAX_LENGTH)
  };
};

const parseLongDistanceUnit = (raw: unknown, stored: Partial<SystemLongDistanceUnit> = {}): SystemLongDistanceUnit => {
  const unit = parseUnit(raw, stored, 'units.longDistance');
  const { perDistance } = raw as Record<string, unknown>;
  const value = perDistance === undefined ? stored.perDistance : perDistance;
  if (!Number.isInteger(value) || (value as number) < PER_DISTANCE_MIN || (value as number) > PER_DISTANCE_MAX) {
    throw new AppError(
      `units.longDistance.perDistance must be a whole number from ${PER_DISTANCE_MIN} to ${PER_DISTANCE_MAX}`,
      400,
      'units.longDistance.perDistance'
    );
  }
  return { ...unit, perDistance: value as number };
};

/**
 * Validates a units save (SystemUnitsInput) merged over the stored units. A
 * new system starts with feet, miles and pounds. Each unit has a name and a
 * plural of 1 to 20 characters and an abbreviation of 1 to 5; the long
 * distance unit also says how many distance units it is (perDistance, 2 to
 * 999999). Any unit or field can be left out to keep it; longDistance: null
 * removes it (parseGameplaySettings refuses that while a power's range uses
 * it).
 */
export const parseUnits = (raw: unknown, stored: Partial<SystemUnits> = {}): SystemUnits => {
  const isNew = !stored.distance?.name;
  const current: SystemUnits = isNew
    ? DEFAULT_UNITS
    : {
        distance: stored.distance!,
        ...(stored.longDistance?.name && { longDistance: stored.longDistance }),
        weight: stored.weight!
      };
  if (raw === undefined) return current;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new AppError('units must be { distance, longDistance, weight }', 400);
  }
  const { distance, longDistance, weight } = raw as Record<string, unknown>;
  const longDistanceUnit =
    longDistance === null
      ? undefined
      : longDistance === undefined
        ? current.longDistance
        : parseLongDistanceUnit(longDistance, current.longDistance);
  return {
    distance: distance === undefined ? current.distance : parseUnit(distance, current.distance, 'units.distance'),
    ...(longDistanceUnit && { longDistance: longDistanceUnit }),
    weight: weight === undefined ? current.weight : parseUnit(weight, current.weight, 'units.weight')
  };
};
