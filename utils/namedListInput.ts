import { Types } from 'mongoose';
import { toSlug } from './slug';
import { hasRichText } from './richText';

const AppError = require('./appError');

export const NAME_MAX_LENGTH = 40;

export interface ParsedNamedItem {
  id?: string;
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
export const createNamedItemParser = () => {
  const namesBySlug = new Map<string, string>();
  const ids = new Set<string>();

  return (raw: unknown, order: number): ParsedNamedItem => {
    const { id, name, description } = (raw ?? {}) as {
      id?: unknown;
      name?: unknown;
      description?: unknown;
    };
    const position = `Item ${order + 1}`;

    if (typeof name !== 'string' || !name.trim()) {
      throw new AppError(`${position} needs a name`, 400);
    }
    const trimmedName = name.trim();
    if (trimmedName.length > NAME_MAX_LENGTH) {
      throw new AppError(`"${trimmedName}" is longer than ${NAME_MAX_LENGTH} characters`, 400);
    }

    const slug = toSlug(trimmedName);
    if (!slug) {
      throw new AppError(`"${trimmedName}" needs at least one letter or number`, 400);
    }
    const clash = namesBySlug.get(slug);
    if (clash) {
      throw new AppError(`"${trimmedName}" and "${clash}" are the same name`, 400);
    }
    namesBySlug.set(slug, trimmedName);

    if (id !== undefined) {
      if (typeof id !== 'string' || !Types.ObjectId.isValid(id)) {
        throw new AppError(`${position} has an invalid id`, 400);
      }
      if (ids.has(id)) throw new AppError(`${position} appears twice`, 400);
      ids.add(id);
    }

    if (description !== undefined && typeof description !== 'string') {
      throw new AppError(`${position} has an invalid description`, 400);
    }

    return {
      id: id as string | undefined,
      name: trimmedName,
      // Descriptions are rich text; an empty editor ("<p></p>") means none
      description: hasRichText(description as string | undefined)
        ? (description as string).trim()
        : undefined,
      order
    };
  };
};
