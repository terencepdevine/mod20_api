const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Gives existing game systems the 5e Spellcasting power system (2024 rules,
 * SRD 5.2): the schools, V/S/M, rituals, concentration, spellbook and focus,
 * save DC and attack formulas, and the Full Caster, Half Caster, Third Caster
 * and Pact Magic tables fitted to the system's max level. New systems get it
 * when they are created. Systems that already have a power system are left
 * alone, so it is safe to run twice.
 *
 * Uses the compiled seeding code, so run `npm run build` first.
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/migratePowerSystems.js           # report only, changes nothing
 *   node scripts/migratePowerSystems.js --apply   # write the changes
 */
const apply = process.argv.includes('--apply');

async function migratePowerSystems() {
  try {
    await connectDB();
    const System = require('../dist/mod20_api/models/systemModel');
    const PowerSystem = require('../dist/mod20_api/models/powerSystemModel');
    const { seedPowerSystems } = require('../dist/mod20_api/utils/seedPowerSystems');

    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');

    let count = 0;
    for (const system of await System.find({}, 'name gameplay.maxLevel', { skipPopulation: true }).lean()) {
      if (await PowerSystem.exists({ system: system._id })) {
        console.log(`${system.name}: already has a power system, skipped`);
        continue;
      }
      const maxLevel = system.gameplay?.maxLevel ?? 20;
      console.log(`${system.name}: adds "Spellcasting" (tables fitted to max level ${maxLevel})`);
      if (apply) await seedPowerSystems(system._id, maxLevel);
      count++;
    }

    console.log(`\n${count} system(s) ${apply ? 'given' : 'to give'} the Spellcasting power system.`);
  } catch (error) {
    console.error('Migration failed:', error);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

migratePowerSystems();
