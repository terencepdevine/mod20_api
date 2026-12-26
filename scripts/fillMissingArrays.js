const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Gives stored documents the list fields their model has gained since they
 * were saved, as empty lists. Mongoose fills a missing list with [] when it
 * loads a document, but not on lean reads (lists, summaries), which then
 * fail on records saved before the field existed (roles without casting:
 * GET /roles answered 500). Only lists the document doesn't have at all are
 * set; nothing else changes, so it can run again.
 *
 * Uses the compiled models, so run `npm run build` first.
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/fillMissingArrays.js           # report only, changes nothing
 *   node scripts/fillMissingArrays.js --apply   # set them
 */
const apply = process.argv.includes('--apply');

const MODELS_DIR = path.join(__dirname, '../dist/mod20_api/models');

// The list fields a schema declares outside other lists: "casting", "gameplay.abilities"
const arrayPaths = (schema) =>
  Object.entries(schema.paths)
    .filter(([, type]) => type.$isMongooseArray || type.$isMongooseDocumentArray)
    .map(([name]) => name);

async function fillMissingArrays() {
  try {
    // Loading a model would otherwise build its missing indexes
    mongoose.set('autoIndex', false);
    await connectDB();
    if (!fs.existsSync(MODELS_DIR)) throw new Error('No compiled models: run npm run build first');
    for (const file of fs.readdirSync(MODELS_DIR).filter((name) => name.endsWith('.js'))) {
      require(path.join(MODELS_DIR, file));
    }
    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');

    let total = 0;
    for (const name of mongoose.modelNames().sort()) {
      const model = mongoose.model(name);
      for (const field of arrayPaths(model.schema)) {
        // A nested list ("size.options") only where each parent is missing
        // or an object: one stored in an older form (size: "Medium") is its
        // own migration's to convert
        const parents = field.split('.').slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join('.'));
        const missing = {
          [field]: { $exists: false },
          $and: parents.map((parent) => ({ $or: [{ [parent]: { $exists: false } }, { [parent]: { $type: 'object' } }] }))
        };
        if (!parents.length) delete missing.$and;
        const count = await model.collection.countDocuments(missing);
        if (!count) continue;
        total += count;
        console.log(`${model.collection.collectionName}: ${count} without ${field}`);
        if (apply) await model.collection.updateMany(missing, { $set: { [field]: [] } });
      }
    }

    console.log(`\n${total} missing list field(s) ${apply ? 'set' : 'to set'} to [].`);
  } catch (error) {
    console.error('Filling missing lists failed:', error.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

fillMissingArrays();
