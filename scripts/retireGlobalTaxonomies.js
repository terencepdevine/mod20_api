const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Retires the global weapon, armor and tool taxonomies. Proficiencies now come
 * from each system's own lists (weapon-proficiencies, armor-proficiencies,
 * tool-proficiencies; seed existing systems with seedSystemLists.js), so:
 * - drops the weapontaxonomies, armortaxonomies and tooltaxonomies collections
 * - removes armorTaxonomies, weaponTaxonomies and tools from roles
 *
 * Refuses to run while any role still references a taxonomy, since those
 * references would be lost; they are reported instead.
 *
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/retireGlobalTaxonomies.js           # report only, changes nothing
 *   node scripts/retireGlobalTaxonomies.js --apply   # write the changes
 */
const apply = process.argv.includes('--apply');

const COLLECTIONS = ['weapontaxonomies', 'armortaxonomies', 'tooltaxonomies'];
const ROLE_FIELDS = ['armorTaxonomies', 'weaponTaxonomies', 'tools'];

async function retireGlobalTaxonomies() {
  try {
    await connectDB();
    const db = mongoose.connection.db;
    console.log(apply ? 'Mode: APPLY (writing changes)\n' : 'Mode: DRY RUN (pass --apply to write changes)\n');

    const roles = db.collection('roles');
    const referencing = await roles
      .find({ $or: ROLE_FIELDS.map((field) => ({ [`${field}.0`]: { $exists: true } })) }, { projection: { name: 1 } })
      .toArray();
    if (referencing.length) {
      console.log(`Roles still referencing taxonomies: ${referencing.map((role) => role.name).join(', ')}`);
      console.log('Nothing changed. Clear those references first.');
      process.exit(1);
    }

    const existing = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name);
    for (const name of COLLECTIONS) {
      if (!existing.includes(name)) {
        console.log(`Collection ${name}: not present`);
        continue;
      }
      const docs = await db.collection(name).find({}, { projection: { name: 1 } }).toArray();
      console.log(`Collection ${name}: ${apply ? 'dropped' : 'would drop'} (${docs.length} documents: ${docs.map((d) => d.name).join(', ') || 'none'})`);
      if (apply) await db.collection(name).drop();
    }

    const withFields = await roles.countDocuments({ $or: ROLE_FIELDS.map((field) => ({ [field]: { $exists: true } })) });
    console.log(`Roles with empty taxonomy fields: ${withFields} ${apply ? 'cleaned' : 'would be cleaned'}`);
    if (apply && withFields) {
      await roles.updateMany({}, { $unset: Object.fromEntries(ROLE_FIELDS.map((field) => [field, ''])) });
    }

    process.exit(0);
  } catch (err) {
    console.error('Retiring taxonomies failed:', err);
    process.exit(1);
  }
}

retireGlobalTaxonomies();
