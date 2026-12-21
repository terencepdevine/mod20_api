import { ClientSession, Types } from 'mongoose';
import { ProficiencyGrantInput } from '@mod20/types';
import { toSlug } from './slug';

const Language = require('../models/languageModel');
const SystemListItem = require('../models/systemListItemModel');
const System = require('../models/systemModel');

const STANDARD = 'Standard';
const RARE = 'Rare';
const COMMON = 'Common';

/**
 * The 2024 languages, in order, with the name of their language category
 * (a language-categories default). scripts/addLanguageCategories.js matches
 * existing systems' languages against these names.
 */
export const DEFAULT_LANGUAGES: ReadonlyArray<{ name: string; category: string }> = [
  ...[
    COMMON,
    'Common Sign Language',
    'Draconic',
    'Dwarvish',
    'Elvish',
    'Giant',
    'Gnomish',
    'Goblin',
    'Halfling',
    'Orc'
  ].map((name) => ({ name, category: STANDARD })),
  ...[
    'Abyssal',
    'Celestial',
    'Deep Speech',
    'Druidic',
    'Infernal',
    'Primordial',
    'Sylvan',
    "Thieves' Cant",
    'Undercommon'
  ].map((name) => ({ name, category: RARE }))
];

/**
 * Gives a new system the 2024 languages in their categories, and the 2024
 * starting languages: Common, plus 2 Standard languages of the player's
 * choice. Run after seedSystemLists (the categories come from the system's
 * language-categories list; a language whose category the system doesn't
 * have gets none). Systems that already have languages are left alone.
 */
export const seedLanguages = async (systemId: Types.ObjectId, session?: ClientSession): Promise<void> => {
  if (await Language.exists({ system: systemId }).session(session ?? null)) return;

  const categories: Array<{ _id: Types.ObjectId; slug: string }> = await SystemListItem.find(
    { system: systemId, kind: 'language-categories' },
    '_id slug'
  ).session(session ?? null);
  const categoryId = (name: string) => categories.find((category) => category.slug === toSlug(name))?._id;

  const languages: Array<{ _id: Types.ObjectId; name: string }> = await Language.insertMany(
    DEFAULT_LANGUAGES.map(({ name, category }, order) => ({
      name,
      slug: toSlug(name),
      order,
      ...(categoryId(category) && { category: categoryId(category) }),
      system: systemId
    })),
    { session }
  );

  const common = languages.find((language) => language.name === COMMON);
  const standard = categoryId(STANDARD);
  const startingLanguages: ProficiencyGrantInput[] = [
    ...(common ? [{ category: 'language' as const, type: 'fixed' as const, options: [common._id.toString()] }] : []),
    ...(standard
      ? [{ category: 'language' as const, type: 'choice' as const, count: 2, options: [], group: standard.toString() }]
      : [])
  ];

  await System.updateOne(
    { _id: systemId },
    {
      $set: {
        'gameplay.languages': languages.map((language) => language._id),
        'gameplay.startingLanguages': startingLanguages
      }
    },
    { session }
  );
};
