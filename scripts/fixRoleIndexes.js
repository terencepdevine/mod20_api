const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Moves the roles collection to the indexes in models/roleModel.ts: a unique
 * { slug, system } index (every lookup is by slug within a system) and a plain
 * { name, system } index.
 *
 * - Checks first that no two roles in one system share a slug, and that every
 *   role has a slug. If any do, it reports them and changes nothing.
 * - Drops the old unique name_1_system_1 index (the plain index of the same
 *   key replaces it) and the older unique name_1 index, if present.
 * - Syncs the model's indexes, which creates slug_1_system_1 and the plain
 *   name_1_system_1.
 *
 * Uses the compiled model, so run `npm run build` first.
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/fixRoleIndexes.js           # report only, changes nothing
 *   node scripts/fixRoleIndexes.js --apply   # change the indexes
 */
const apply = process.argv.includes('--apply');

const OLD_INDEXES = ['name_1_system_1', 'name_1'];

const printIndexes = (indexes) =>
  indexes.forEach((index) =>
    console.log(`  - ${index.name}: ${JSON.stringify(index.key)}${index.unique ? ' (unique)' : ''}`)
  );

async function fixRoleIndexes() {
  try {
    await connectDB();
    const Role = require('../dist/mod20_api/models/roleModel');
    const roles = mongoose.connection.db.collection('roles');

    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');

    console.log('Current indexes:');
    const indexes = await roles.listIndexes().toArray();
    printIndexes(indexes);

    // The unique { slug, system } index can't be built over these
    const duplicates = await roles
      .aggregate([
        { $match: { slug: { $type: 'string', $ne: '' } } },
        { $group: { _id: { system: '$system', slug: '$slug' }, names: { $push: '$name' }, count: { $sum: 1 } } },
        { $match: { count: { $gt: 1 } } }
      ])
      .toArray();
    const missingSlugs = await roles
      .find({ $or: [{ slug: { $exists: false } }, { slug: null }, { slug: '' }] }, { projection: { name: 1, system: 1 } })
      .toArray();

    if (duplicates.length || missingSlugs.length) {
      console.log('\nFix these roles before the unique { slug, system } index can be created:');
      duplicates.forEach(({ _id, names }) =>
        console.log(`  - system ${_id.system}: slug "${_id.slug}" is shared by ${names.join(', ')}`)
      );
      missingSlugs.forEach((role) => console.log(`  - system ${role.system}: "${role.name}" has no slug`));
      console.log('\nNo indexes were changed.');
      process.exitCode = 1;
      return;
    }
    console.log('\nNo duplicate or missing slugs.');

    const toDrop = OLD_INDEXES.filter((name) => indexes.some((index) => index.name === name && index.unique));
    if (!apply) {
      console.log(`\nWould drop: ${toDrop.length ? toDrop.join(', ') : 'nothing'}`);
      console.log('Would then sync the model indexes: slug_1_system_1 (unique), name_1_system_1');
      return;
    }

    for (const name of toDrop) {
      await roles.dropIndex(name);
      console.log(`Dropped ${name}`);
    }
    const dropped = await Role.syncIndexes();
    if (dropped.length) console.log(`Sync also dropped: ${dropped.join(', ')}`);

    console.log('\nFinal indexes:');
    printIndexes(await roles.listIndexes().toArray());
  } catch (error) {
    console.error('Fixing role indexes failed:', error);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

fixRoleIndexes();
