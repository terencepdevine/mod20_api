const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Moves each race's age, alignment and languages text (rich text HTML since
 * migrateRaceLoreFields.js) into titled lore sections, then removes the old
 * fields, which are no longer in the schema.
 *
 * - Sections are appended after any existing lore, in the order Age,
 *   Alignment, Languages, keeping the HTML as the section body.
 * - Empty text (such as "<p></p>") is dropped rather than moved.
 * - A title the race already has is skipped (its text is still removed from
 *   the old field, and reported).
 * Safe to run twice: a second run finds no old fields.
 *
 * Reads the races collection directly, so it works before or after the API
 * restarts with the new schema.
 *
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/migrateRaceLore.js           # report only, changes nothing
 *   node scripts/migrateRaceLore.js --apply   # write the changes
 */
const apply = process.argv.includes('--apply');

const OLD_FIELDS = [
  ['age', 'Age'],
  ['alignment', 'Alignment'],
  ['languages', 'Languages']
];

// True when HTML has visible text
const hasText = (html) =>
  typeof html === 'string' &&
  html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim().length > 0;

async function migrateRaceLore() {
  try {
    await connectDB();
    const races = mongoose.connection.db.collection('races');
    console.log(apply ? 'Mode: APPLY (writing changes)\n' : 'Mode: DRY RUN (pass --apply to write changes)\n');

    const toMigrate = await races
      .find({ $or: OLD_FIELDS.map(([field]) => ({ [field]: { $exists: true } })) })
      .toArray();

    if (!toMigrate.length) console.log('No races have age, alignment or languages fields. Nothing to do.');

    for (const race of toMigrate) {
      const lore = race.lore ?? [];
      const titles = new Set(lore.map((section) => section.title.trim().toLowerCase()));
      let order = lore.reduce((max, section) => Math.max(max, section.order + 1), 0);
      const added = [];
      const notes = [];

      for (const [field, title] of OLD_FIELDS) {
        if (!(field in race)) continue;
        const value = race[field];
        if (!hasText(value)) {
          notes.push(`${field} is empty, removed`);
        } else if (titles.has(title.toLowerCase())) {
          notes.push(`already has a "${title}" section, so ${field} (${JSON.stringify(value)}) is removed without moving`);
        } else {
          added.push({ _id: new mongoose.Types.ObjectId(), title, body: value.trim(), order: order++ });
        }
      }

      console.log(`Race "${race.name}":`);
      added.forEach((section) => console.log(`  + ${section.title} (order ${section.order}): ${section.body.slice(0, 80)}${section.body.length > 80 ? '...' : ''}`));
      notes.forEach((note) => console.log(`  - ${note}`));

      if (apply) {
        await races.updateOne(
          { _id: race._id },
          {
            ...(added.length && { $push: { lore: { $each: added } } }),
            $unset: Object.fromEntries(OLD_FIELDS.map(([field]) => [field, '']))
          }
        );
      }
    }

    console.log(apply ? '\nDone.' : '\nDry run complete. Run with --apply to write these changes.');
    process.exit(0);
  } catch (err) {
    console.error('Lore migration failed:', err);
    process.exit(1);
  }
}

migrateRaceLore();
