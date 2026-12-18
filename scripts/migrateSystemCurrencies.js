const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Gives existing systems the currency and unit settings equipment needs:
 * - gameplay.currencies and gameplay.displayCurrency: the 5e coins in copper
 *   (CP 1, SP 10, EP 50, GP 100, PP 1000), displaying GP, when a system has no
 *   currencies or its display currency isn't one of them
 * - gameplay.units: feet and pounds, for each unit missing
 * Safe to run twice: a second run finds nothing to change.
 *
 * Uses the compiled utils/currencyUnits.ts, the same defaults as the API, so
 * run `npm run build` first. Reads and writes the collection directly.
 *
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/migrateSystemCurrencies.js           # report only, changes nothing
 *   node scripts/migrateSystemCurrencies.js --apply   # write the changes
 */
const apply = process.argv.includes('--apply');

const { defaultCurrencies, DEFAULT_UNITS } = require('../dist/mod20_api/utils/currencyUnits');

async function migrateSystemCurrencies() {
  try {
    await connectDB();
    const systemsCol = mongoose.connection.db.collection('systems');

    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');

    let changedSystems = 0;
    for (const system of await systemsCol.find({}, { projection: { name: 1, gameplay: 1 } }).toArray()) {
      const gameplay = system.gameplay ?? {};
      const changes = [];
      const set = {};

      const currencies = Array.isArray(gameplay.currencies) ? gameplay.currencies : [];
      const displayIsOwn = currencies.some((currency) => gameplay.displayCurrency && currency._id.equals(gameplay.displayCurrency));
      if (!currencies.length || !displayIsOwn) {
        const defaults = defaultCurrencies();
        set['gameplay.currencies'] = defaults.currencies;
        set['gameplay.displayCurrency'] = defaults.displayCurrency;
        changes.push(
          currencies.length
            ? 'display currency missing: currencies reset to the 5e coins (displaying GP)'
            : 'currencies -> 5e coins (displaying GP)'
        );
      }

      for (const kind of ['distance', 'weight']) {
        if (!gameplay.units?.[kind]?.name || !gameplay.units?.[kind]?.abbreviation) {
          set[`gameplay.units.${kind}`] = DEFAULT_UNITS[kind];
          changes.push(`units.${kind} -> ${DEFAULT_UNITS[kind].name} (${DEFAULT_UNITS[kind].abbreviation})`);
        }
      }

      if (changes.length) {
        changedSystems++;
        console.log(`${system.name}:\n  - ${changes.join('\n  - ')}`);
      }
      if (apply && Object.keys(set).length) {
        // Fields can't be set inside a null units (a missing one is created)
        if (gameplay.units === null) await systemsCol.updateOne({ _id: system._id }, { $set: { 'gameplay.units': {} } });
        await systemsCol.updateOne({ _id: system._id }, { $set: set });
      }
    }

    console.log(`\n${changedSystems} system(s) ${apply ? 'updated' : 'to update'}.`);
  } catch (error) {
    console.error('Migration failed:', error);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

migrateSystemCurrencies();
