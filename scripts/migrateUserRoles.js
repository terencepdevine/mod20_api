const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Moves users with roles left over from the course project ("guide",
 * "lead-guide", or anything else that isn't "user" or "admin") to "user".
 * Lists each one (id, name and old role). Reads the collection directly, so
 * it works whatever the model's role list says. Inactive users count too.
 *
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/migrateUserRoles.js           # report only, changes nothing
 *   node scripts/migrateUserRoles.js --apply   # move them to "user"
 */
const apply = process.argv.includes('--apply');
const ROLES = ['user', 'admin'];

async function migrateUserRoles() {
  try {
    await connectDB();
    const users = mongoose.connection.db.collection('users');

    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');

    // Only set roles outside the list; a missing role reads as the default
    const filter = { role: { $exists: true, $nin: ROLES } };
    const found = await users.find(filter, { projection: { name: 1, role: 1 } }).toArray();
    for (const user of found) console.log(`${user._id} ${user.name ?? '(no name)'}: "${user.role}" -> "user"`);

    if (apply && found.length) await users.updateMany(filter, { $set: { role: 'user' } });

    console.log(`\n${found.length} user(s) ${apply ? 'moved' : 'to move'} to "user".`);
  } catch (error) {
    console.error('Migrating user roles failed:', error.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

migrateUserRoles();
