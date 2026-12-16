const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Removes the stored `isNew` field from every system. Nothing read it, and as
 * a schema path it shadowed Mongoose's own isNew flag (the "reserved schema
 * pathname" warning). Safe to run twice: a second run finds nothing.
 *
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/removeSystemIsNew.js           # report only, changes nothing
 *   node scripts/removeSystemIsNew.js --apply   # remove the field
 */
const apply = process.argv.includes('--apply');

async function removeSystemIsNew() {
  try {
    await connectDB();
    const systemsCol = mongoose.connection.db.collection('systems');

    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');

    const filter = { isNew: { $exists: true } };
    const systems = await systemsCol.find(filter, { projection: { name: 1, isNew: 1 } }).toArray();
    systems.forEach((system) => console.log(`${system.name}: isNew ${system.isNew}`));

    if (apply && systems.length) {
      await systemsCol.updateMany(filter, { $unset: { isNew: '' } });
    }

    console.log(`\n${systems.length} system(s) ${apply ? 'updated' : 'to update'}.`);
  } catch (error) {
    console.error('Migration failed:', error);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

removeSystemIsNew();
