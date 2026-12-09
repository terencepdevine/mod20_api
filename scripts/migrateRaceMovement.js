const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Replaces each race's five fixed speed fields (speedWalking, speedFlying,
 * speedSwimming, speedClimbing, speedBurrowing) with movement entries using
 * the system's movement types, then removes the old fields.
 *
 * Per system:
 * - creates any of Walk, Fly, Swim, Climb, Burrow missing from its
 *   movement-types list (found by slug), at the end of the list
 * - marks Walk as the list's default ("Speed") when the list has no default
 * Per race:
 * - converts each speed that is set into an entry, in the order Walk, Fly,
 *   Swim, Climb, Burrow
 * - a race that already has movement keeps it (its old fields are removed)
 * Safe to run twice: a second run finds no old fields and no missing types.
 *
 * Reads and writes the collections directly, so it works before or after the
 * API restarts with the new schema.
 *
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/migrateRaceMovement.js           # report only, changes nothing
 *   node scripts/migrateRaceMovement.js --apply   # write the changes
 */
const apply = process.argv.includes('--apply');

const SPEEDS = [
  ['speedWalking', 'walk', 'Walk'],
  ['speedFlying', 'fly', 'Fly'],
  ['speedSwimming', 'swim', 'Swim'],
  ['speedClimbing', 'climb', 'Climb'],
  ['speedBurrowing', 'burrow', 'Burrow']
];
const OLD_FIELDS = SPEEDS.map(([field]) => field);

async function migrateRaceMovement() {
  try {
    await connectDB();
    const db = mongoose.connection.db;
    const races = db.collection('races');
    const listItems = db.collection('systemlistitems');
    console.log(apply ? 'Mode: APPLY (writing changes)\n' : 'Mode: DRY RUN (pass --apply to write changes)\n');

    const systems = await db.collection('systems').find({}, { projection: { name: 1 } }).toArray();
    for (const system of systems) {
      console.log(`System "${system.name}":`);
      const types = await listItems.find({ system: system._id, kind: 'movement-types' }).toArray();
      const typeIds = new Map(types.map((type) => [type.slug, type._id]));
      let nextOrder = types.reduce((max, type) => Math.max(max, type.order + 1), 0);

      // Movement types the speeds need
      for (const [, slug, name] of SPEEDS) {
        if (typeIds.has(slug)) continue;
        const now = new Date();
        const doc = {
          _id: new mongoose.Types.ObjectId(),
          name, slug, order: nextOrder++, kind: 'movement-types', system: system._id,
          createdAt: now, updatedAt: now
        };
        typeIds.set(slug, doc._id);
        console.log(`  + movement type ${name}`);
        if (apply) await listItems.insertOne(doc);
      }

      // The default type, shown as "Speed"
      const hasDefault = types.some((type) => type.isDefault);
      if (!hasDefault) {
        console.log('  * Walk marked as the default movement type ("Speed")');
        if (apply) await listItems.updateOne({ _id: typeIds.get('walk') }, { $set: { isDefault: true } });
      }

      // Races
      const systemRaces = await races
        .find({ system: system._id, $or: OLD_FIELDS.map((field) => ({ [field]: { $exists: true } })) })
        .toArray();
      for (const race of systemRaces) {
        const update = { $unset: Object.fromEntries(OLD_FIELDS.map((field) => [field, ''])) };
        if (race.movement?.length) {
          console.log(`  Race "${race.name}": already has movement; old speed fields removed`);
        } else {
          const movement = SPEEDS.filter(([field]) => race[field] != null).map(([field, slug, name], order) => ({
            _id: new mongoose.Types.ObjectId(),
            movementType: typeIds.get(slug),
            speed: race[field],
            order,
            label: `${name} ${race[field]} ft`
          }));
          console.log(
            `  Race "${race.name}": ${movement.length ? movement.map((entry) => entry.label).join(', ') : 'no speeds'}`
          );
          update.$set = { movement: movement.map(({ label, ...entry }) => entry) };
        }
        if (apply) await races.updateOne({ _id: race._id }, update);
      }
    }

    console.log(apply ? '\nDone.' : '\nDry run complete. Run with --apply to write these changes.');
    process.exit(0);
  } catch (err) {
    console.error('Movement migration failed:', err);
    process.exit(1);
  }
}

migrateRaceMovement();
