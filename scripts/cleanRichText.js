const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Cleans stored rich text with the same cleaner every save uses
 * (utils/richText.ts cleanRichText): removes scripts, event handlers,
 * javascript: and data: URLs, and anything else the editor can't produce.
 * Lists each record and field that would change.
 *
 * Uses the compiled code, so run `npm run build` first.
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/cleanRichText.js           # report only, changes nothing
 *   node scripts/cleanRichText.js --apply   # write the cleaned text
 */
const apply = process.argv.includes('--apply');
const dist = (file) => require(`../dist/mod20_api/${file}`);

// Every rich text field, by model: dotted paths go through arrays
const RICH_TEXT_FIELDS = {
  Race: ['introduction', 'features_description', 'lore.body', 'lineages.description'],
  Role: ['introduction', 'casting.description'],
  Subrole: ['introduction', 'casting.description'],
  Background: ['introduction'],
  Feat: ['introduction'],
  Equipment: ['description'],
  Feature: ['description', 'choices.options.description'],
  Power: ['description', 'higherTiers', 'tierZeroUpgrade'],
  PowerSystem: ['description', 'categories.description'],
  SystemListItem: ['description'],
  Ability: ['description'],
  Skill: ['description'],
  Language: ['description'],
  Trait: ['description'],
  Track: ['description', 'thresholds.description'],
  System: ['introduction.introduction']
};

const MODEL_FILES = {
  Race: 'raceModel',
  Role: 'roleModel',
  Subrole: 'subroleModel',
  Background: 'backgroundModel',
  Feat: 'featModel',
  Equipment: 'equipmentModel',
  Feature: 'featureModel',
  Power: 'powerModel',
  PowerSystem: 'powerSystemModel',
  SystemListItem: 'systemListItemModel',
  Ability: 'abilityModel',
  Skill: 'skillModel',
  Language: 'languageModel',
  Trait: 'traitModel',
  Track: 'trackModel',
  System: 'systemModel'
};

/**
 * Cleans the strings at a dotted path in place, through arrays at any step.
 * Calls onChange(where, before, after) for each that changes.
 */
const cleanPath = (value, keys, clean, onChange, where = '') => {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => cleanPath(entry, keys, clean, onChange, `${where}[${index}]`));
    return;
  }
  if (!value || typeof value !== 'object') return;
  const [key, ...rest] = keys;
  if (rest.length) {
    cleanPath(value[key], rest, clean, onChange, `${where}.${key}`);
    return;
  }
  if (typeof value[key] !== 'string') return;
  const cleaned = clean(value[key]);
  if (cleaned !== value[key]) {
    onChange(`${where}.${key}`.replace(/^\./, ''), value[key], cleaned);
    value[key] = cleaned;
  }
};

const preview = (text) => (text.length > 120 ? `${text.slice(0, 117)}...` : text);

async function cleanRichText() {
  try {
    await connectDB();
    const { cleanRichText: clean } = dist('utils/richText');
    Object.values(MODEL_FILES).forEach((file) => dist(`models/${file}`));

    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');
    let changedFields = 0;
    let changedRecords = 0;

    for (const [modelName, paths] of Object.entries(RICH_TEXT_FIELDS)) {
      const Model = mongoose.model(modelName);
      const topLevel = [...new Set(paths.map((path) => path.split('.')[0]))];
      const docs = await Model.find({}, ['name', ...topLevel].join(' ')).setOptions({ skipPopulation: true }).lean();

      for (const doc of docs) {
        const changedTop = new Set();
        for (const path of paths) {
          cleanPath(doc, path.split('.'), clean, (where, before, after) => {
            changedFields++;
            changedTop.add(path.split('.')[0]);
            console.log(`${modelName} "${doc.name ?? doc._id}" ${where}:\n  - ${preview(before)}\n  + ${preview(after)}`);
          });
        }
        if (!changedTop.size) continue;
        changedRecords++;
        if (apply) {
          const set = Object.fromEntries([...changedTop].map((key) => [key, doc[key]]));
          await Model.updateOne({ _id: doc._id }, { $set: set });
        }
      }
    }

    console.log(`\n${changedFields} field(s) in ${changedRecords} record(s) ${apply ? 'cleaned' : 'to clean'}.`);
  } catch (error) {
    console.error('Cleaning rich text failed:', error);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

cleanRichText();
