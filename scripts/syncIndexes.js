const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Brings every collection's indexes in line with its model: creates the
 * indexes a model declares and drops the ones it no longer does (such as
 * { name, system } indexes replaced by { system, name }). Lists both first.
 * Unique indexes are created after the drops, so it stops with an error if
 * existing records break one (the scripts that fix those come first).
 *
 * Uses the compiled models, so run `npm run build` first.
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/syncIndexes.js           # report only, changes nothing
 *   node scripts/syncIndexes.js --apply   # create and drop indexes
 */
const apply = process.argv.includes('--apply');

const MODELS_DIR = path.join(__dirname, '../dist/mod20_api/models');

async function syncIndexes() {
  try {
    // Loading a model would otherwise build its missing indexes, even on a dry run
    mongoose.set('autoIndex', false);
    await connectDB();
    if (!fs.existsSync(MODELS_DIR)) throw new Error('No compiled models: run npm run build first');
    // Registers every model with mongoose
    for (const file of fs.readdirSync(MODELS_DIR).filter((name) => name.endsWith('.js'))) {
      require(path.join(MODELS_DIR, file));
    }

    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');

    let changes = 0;
    for (const name of mongoose.modelNames().sort()) {
      const model = mongoose.model(name);
      const { toDrop, toCreate } = await model.diffIndexes();
      if (!toDrop.length && !toCreate.length) continue;
      changes += toDrop.length + toCreate.length;
      console.log(`${model.collection.collectionName}:`);
      toDrop.forEach((index) => console.log(`  - drop ${index}`));
      toCreate.forEach((index) => console.log(`  + create ${JSON.stringify(index)}`));
      if (apply) await model.syncIndexes();
    }

    console.log(changes ? `\n${changes} index change(s) ${apply ? 'made' : 'to make'}.` : 'Every index matches its model.');
  } catch (error) {
    console.error('Syncing indexes failed:', error.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

syncIndexes();
