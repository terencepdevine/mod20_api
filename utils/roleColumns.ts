import { Types } from 'mongoose';
import { RoleColumnFormat } from '@mod20/types';

const AppError = require('./appError');

export const ROLE_COLUMN_FORMATS: RoleColumnFormat[] = ['number', 'dice', 'bonus', 'distance', 'text'];
export const MAX_ROLE_COLUMNS = 10;
export const ROLE_COLUMN_NAME_MAX_LENGTH = 40;
export const ROLE_COLUMN_TEXT_MAX_LENGTH = 20;

/**
 * A column ready to store. Kept columns carry their _id; new ones get one
 * from Mongoose.
 */
export interface RoleColumnSaveData {
  _id?: Types.ObjectId;
  name: string;
  format: RoleColumnFormat;
  values: string[];
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A distance in the system's unit ("10 ft"), as stored, or null when it
 * isn't one. The unit can follow with or without a space and end with a
 * period ("10ft", "10 ft.").
 */
export const parseDistance = (value: string, unit: string): string | null => {
  const match = new RegExp(`^(\\d{1,5})\\s*${escapeRegExp(unit)}\\.?$`, 'i').exec(value);
  return match ? `${Number(match[1])} ${unit}` : null;
};

/**
 * Reads one value in a format and returns it as stored, or null when it isn't
 * valid. Values are trimmed; "" is no value at that level. Dice are stored in
 * lower case (1d6), distances with the system's distance unit ("10 ft").
 */
const VALUE_PARSERS: Record<RoleColumnFormat, (value: string, distanceUnit: string) => string | null> = {
  number: (value) => (/^\d{1,6}$/.test(value) ? String(Number(value)) : null),
  dice: (value) => {
    const match = /^([1-9]\d{0,2})d([1-9]\d{0,2})$/i.exec(value);
    return match ? `${match[1]}d${match[2]}` : null;
  },
  bonus: (value) => (/^[+-]\d{1,3}$/.test(value) ? value : null),
  distance: parseDistance,
  text: (value) => (value.length <= ROLE_COLUMN_TEXT_MAX_LENGTH ? value : null)
};

const formatHint = (format: RoleColumnFormat, distanceUnit: string): string =>
  ({
    number: 'a whole number of 0 or more',
    dice: 'dice such as 1d6',
    bonus: 'a bonus such as +2 or -1',
    distance: `a distance such as 10 ${distanceUnit}`,
    text: `text of ${ROLE_COLUMN_TEXT_MAX_LENGTH} characters or fewer`
  })[format];

/**
 * Validates a role's class table columns (RoleColumnInput) and returns them
 * ready to store, in the order sent. At most MAX_ROLE_COLUMNS; names 1-40
 * characters and unique within the role (ignoring case); one value per level
 * up to maxLevel, each valid for the column's format or "" for none. An id
 * keeps an existing column, so it must be one of existingIds. Distances use
 * the system's distance unit abbreviation (distanceUnit).
 */
export const parseRoleColumns = (
  raw: unknown,
  maxLevel: number,
  existingIds: string[],
  distanceUnit: string
): RoleColumnSaveData[] => {
  if (!Array.isArray(raw)) throw new AppError('columns must be a list', 400);
  if (raw.length > MAX_ROLE_COLUMNS) {
    throw new AppError(`A role can have at most ${MAX_ROLE_COLUMNS} columns`, 400);
  }

  const names = new Set<string>();
  const ids = new Set<string>();

  return raw.map((entry: unknown, index: number) => {
    const { id, name, format, values } = (entry ?? {}) as Record<string, unknown>;
    const position = `Column ${index + 1}`;

    if (id !== undefined) {
      if (typeof id !== 'string' || !existingIds.includes(id)) {
        throw new AppError(`${position} is not one of this role's columns`, 400);
      }
      if (ids.has(id)) throw new AppError(`${position} appears twice`, 400);
      ids.add(id);
    }

    const trimmedName = typeof name === 'string' ? name.trim() : '';
    if (!trimmedName || trimmedName.length > ROLE_COLUMN_NAME_MAX_LENGTH) {
      throw new AppError(`${position} needs a name of 1 to ${ROLE_COLUMN_NAME_MAX_LENGTH} characters`, 400);
    }
    const key = trimmedName.toLowerCase();
    if (names.has(key)) throw new AppError(`Two columns are named "${trimmedName}"`, 400);
    names.add(key);

    const label = `Column "${trimmedName}"`;
    if (!ROLE_COLUMN_FORMATS.includes(format as RoleColumnFormat)) {
      throw new AppError(`${label}: format must be one of ${ROLE_COLUMN_FORMATS.join(', ')}`, 400);
    }
    const columnFormat = format as RoleColumnFormat;

    if (!Array.isArray(values) || values.length !== maxLevel) {
      throw new AppError(`${label} needs one value per level (${maxLevel})`, 400);
    }
    const parsedValues = values.map((value: unknown, valueIndex: number) => {
      if (typeof value !== 'string') {
        throw new AppError(`${label}, level ${valueIndex + 1}: values must be text`, 400);
      }
      const trimmed = value.trim();
      if (!trimmed) return '';
      const parsed = VALUE_PARSERS[columnFormat](trimmed, distanceUnit);
      if (parsed === null) {
        throw new AppError(
          `${label}, level ${valueIndex + 1}: "${trimmed}" is not ${formatHint(columnFormat, distanceUnit)}`,
          400
        );
      }
      return parsed;
    });

    return {
      ...(id !== undefined && { _id: new Types.ObjectId(id as string) }),
      name: trimmedName,
      format: columnFormat,
      values: parsedValues
    };
  });
};
