const connectDB = require('./connectDB');

/**
 * One-off migration: races now require a creatureType from their system's
 * creature-types list. Races without one get their system's Humanoid item
 * (the default for new races). Races that already have one are left alone,
 * so the script is safe to re-run.
 *
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/migrateRaceCreatureType.js           # report only, changes nothing
 *   node scripts/migrateRaceCreatureType.js --apply   # write the changes
 */
const apply = process.argv.includes('--apply');

async function migrateRaceCreatureType() {
  try {
    const db = await connectDB();
    console.log(apply ? 'Mode: APPLY (writing changes)\n' : 'Mode: DRY RUN (pass --apply to write changes)\n');

    const races = db.collection('races');
    const listItems = db.collection('systemlistitems');
    const missing = await races
      .find({ $or: [{ creatureType: { $exists: false } }, { creatureType: null }] }, { projection: { name: 1, system: 1 } })
      .toArray();
    console.log(`Races without a creature type: ${missing.length}`);

    let updated = 0;
    for (const race of missing) {
      const humanoid = await listItems.findOne({ system: race.system, kind: 'creature-types', slug: 'humanoid' });
      if (!humanoid) {
        console.log(`⚠️  Race "${race.name}" (${race._id}): its system has no Humanoid creature type - set one in the admin`);
        continue;
      }
      if (apply) {
        await races.updateOne({ _id: race._id }, { $set: { creatureType: humanoid._id } });
      }
      console.log(`✅ ${apply ? 'Set' : 'Would set'} "${race.name}" -> Humanoid`);
      updated += 1;
    }

    console.log(`\n${updated} race(s) ${apply ? 'updated' : 'would be updated'}`);
    process.exit(0);
  } catch (err) {
    console.error('Migration failed:', err);
    process.exit(1);
  }
}

migrateRaceCreatureType();
