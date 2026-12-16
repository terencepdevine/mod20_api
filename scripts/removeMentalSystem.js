const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Removes the retired mental/panic data from every system: the subsystem at
 * gameplay.mentalSystem and the older top-level mental, mentalName and
 * mentalTiers fields. Tracks (/systems/:slug/tracks) replace them; nothing is
 * converted, so the dry run lists what each system holds before it goes.
 * Safe to run twice: a second run finds nothing to remove.
 *
 * Reads and writes the collection directly: the System schema no longer has
 * these fields.
 *
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/removeMentalSystem.js           # report only, changes nothing
 *   node scripts/removeMentalSystem.js --apply   # remove the fields
 */
const apply = process.argv.includes('--apply');

const FIELDS = ['gameplay.mentalSystem', 'mental', 'mentalName', 'mentalTiers'];

// The value at a dotted path, e.g. 'gameplay.mentalSystem'
const valueAt = (doc, path) => path.split('.').reduce((value, key) => value?.[key], doc);

async function removeMentalSystem() {
  try {
    await connectDB();
    const systemsCol = mongoose.connection.db.collection('systems');

    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');

    const filter = { $or: FIELDS.map((field) => ({ [field]: { $exists: true } })) };
    const projection = Object.fromEntries([['name', 1], ...FIELDS.map((field) => [field, 1])]);
    const systems = await systemsCol.find(filter, { projection }).toArray();

    for (const system of systems) {
      console.log(`${system.name}:`);
      for (const field of FIELDS) {
        const value = valueAt(system, field);
        if (value !== undefined) console.log(`  - ${field}: ${JSON.stringify(value)}`);
      }
    }

    if (apply && systems.length) {
      await systemsCol.updateMany(filter, { $unset: Object.fromEntries(FIELDS.map((field) => [field, ''])) });
    }

    console.log(`\n${systems.length} system(s) ${apply ? 'updated' : 'to update'}.`);
  } catch (error) {
    console.error('Migration failed:', error);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

removeMentalSystem();
