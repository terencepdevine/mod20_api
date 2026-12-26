const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Gives roles without createdAt or updatedAt the current time, so lists
 * sorted by date place them. Reads the collection directly. Roles that have
 * both are left alone, so it can run again.
 *
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/addTimestamps.js           # report only, changes nothing
 *   node scripts/addTimestamps.js --apply   # set them
 */
const apply = process.argv.includes('--apply');

async function addTimestamps() {
  try {
    const db = await connectDB();
    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');

    const roles = db.collection('roles');
    const missing = { $or: [{ createdAt: { $exists: false } }, { updatedAt: { $exists: false } }] };
    const found = await roles.find(missing, { projection: { name: 1 } }).toArray();
    for (const role of found) console.log(`Role ${role.name}: no timestamps`);

    if (apply && found.length) {
      const now = new Date();
      await roles.updateMany({ createdAt: { $exists: false } }, { $set: { createdAt: now } });
      await roles.updateMany({ updatedAt: { $exists: false } }, { $set: { updatedAt: now } });
    }
    console.log(`\n${found.length} role(s) ${apply ? 'given' : 'to give'} timestamps.`);
  } catch (error) {
    console.error('Adding timestamps failed:', error.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

addTimestamps();
