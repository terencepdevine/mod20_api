import { Types } from 'mongoose';
import { RoleColumnFormat } from '@mod20/types';

import AppError = require('./appError');
import { escapeRegex } from './listQuery';
import { FieldError } from './fieldErrors';
import { isHexId } from './objectId';
import { TempKeys } from './tempKeys';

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

/**
 * A distance in the system's unit ("10 ft"), as stored, or null when it
 * isn't one. The unit can follow with or without a space and end with a
 * period ("10ft", "10 ft.").
 */
export const parseDistance = (value: string, unit: string): string | null => {
  const match = new RegExp(`^(\\d{1,5})\\s*${escapeRegex(unit)}\\.?$`, 'i').exec(value);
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
 * keeps an existing column, so it must be one of existingIds; a new column's
 * key (newIds, from assignTempKeys) gives it its id. Distances use the
 * system's distance unit abbreviation (distanceUnit). Every problem is
 * reported, each at its path ("2.values.4").
 */
export const parseRoleColumns = (
  raw: unknown,
  maxLevel: number,
  existingIds: string[],
  distanceUnit: string,
  newIds: TempKeys = new Map()
): RoleColumnSaveData[] => {
  if (!Array.isArray(raw)) throw new AppError('columns must be a list', 400);
  if (raw.length > MAX_ROLE_COLUMNS) {
    throw new AppError(`A role can have at most ${MAX_ROLE_COLUMNS} columns`, 400);
  }

  const names = new Set<string>();
  const ids = new Set<string>();
  const problems: FieldError[] = [];
  const problem = (field: string, message: string) => problems.push({ field, message });

  const columns = raw.map((entry: unknown, index: number): RoleColumnSaveData => {
    const { id, key, name, format, values } = (entry ?? {}) as Record<string, unknown>;
    const position = `Column ${index + 1}`;

    if (id !== undefined) {
      if (typeof id !== 'string' || !existingIds.includes(id)) {
        problem(`${index}`, `${position} is not one of this role's columns`);
      } else if (ids.has(id)) {
        problem(`${index}`, `${position} appears twice`);
      }
      ids.add(id as string);
    }

    const trimmedName = typeof name === 'string' ? name.trim() : '';
    if (!trimmedName || trimmedName.length > ROLE_COLUMN_NAME_MAX_LENGTH) {
      problem(`${index}.name`, `${position} needs a name of 1 to ${ROLE_COLUMN_NAME_MAX_LENGTH} characters`);
    } else if (names.has(trimmedName.toLowerCase())) {
      problem(`${index}.name`, `Two columns are named "${trimmedName}"`);
    }
    names.add(trimmedName.toLowerCase());

    const label = trimmedName ? `Column "${trimmedName}"` : position;
    const columnFormat = format as RoleColumnFormat;
    const validFormat = ROLE_COLUMN_FORMATS.includes(columnFormat);
    if (!validFormat) problem(`${index}.format`, `${label}: format must be one of ${ROLE_COLUMN_FORMATS.join(', ')}`);

    let parsedValues: string[] = [];
    if (!Array.isArray(values) || values.length !== maxLevel) {
      problem(`${index}.values`, `${label} needs one value per level (${maxLevel})`);
    } else {
      parsedValues = values.map((value: unknown, valueIndex: number) => {
        const at = `${index}.values.${valueIndex}`;
        if (typeof value !== 'string') {
          problem(at, `${label}, level ${valueIndex + 1}: values must be text`);
          return '';
        }
        const trimmed = value.trim();
        if (!trimmed || !validFormat) return trimmed;
        const parsed = VALUE_PARSERS[columnFormat](trimmed, distanceUnit);
        if (parsed === null) {
          problem(at, `${label}, level ${valueIndex + 1}: "${trimmed}" is not ${formatHint(columnFormat, distanceUnit)}`);
          return '';
        }
        return parsed;
      });
    }

    const newId = typeof key === 'string' ? newIds.get(key) : undefined;
    return {
      ...(typeof id === 'string' && isHexId(id) ? { _id: new Types.ObjectId(id) } : newId ? { _id: newId } : {}),
      name: trimmedName,
      format: columnFormat,
      values: parsedValues
    };
  });

  if (problems.length === 1) throw new AppError(problems[0].message, 400, problems[0].field);
  if (problems.length) throw AppError.fromFieldErrors(problems);
  return columns;
};
