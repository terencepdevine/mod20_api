const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Stores subroleLevel on roles that don't have one: 3 (the 5e default), or
 * the system's max level when that is lower. Lowering a max level checks the
 * stored value, so every role needs one. Safe to run twice: a second run
 * finds nothing.
 *
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/migrateRoleSubroleLevel.js           # report only, changes nothing
 *   node scripts/migrateRoleSubroleLevel.js --apply   # write the changes
 */
const apply = process.argv.includes('--apply');
const DEFAULT_SUBROLE_LEVEL = 3;
const DEFAULT_MAX_LEVEL = 20;

async function migrateRoleSubroleLevel() {
  try {
    await connectDB();
    const db = mongoose.connection.db;
    const rolesCol = db.collection('roles');
    const systemsCol = db.collection('systems');

    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');

    const roles = await rolesCol
      .find({ subroleLevel: { $exists: false } }, { projection: { name: 1, system: 1 } })
      .toArray();
    for (const role of roles) {
      const system = await systemsCol.findOne({ _id: role.system }, { projection: { 'gameplay.maxLevel': 1 } });
      const maxLevel = system?.gameplay?.maxLevel ?? DEFAULT_MAX_LEVEL;
      const subroleLevel = Math.min(DEFAULT_SUBROLE_LEVEL, maxLevel);
      console.log(`${role.name}: subroleLevel -> ${subroleLevel}`);
      if (apply) await rolesCol.updateOne({ _id: role._id }, { $set: { subroleLevel } });
    }

    console.log(`\n${roles.length} role(s) ${apply ? 'updated' : 'to update'}.`);
  } catch (error) {
    console.error('Migration failed:', error);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

migrateRoleSubroleLevel();
