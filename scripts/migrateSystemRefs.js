const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * One-off migration for the System reference cleanup.
 *
 * 1. Race.system and Pdf.system used to be plain Strings. They are now ObjectId
 *    refs to System, like Role, Trait and Ability. Documents that still hold the
 *    id as a string don't match ObjectId queries, so they disappear from lists
 *    and lookups.
 * 2. Skill.system is now required. Skills without a system get it filled in when
 *    exactly one system lists them in gameplay.skills.
 *
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/migrateSystemRefs.js           # report only, changes nothing
 *   node scripts/migrateSystemRefs.js --apply   # write the changes
 */
const apply = process.argv.includes('--apply');

const STRING_SYSTEM_COLLECTIONS = ['races', 'pdfs'];

async function migrateSystemRefs() {
  try {
    const db = await connectDB();
    console.log(apply ? 'Mode: APPLY (writing changes)\n' : 'Mode: DRY RUN (pass --apply to write changes)\n');

    // 1. Races and PDFs: convert string system ids to ObjectIds
    for (const collectionName of STRING_SYSTEM_COLLECTIONS) {
      const collection = db.collection(collectionName);
      const stringDocs = await collection.find({ system: { $type: 'string' } }).toArray();
      console.log(`${collectionName} with a string system: ${stringDocs.length}`);

      let converted = 0;
      for (const doc of stringDocs) {
        const label = doc.name || doc.filename;
        if (!/^[0-9a-f]{24}$/i.test(doc.system)) {
          console.log(`⚠️  "${label}" (${doc._id}) has a non-ObjectId system "${doc.system}" - fix manually`);
          continue;
        }
        if (apply) {
          await collection.updateOne(
            { _id: doc._id },
            { $set: { system: new mongoose.Types.ObjectId(doc.system) } }
          );
        }
        converted += 1;
      }
      console.log(`✅ ${apply ? 'Converted' : 'Would convert'} ${converted} ${collectionName}\n`);
    }

    // 2. Skills: fill in a missing system from the system that lists the skill
    const skills = db.collection('skills');
    const systems = db.collection('systems');
    const orphanSkills = await skills
      .find({ $or: [{ system: { $exists: false } }, { system: null }] })
      .toArray();
    console.log(`Skills without a system: ${orphanSkills.length}`);

    for (const skill of orphanSkills) {
      const owners = await systems
        .find({ 'gameplay.skills': skill._id }, { projection: { _id: 1, name: 1 } })
        .toArray();

      if (owners.length === 1) {
        if (apply) {
          await skills.updateOne({ _id: skill._id }, { $set: { system: owners[0]._id } });
        }
        console.log(`✅ ${apply ? 'Set' : 'Would set'} skill "${skill.name}" -> system "${owners[0].name}"`);
      } else {
        console.log(`⚠️  Skill "${skill.name}" (${skill._id}) is listed in ${owners.length} systems - fix manually`);
      }
    }

    // Verify: after an apply, nothing should be left to convert
    if (apply) {
      for (const collectionName of STRING_SYSTEM_COLLECTIONS) {
        const remaining = await db.collection(collectionName).countDocuments({ system: { $type: 'string' } });
        console.log(`\n${collectionName} still holding a string system: ${remaining}`);
      }
    }

    console.log(`\n✅ Migration ${apply ? 'complete' : 'dry run complete'}`);
  } catch (error) {
    console.error('Error migrating system references:', error);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
    console.log('Disconnected from MongoDB');
  }
}

migrateSystemRefs();
