import { Types } from 'mongoose';
import { toSlug } from './slug';
import { parseRichText } from './richText';
import { TempKeys } from './tempKeys';
import { isHexId } from './objectId';

const AppError = require('./appError');

export const NAME_MAX_LENGTH = 40;

export interface ParsedNamedItem {
  id?: string;
  newId?: string; // A new item's id, from its key (TempKeys)
  name: string;
  description?: string;
  order: number;
}

/**
 * Reads the `items` array of a whole-list save request ({ items: [...] }).
 */
export const readListItems = (body: unknown): unknown[] => {
  const items = (body as { items?: unknown })?.items;
  if (!Array.isArray(items)) {
    throw new AppError('Expected a body of { items: [...] }', 400);
  }
  return items;
};

/**
 * Validates the fields every saved list shares: a unique name (compared as a
 * slug, so "Sleight of Hand" and "sleight-of-hand" clash), an optional id seen
 * once, and an optional rich text description. Order is the item's position.
 */
export const createNamedItemParser = (keys: TempKeys = new Map()) => {
  const namesBySlug = new Map<string, string>();
  const ids = new Set<string>();

  return (raw: unknown, order: number): ParsedNamedItem => {
    const { id, key, name, description } = (raw ?? {}) as {
      id?: unknown;
      key?: unknown;
      name?: unknown;
      description?: unknown;
    };
    const position = `Item ${order + 1}`;

    if (typeof name !== 'string' || !name.trim()) {
      throw new AppError(`${position} needs a name`, 400, `${order}.name`);
    }
    const trimmedName = name.trim();
    if (trimmedName.length > NAME_MAX_LENGTH) {
      throw new AppError(`"${trimmedName}" is longer than ${NAME_MAX_LENGTH} characters`, 400, `${order}.name`);
    }

    const slug = toSlug(trimmedName);
    if (!slug) {
      throw new AppError(`"${trimmedName}" needs at least one letter or number`, 400, `${order}.name`);
    }
    const clash = namesBySlug.get(slug);
    if (clash) {
      throw new AppError(`"${trimmedName}" and "${clash}" are the same name`, 400, `${order}.name`);
    }
    namesBySlug.set(slug, trimmedName);

    if (id !== undefined) {
      if (typeof id !== 'string' || !isHexId(id)) {
        throw new AppError(`${position} has an invalid id`, 400, `${order}.id`);
      }
      if (ids.has(id)) throw new AppError(`${position} appears twice`, 400, `${order}.id`);
      ids.add(id);
    }


    const newId = typeof key === 'string' ? keys.get(key)?.toString() : undefined;
    return {
      id: id as string | undefined,
      ...(newId && { newId }),
      name: trimmedName,
      // Rich text; an empty editor ("<p></p>") means none
      description: parseRichText(description, `${position} description`),
      order
    };
  };
};
