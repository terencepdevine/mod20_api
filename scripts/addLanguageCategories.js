const connectDB = require('./connectDB');

/**
 * Gives existing systems' languages their 2024 category (Standard or Rare),
 * matching them by name to the 2024 languages (seedLanguages.ts:
 * DEFAULT_LANGUAGES). It only adds categories: languages that already have
 * one, or whose name isn't a 2024 language, are left as they are, and no
 * language is created. A system with no language categories yet gets the
 * defaults (Standard, Rare) first. Safe to run twice.
 *
 * Uses the compiled models, so run `npm run build` first.
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/addLanguageCategories.js           # report only, changes nothing
 *   node scripts/addLanguageCategories.js --apply   # write the changes
 */
const apply = process.argv.includes('--apply');

async function addLanguageCategories() {
  try {
    await connectDB();
    const System = require('../dist/mod20_api/models/systemModel');
    const Language = require('../dist/mod20_api/models/languageModel');
    const SystemListItem = require('../dist/mod20_api/models/systemListItemModel');
    const { SYSTEM_LIST_DEFAULTS } = require('../dist/mod20_api/utils/systemListKinds');
    const { DEFAULT_LANGUAGES } = require('../dist/mod20_api/utils/seedLanguages');
    const { toSlug } = require('../dist/mod20_api/utils/slug');

    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');

    // 2024 language slug -> category name
    const categoryOf = new Map(DEFAULT_LANGUAGES.map(({ name, category }) => [toSlug(name), category]));
    let updated = 0;

    for (const system of await System.find({}, 'name', { skipPopulation: true })) {
      let categories = await SystemListItem.find({ system: system._id, kind: 'language-categories' }, '_id slug');
      if (!categories.length) {
        console.log(`${system.name}: adds the language categories ${SYSTEM_LIST_DEFAULTS['language-categories'].map((c) => c.name).join(', ')}`);
        if (apply) {
          categories = await SystemListItem.insertMany(
            SYSTEM_LIST_DEFAULTS['language-categories'].map((category, order) => ({
              ...category,
              order,
              kind: 'language-categories',
              system: system._id
            }))
          );
        } else {
          // What the dry run would match against
          categories = SYSTEM_LIST_DEFAULTS['language-categories'].map((category) => ({ slug: toSlug(category.name) }));
        }
      }
      const categoryBySlug = new Map(categories.map((category) => [category.slug, category]));

      const languages = await Language.find({ system: system._id, category: { $exists: false } }, 'name');
      for (const language of languages) {
        const categoryName = categoryOf.get(toSlug(language.name));
        const category = categoryName && categoryBySlug.get(toSlug(categoryName));
        if (!category) continue;
        console.log(`${system.name}: "${language.name}" -> ${categoryName}`);
        if (apply) await Language.updateOne({ _id: language._id }, { $set: { category: category._id } });
        updated++;
      }
    }

    console.log(`\n${updated} language(s) ${apply ? 'given' : 'to give'} a category.`);
    process.exit(0);
  } catch (error) {
    console.error('Adding language categories failed:', error);
    process.exit(1);
  }
}

addLanguageCategories();
