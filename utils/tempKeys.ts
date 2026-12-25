import { Types } from 'mongoose';
import AppError = require('./appError');
import { isHexId } from './objectId';

/**
 * Temporary keys: a new nested item has no id until it is saved, so another
 * part of the same request can't point at it. It carries a key instead
 * ({ key: "new-1", name: ... }), and the request points at the key. The API
 * gives each keyed item its id up front and puts the id wherever the key is
 * used, before validating. Keys are never stored.
 */

export const TEMP_KEY_MAX_LENGTH = 40;

/** Each key of a list's new items, with the id its item gets */
export type TempKeys = Map<string, Types.ObjectId>;

/**
 * Reads the keys of a list's new items and gives each a new id. A key is
 * text of 1 to 40 characters, not an id, used once, on an item without an
 * id. Items without a key are left alone. what names the items in messages
 * ("column").
 */
export const assignTempKeys = (raw: unknown, what: string): TempKeys => {
  const keys: TempKeys = new Map();
  if (!Array.isArray(raw)) return keys;
  raw.forEach((entry, index) => {
    const { key, id } = (entry ?? {}) as { key?: unknown; id?: unknown };
    if (key === undefined || key === null) return;
    if (typeof key !== 'string' || !key || key.length > TEMP_KEY_MAX_LENGTH || isHexId(key)) {
      throw new AppError(`A new ${what}'s key must be text of 1 to ${TEMP_KEY_MAX_LENGTH} characters, not an id`, 400, `${index}.key`);
    }
    if (id !== undefined && id !== null && id !== '') {
      throw new AppError(`A ${what} has either an id (saved) or a key (new), not both`, 400, `${index}.key`);
    }
    if (keys.has(key)) throw new AppError(`Two new ${what}s have the key "${key}"`, 400, `${index}.key`);
    keys.set(key, new Types.ObjectId());
  });
  return keys;
};

/**
 * A reference as the request sent it, with a key replaced by its item's new
 * id. Ids (and anything not text) are returned as they are; text that is
 * neither an id nor a key of this request is a 400.
 */
export const resolveTempKey = (value: unknown, keys: TempKeys, what: string): unknown => {
  if (typeof value !== 'string' || isHexId(value)) return value;
  const id = keys.get(value);
  if (!id) throw new AppError(`"${value}" is not an id or the key of a new ${what} in this request`, 400);
  return id.toString();
};
