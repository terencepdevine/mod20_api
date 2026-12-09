const connectDB = require('./connectDB');

/**
 * One-off migration: race.traits was an ordered list of Trait ids. It is now an
 * ordered list of links, { trait, level?, uses? }, so each race can say when a
 * trait is gained and how often it can be used.
 *
 * - Each id becomes { trait: id } (no level, no use limit), order kept.
 * - Ids of traits that no longer exist, or that belong to another system, are
 *   dropped and reported (the API now only accepts the race's own system's traits).
 *
 * Races already holding links are skipped, so the script is safe to re-run.
 *
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/migrateRaceTraitLinks.js           # report only, changes nothing
 *   node scripts/migrateRaceTraitLinks.js --apply   # write the changes
 */
const apply = process.argv.includes('--apply');

async function migrateRaceTraitLinks() {
  try {
    const db = await connectDB();
    console.log(apply ? 'Mode: APPLY (writing changes)\n' : 'Mode: DRY RUN (pass --apply to write changes)\n');

    const races = db.collection('races');
    const traits = db.collection('traits');
    const toMigrate = await races
      .find({ 'traits.0': { $type: 'objectId' } }, { projection: { name: 1, traits: 1, system: 1 } })
      .toArray();
    console.log(`Races with old-style trait lists: ${toMigrate.length}`);

    for (const race of toMigrate) {
      const ownTraits = await traits
        .find({ _id: { $in: race.traits }, system: race.system }, { projection: { name: 1 } })
        .toArray();
      const names = new Map(ownTraits.map((trait) => [trait._id.toString(), trait.name]));

      const links = race.traits
        .filter((id) => names.has(id.toString()))
        .map((id) => ({ trait: id }));
      const dropped = race.traits.filter((id) => !names.has(id.toString()));

      if (apply) {
        await races.updateOne({ _id: race._id }, { $set: { traits: links } });
      }
      console.log(
        `${apply ? 'Set' : 'Would set'} "${race.name}" -> ${links.map((link) => names.get(link.trait.toString())).join(', ') || '(no traits)'}` +
          (dropped.length ? `\n   ⚠️  dropped ${dropped.length} id(s) not in this system: ${dropped.join(', ')}` : '')
      );
    }

    process.exit(0);
  } catch (err) {
    console.error('Migration failed:', err);
    process.exit(1);
  }
}

migrateRaceTraitLinks();
