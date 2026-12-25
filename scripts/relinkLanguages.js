const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Adds languages missing from their system's gameplay.languages. Languages
 * created through the language endpoint used to be left out of that list,
 * and the next save of the system form deleted them. Missing languages are
 * added at the end of the list, in name order. Safe to run twice.
 *
 * Uses the compiled models, so run `npm run build` first.
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/relinkLanguages.js           # report only, changes nothing
 *   node scripts/relinkLanguages.js --apply   # add them
 */
const apply = process.argv.includes('--apply');
const dist = (file) => require(`../dist/mod20_api/${file}`);

async function relinkLanguages() {
  try {
    await connectDB();
    const System = dist('models/systemModel');
    const Language = dist('models/languageModel');

    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');

    let relinked = 0;
    const systems = await System.find({}, 'name gameplay.languages', { skipPopulation: true }).lean();
    for (const system of systems) {
      const listed = new Set((system.gameplay?.languages ?? []).map(String));
      const missing = (await Language.find({ system: system._id }, 'name').sort({ name: 1 }).lean()).filter(
        (language) => !listed.has(String(language._id))
      );
      if (!missing.length) continue;
      console.log(`${system.name}: ${missing.map((language) => language.name).join(', ')}`);
      relinked += missing.length;
      if (apply) {
        await System.updateOne(
          { _id: system._id },
          { $addToSet: { 'gameplay.languages': { $each: missing.map((language) => language._id) } } }
        );
      }
    }

    console.log(`\n${relinked} language(s) ${apply ? 'added to their system' : 'to add'}.`);
  } catch (error) {
    console.error('Relinking languages failed:', error);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

relinkLanguages();
