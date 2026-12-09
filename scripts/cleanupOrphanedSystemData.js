const connectDB = require('./connectDB');

/**
 * One-off cleanup of data left behind by systems deleted before the system
 * delete cascaded to everything a system owns.
 *
 * Deletes records whose `system` no longer exists (races, roles, traits,
 * abilities, skills, languages, features, list items, images, PDFs), the files
 * of those images and PDFs, and system-characters no system points to.
 * Data of existing systems is never touched.
 *
 * Uses the compiled media helpers, so run `npm run build` first.
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/cleanupOrphanedSystemData.js           # report only, changes nothing
 *   node scripts/cleanupOrphanedSystemData.js --apply   # delete the orphans
 */
const apply = process.argv.includes('--apply');

const SYSTEM_SCOPED_COLLECTIONS = [
  'races',
  'roles',
  'traits',
  'abilities',
  'skills',
  'languages',
  'features',
  'systemlistitems'
];

async function cleanupOrphanedSystemData() {
  try {
    const db = await connectDB();
    const { removeImageFiles, removePdfFile } = require('../dist/mod20_api/utils/mediaFiles');

    console.log(apply ? 'Mode: APPLY (deleting orphans)\n' : 'Mode: DRY RUN (pass --apply to delete)\n');

    // Orphans are found by ObjectId, so a system id still stored as a string
    // would make a live record look orphaned. Refuse to run until converted.
    for (const name of [...SYSTEM_SCOPED_COLLECTIONS, 'images', 'pdfs']) {
      const stringIds = await db.collection(name).countDocuments({ system: { $type: 'string' } });
      if (stringIds) {
        throw new Error(
          `${stringIds} ${name} still store system as a string. Run "node scripts/migrateSystemRefs.js --apply" first.`
        );
      }
    }

    const systems = await db.collection('systems').find({}, { projection: { name: 1, character: 1 } }).toArray();
    const systemIds = systems.map((system) => system._id);
    console.log(`Existing systems: ${systems.map((system) => system.name).join(', ')}\n`);

    const orphanFilter = { system: { $nin: systemIds } };

    for (const name of SYSTEM_SCOPED_COLLECTIONS) {
      const orphans = await db.collection(name).find(orphanFilter, { projection: { name: 1 } }).toArray();
      console.log(`${name}: ${orphans.length} orphaned${orphans.length ? ` (${orphans.map((doc) => doc.name).join(', ')})` : ''}`);
      if (apply && orphans.length) await db.collection(name).deleteMany(orphanFilter);
    }

    const images = await db.collection('images').find(orphanFilter, { projection: { filename: 1 } }).toArray();
    console.log(`images: ${images.length} orphaned (records and files)`);
    const pdfs = await db.collection('pdfs').find(orphanFilter, { projection: { filename: 1 } }).toArray();
    console.log(`pdfs: ${pdfs.length} orphaned (records and files)${pdfs.length ? ` (${pdfs.map((pdf) => pdf.filename).join(', ')})` : ''}`);
    if (apply) {
      await Promise.all([
        ...images.map((image) => removeImageFiles(image.filename)),
        ...pdfs.map((pdf) => removePdfFile(pdf.filename))
      ]);
      await db.collection('images').deleteMany(orphanFilter);
      await db.collection('pdfs').deleteMany(orphanFilter);
    }

    const usedCharacterIds = systems.map((system) => system.character).filter(Boolean);
    const characterFilter = { _id: { $nin: usedCharacterIds } };
    const characters = await db.collection('systemcharacters').countDocuments(characterFilter);
    console.log(`systemcharacters: ${characters} not used by any system`);
    if (apply && characters) await db.collection('systemcharacters').deleteMany(characterFilter);

    console.log(apply ? '\nOrphans deleted.' : '\nNothing changed (dry run).');
    process.exit(0);
  } catch (err) {
    console.error('Cleanup failed:', err);
    process.exit(1);
  }
}

cleanupOrphanedSystemData();
