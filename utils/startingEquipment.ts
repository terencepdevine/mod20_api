import { Types } from 'mongoose';
import { isHexId } from './objectId';

const AppError = require('./appError');

export const MAX_STARTING_EQUIPMENT_OPTIONS = 4;
export const STARTING_EQUIPMENT_LABEL_MAX_LENGTH = 10;
export const MAX_STARTING_EQUIPMENT_ITEMS = 30;
export const MAX_STARTING_EQUIPMENT_QUANTITY = 1000;
export const STARTING_EQUIPMENT_NOTE_MAX_LENGTH = 500;
const MAX_MONEY = 1_000_000;

/** Starting equipment as stored; a kept option carries its _id */
export interface StartingEquipmentSaveData {
  options: Array<{
    _id?: string;
    label: string;
    items: Array<{ item: string; quantity: number }>;
    money?: { amount: number; currency: string };
  }>;
  note?: string;
}

type Fields = Record<string, unknown>;

const asObject = (value: unknown, label: string): Fields => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AppError(`${label} must be an object`, 400);
  }
  return value as Fields;
};

const wholeNumber = (value: unknown, min: number, max: number, label: string): number => {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new AppError(`${label} must be a whole number from ${min} to ${max}`, 400);
  }
  return value;
};

const isId = (value: unknown): value is string => typeof value === 'string' && isHexId(value);

/**
 * Validates starting equipment (StartingEquipmentInput) for anything that
 * grants it (roles; later backgrounds): 1 to 4 options with unique labels,
 * each with items, money or both. Items must be the system's (each once per
 * option, 1 or more of it), money a whole amount of one of the system's
 * currencies. An option sent with an id keeps it; the id must be one of
 * storedOptionIds.
 */
export const parseStartingEquipment = async (
  raw: unknown,
  systemId: Types.ObjectId,
  storedOptionIds: string[] = []
): Promise<StartingEquipmentSaveData> => {
  const input = asObject(raw, 'startingEquipment');
  const rawOptions = input.options;
  if (!Array.isArray(rawOptions) || rawOptions.length < 1 || rawOptions.length > MAX_STARTING_EQUIPMENT_OPTIONS) {
    throw new AppError(`Starting equipment needs 1 to ${MAX_STARTING_EQUIPMENT_OPTIONS} options`, 400);
  }

  const System = require('../models/systemModel');
  const Equipment = require('../models/equipmentModel');
  const system: { gameplay: { currencies: Array<{ _id: Types.ObjectId }> } } | null = await System.findById(
    systemId,
    'gameplay.currencies',
    { skipPopulation: true }
  ).lean();
  const currencyIds = system?.gameplay.currencies.map((currency) => currency._id) ?? [];

  const labels = new Set<string>();
  const optionIds = new Set<string>();
  const itemIds = new Set<string>();

  const options = rawOptions.map((rawOption: unknown, index: number) => {
    const option = asObject(rawOption, `Option ${index + 1}`);
    const label = typeof option.label === 'string' ? option.label.trim() : '';
    const position = label ? `Option ${label}` : `Option ${index + 1}`;
    if (!label || label.length > STARTING_EQUIPMENT_LABEL_MAX_LENGTH) {
      throw new AppError(`Option ${index + 1} needs a label of 1 to ${STARTING_EQUIPMENT_LABEL_MAX_LENGTH} characters`, 400);
    }
    if (labels.has(label.toLowerCase())) throw new AppError(`Two options are labelled "${label}"`, 400);
    labels.add(label.toLowerCase());

    if (option.id !== undefined) {
      if (!isId(option.id) || !storedOptionIds.includes(option.id)) {
        throw new AppError(`${position} has an id that isn't one of the stored options`, 400);
      }
      if (optionIds.has(option.id)) throw new AppError(`${position} appears twice`, 400);
      optionIds.add(option.id);
    }

    const rawItems = option.items ?? [];
    if (!Array.isArray(rawItems) || rawItems.length > MAX_STARTING_EQUIPMENT_ITEMS) {
      throw new AppError(`${position} can have at most ${MAX_STARTING_EQUIPMENT_ITEMS} items`, 400);
    }
    const seen = new Set<string>();
    const items = rawItems.map((rawEntry: unknown, itemIndex: number) => {
      const entry = asObject(rawEntry, `${position}, item ${itemIndex + 1}`);
      if (!isId(entry.item)) throw new AppError(`${position}, item ${itemIndex + 1} must be an item id`, 400);
      if (seen.has(entry.item)) throw new AppError(`${position} lists an item twice`, 400);
      seen.add(entry.item);
      itemIds.add(entry.item);
      return {
        item: entry.item,
        quantity: wholeNumber(
          entry.quantity,
          1,
          MAX_STARTING_EQUIPMENT_QUANTITY,
          `${position}, item ${itemIndex + 1}: quantity`
        )
      };
    });

    let money: StartingEquipmentSaveData['options'][number]['money'];
    if (option.money !== undefined && option.money !== null) {
      const rawMoney = asObject(option.money, `${position}: money`);
      if (!isId(rawMoney.currency) || !currencyIds.some((id) => id.equals(rawMoney.currency as string))) {
        throw new AppError(`${position}: money must be in one of this system's currencies`, 400);
      }
      money = {
        amount: wholeNumber(rawMoney.amount, 1, MAX_MONEY, `${position}: money`),
        currency: rawMoney.currency
      };
    }

    if (!items.length && !money) throw new AppError(`${position} needs items, money or both`, 400);

    return { ...(option.id !== undefined && { _id: option.id as string }), label, items, ...(money && { money }) };
  });

  if (itemIds.size) {
    const found = await Equipment.countDocuments({ _id: { $in: [...itemIds] }, system: systemId });
    if (found !== itemIds.size) throw new AppError("Starting equipment items must be this system's items", 400);
  }

  let note: string | undefined;
  if (input.note !== undefined && input.note !== null) {
    if (typeof input.note !== 'string') throw new AppError('startingEquipment.note must be text', 400);
    note = input.note.trim();
    if (note.length > STARTING_EQUIPMENT_NOTE_MAX_LENGTH) {
      throw new AppError(`The starting equipment note must have ${STARTING_EQUIPMENT_NOTE_MAX_LENGTH} characters or fewer`, 400);
    }
  }

  return { options, ...(note && { note }) };
};
