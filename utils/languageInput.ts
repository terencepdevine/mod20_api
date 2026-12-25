import { Types } from 'mongoose';
import { createNamedItemParser, ParsedNamedItem } from './namedListInput';
import { isHexId } from './objectId';
import { TempKeys } from './tempKeys';

const SystemListItem = require('../models/systemListItemModel');
const AppError = require('./appError');

export interface ParsedLanguage extends ParsedNamedItem {
  category?: string; // A language-categories item id; none when left out
}

/**
 * Validates a language's category: empty (null, undefined or "") for none,
 * or one of the system's language-categories items
 */
export const parseLanguageCategory = async (
  value: unknown,
  systemId: Types.ObjectId,
  label: string
): Promise<string | undefined> => {
  if (value === undefined || value === null || value === '') return undefined;
  const isCategory =
    typeof value === 'string' &&
    isHexId(value) &&
    (await SystemListItem.exists({ _id: value, system: systemId, kind: 'language-categories' }));
  if (!isCategory) throw new AppError(`${label}: the category must be one of this system's language categories`, 400);
  return value as string;
};

/**
 * Validates a system's whole language list (gameplay.languages in a system
 * update): names unique in the list, optional rich text descriptions and
 * optional categories. Order is each language's position.
 */
export const parseSystemLanguages = async (
  raw: unknown,
  systemId: Types.ObjectId,
  // New languages' keys, with the ids they get (assignTempKeys)
  keys: TempKeys = new Map()
): Promise<ParsedLanguage[]> => {
  if (!Array.isArray(raw)) throw new AppError('gameplay.languages must be a list', 400);
  const parseNamed = createNamedItemParser(keys);
  const languages: ParsedLanguage[] = [];
  for (const [order, entry] of raw.entries()) {
    const language = parseNamed(entry, order);
    const category = await parseLanguageCategory(
      (entry as { category?: unknown } | null)?.category,
      systemId,
      `"${language.name}"`
    );
    languages.push({ ...language, ...(category && { category }) });
  }
  return languages;
};
