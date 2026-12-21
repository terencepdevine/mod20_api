const connectDB = require('./connectDB');

/**
 * Converts Fighting Style from a feature choice (Phase 2: a "Fighting Style"
 * role feature whose choice options are the styles) to feats (2024):
 * - each option becomes a Fighting Style feat (name, description as its
 *   text, minimum level and prerequisite as prerequisites), or reuses the
 *   system's feat of that name
 * - each choice becomes a feat grant: a choice of the same count from the
 *   Fighting Style category
 * - the feature's choices are removed
 * Systems without a Fighting Style feat category are skipped (seed it with
 * scripts/seedSystemLists.js first). Safe to run twice: converted features
 * have no choices left.
 *
 * Uses the compiled models, so run `npm run build` first.
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/convertFightingStyles.js           # report only, changes nothing
 *   node scripts/convertFightingStyles.js --apply   # write the changes
 */
const apply = process.argv.includes('--apply');

async function convertFightingStyles() {
  try {
    await connectDB();
    const Feature = require('../dist/mod20_api/models/featureModel');
    const Feat = require('../dist/mod20_api/models/featModel');
    const Role = require('../dist/mod20_api/models/roleModel');
    const SystemListItem = require('../dist/mod20_api/models/systemListItemModel');
    const { toSlug } = require('../dist/mod20_api/utils/slug');

    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');

    const features = await Feature.find(
      { entityType: 'Role', name: /^fighting style$/i, 'choices.0': { $exists: true } },
      null,
      { skipPopulation: true }
    );
    let converted = 0;

    for (const feature of features) {
      const role = await Role.findById(feature.entity, 'name', { skipPopulation: true });
      const label = `${role?.name ?? 'Unknown role'}: "${feature.name}" (level ${feature.level})`;
      const category = await SystemListItem.findOne(
        { system: feature.system, kind: 'feat-categories', slug: 'fighting-style' },
        '_id'
      );
      if (!category) {
        console.log(`${label}: skipped, the system has no Fighting Style feat category`);
        continue;
      }

      console.log(label);
      for (const choice of feature.choices) {
        for (const option of choice.options) {
          const existing = await Feat.findOne({ system: feature.system, slug: toSlug(option.name) }, '_id', {
            skipPopulation: true
          });
          console.log(`  - option "${option.name}" -> ${existing ? 'existing feat' : 'new Fighting Style feat'}`);
          if (apply && !existing) {
            await Feat.create({
              name: option.name,
              category: category._id,
              ...(option.description && { introduction: option.description }),
              prerequisites: {
                ...(option.minLevel && { minLevel: option.minLevel }),
                ...(option.prerequisite && { text: option.prerequisite })
              },
              system: feature.system
            });
          }
        }
        console.log(`  - choice "${choice.name}" -> feat grant: choose from Fighting Style`);
      }

      if (apply) {
        const featGrants = feature.choices.map((choice) => ({
          type: 'choice',
          count: choice.count,
          categories: [category._id]
        }));
        await Feature.updateOne(
          { _id: feature._id },
          { $set: { choices: [], featGrants: [...(feature.featGrants ?? []), ...featGrants] } }
        );
      }
      converted++;
    }

    console.log(`\n${converted} feature(s) ${apply ? 'converted' : 'to convert'}.`);
    process.exit(0);
  } catch (error) {
    console.error('Conversion failed:', error);
    process.exit(1);
  }
}

convertFightingStyles();
