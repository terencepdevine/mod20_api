const connectDB = require('./connectDB');

/**
 * One-off migration: a race's size was a plain string ("Medium"). It is now
 * { options: [size item ids], description } with the ids taken from the race's
 * system's sizes list.
 *
 * - A string matching one of the system's sizes (by name, ignoring case)
 *   becomes that single option.
 * - An empty or missing size becomes { options: [] }.
 * - A string that matches no size is kept as the description, with no options,
 *   and reported so it can be fixed in the admin.
 *
 * Races already in the new shape are skipped, so the script is safe to re-run.
 *
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/migrateRaceSize.js           # report only, changes nothing
 *   node scripts/migrateRaceSize.js --apply   # write the changes
 */
const apply = process.argv.includes('--apply');

async function migrateRaceSize() {
  try {
    const db = await connectDB();
    console.log(apply ? 'Mode: APPLY (writing changes)\n' : 'Mode: DRY RUN (pass --apply to write changes)\n');

    const races = db.collection('races');
    const listItems = db.collection('systemlistitems');
    const toMigrate = await races
      .find({ $or: [{ size: { $type: 'string' } }, { size: null }, { size: { $exists: false } }] }, { projection: { name: 1, size: 1, system: 1 } })
      .toArray();
    console.log(`Races with an old-style size: ${toMigrate.length}`);

    for (const race of toMigrate) {
      const text = typeof race.size === 'string' ? race.size.trim() : '';
      let size = { options: [] };
      let note = 'no size';

      if (text) {
        const sizes = await listItems.find({ system: race.system, kind: 'sizes' }).toArray();
        const match = sizes.find((item) => item.name.toLowerCase() === text.toLowerCase());
        if (match) {
          size = { options: [match._id] };
          note = match.name;
        } else {
          size = { options: [], description: text };
          note = `⚠️  "${text}" matches none of the system's sizes - kept as the description; pick sizes in the admin`;
        }
      }

      if (apply) {
        await races.updateOne({ _id: race._id }, { $set: { size } });
      }
      console.log(`${apply ? 'Set' : 'Would set'} "${race.name}" -> ${note}`);
    }

    process.exit(0);
  } catch (err) {
    console.error('Migration failed:', err);
    process.exit(1);
  }
}

migrateRaceSize();
