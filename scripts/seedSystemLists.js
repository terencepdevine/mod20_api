const connectDB = require('./connectDB');

/**
 * Seeds every existing system's empty lists with the 5e defaults. New systems
 * are seeded when they are created; this covers systems created before a list
 * kind existed (e.g. tool groups: Artisan's Tools, Gaming Sets, Musical
 * Instruments).
 *
 * Only kinds with no items are seeded, so a system's own lists are never
 * touched and the script is safe to re-run. Existing tools keep no group;
 * set them in the Tool Proficiencies admin.
 *
 * Uses the compiled seeding code, so run `npm run build` first.
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/seedSystemLists.js           # report only, changes nothing
 *   node scripts/seedSystemLists.js --apply   # write the changes
 */
const apply = process.argv.includes('--apply');

async function seedAllSystemLists() {
  try {
    await connectDB();
    const System = require('../dist/mod20_api/models/systemModel');
    const SystemListItem = require('../dist/mod20_api/models/systemListItemModel');
    const { SYSTEM_LIST_KINDS } = require('../dist/mod20_api/utils/systemListKinds');
    const { seedSystemLists } = require('../dist/mod20_api/utils/seedSystemLists');

    console.log(apply ? 'Mode: APPLY (writing changes)\n' : 'Mode: DRY RUN (pass --apply to write changes)\n');

    const systems = await System.find({}, 'name', { skipPopulation: true });
    for (const system of systems) {
      if (apply) {
        const seeded = await seedSystemLists(system._id);
        console.log(`System "${system.name}": seeded ${seeded.kinds.length ? seeded.kinds.join(', ') : 'nothing (all lists already have items)'}`);
      } else {
        const missing = [];
        for (const kind of SYSTEM_LIST_KINDS) {
          if (!(await SystemListItem.exists({ system: system._id, kind }))) missing.push(kind);
        }
        console.log(`System "${system.name}": would seed ${missing.length ? missing.join(', ') : 'nothing (all lists already have items)'}`);
      }
    }

    process.exit(0);
  } catch (err) {
    console.error('Seeding failed:', err);
    process.exit(1);
  }
}

seedAllSystemLists();
