const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Links race lineage levels to the powers their text names. A level whose
 * text mentions powers of its game system by name ("You can cast Faerie
 * Fire.") gets a fixed power grant of them, always prepared, one grant per
 * power system. The text stays as it is. Levels that already grant powers
 * are left alone, so it is safe to run twice. Names match whole words,
 * ignoring case, longest first (so "Faerie Fire" doesn't also match "Fire").
 * How the powers are cast (once per Long Rest without a slot, say) isn't in
 * the text the same way everywhere: set it in the lineage editor.
 *
 * Uses the compiled models, so run `npm run build` first.
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/linkLineagePowers.js           # report only, changes nothing
 *   node scripts/linkLineagePowers.js --apply   # write the changes
 */
const apply = process.argv.includes('--apply');

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The system's powers named in text, longest names first, each once */
const powersIn = (text, powers) => {
  let rest = text;
  const found = [];
  for (const power of powers) {
    const pattern = new RegExp(`\\b${escape(power.name)}\\b`, 'i');
    if (pattern.test(rest)) {
      found.push(power);
      rest = rest.replace(pattern, ' ');
    }
  }
  return found;
};

async function linkLineagePowers() {
  try {
    await connectDB();
    const Race = require('../dist/mod20_api/models/raceModel');
    const Power = require('../dist/mod20_api/models/powerModel');

    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');

    let linked = 0;
    const races = await Race.find({ 'lineages.0': { $exists: true } }, 'name system lineages', { skipPopulation: true });
    for (const race of races) {
      const powers = (await Power.find({ system: race.system }, 'name powerSystem', { skipPopulation: true }).lean()).sort(
        (a, b) => b.name.length - a.name.length
      );
      if (!powers.length) continue;
      let changed = false;

      for (const lineage of race.lineages) {
        for (const option of lineage.options) {
          for (const level of option.levels) {
            if (level.powerGrants?.length) continue;
            const found = powersIn(level.text, powers);
            if (!found.length) continue;
            console.log(`${race.name}: ${option.name}, level ${level.level}: "${level.text}" -> ${found.map((power) => power.name).join(', ')}`);
            // One fixed grant per power system
            const bySystem = new Map();
            for (const power of found) {
              const key = power.powerSystem.toString();
              bySystem.set(key, [...(bySystem.get(key) ?? []), power]);
            }
            level.powerGrants = [...bySystem.entries()].map(([powerSystem, grantPowers]) => ({
              type: 'fixed',
              powerSystem,
              powers: grantPowers.map((power) => ({ power: power._id })),
              alwaysPrepared: true
            }));
            changed = true;
            linked++;
          }
        }
      }
      if (apply && changed) await Race.updateOne({ _id: race._id }, { $set: { lineages: race.lineages } });
    }

    console.log(`\n${linked} lineage level(s) ${apply ? 'linked' : 'to link'}.`);
  } catch (error) {
    console.error('Linking lineage powers failed:', error);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

linkLineagePowers();
