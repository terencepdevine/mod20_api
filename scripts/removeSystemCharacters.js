const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Removes system characters: each system used to point (`character`) at a
 * SystemCharacter record holding copies of its role and race ids. Roles and
 * races are now read from their own collections, so the copies go: every
 * system's `character` field is unset and the systemcharacters collection is
 * dropped. Roles and races themselves are never touched.
 *
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/removeSystemCharacters.js           # report only, changes nothing
 *   node scripts/removeSystemCharacters.js --apply   # remove them
 */
const apply = process.argv.includes('--apply');

async function removeSystemCharacters() {
  try {
    const db = await connectDB();

    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');

    const withCharacter = { character: { $exists: true } };
    const systems = await db.collection('systems').countDocuments(withCharacter);
    console.log(`systems with a character field: ${systems}`);

    const exists = (await db.listCollections({ name: 'systemcharacters' }).toArray()).length > 0;
    const characters = exists ? await db.collection('systemcharacters').countDocuments() : 0;
    console.log(`systemcharacters: ${exists ? `${characters} record(s)` : 'no collection'}`);

    if (apply) {
      if (systems) await db.collection('systems').updateMany(withCharacter, { $unset: { character: '' } });
      if (exists) await db.collection('systemcharacters').drop();
    }

    console.log(apply ? '\nSystem characters removed.' : '\nNothing changed (dry run).');
  } catch (error) {
    console.error('Removing system characters failed:', error.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

removeSystemCharacters();
