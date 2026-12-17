const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Sets the gameplay settings roles need on existing systems:
 * - gameplay.proficiencyBonus: one whole number from 0 to 20 per level, one
 *   per level up to the system's maxLevel. A missing or invalid progression
 *   becomes the 5e default (defaultProficiencyBonus); a valid one of the wrong
 *   length is padded with its last value or trimmed.
 * - gameplay.hitPointAbility: the system's ability named Constitution, when it
 *   has none (or one that isn't its own ability).
 * - gameplay.multiclassing: on, with a minimum score of 13
 *   (DEFAULT_MULTICLASSING), for each setting missing or invalid.
 * Safe to run twice: a second run finds nothing to change.
 *
 * Uses the compiled utils/systemGameplay.ts, the same default and fitting as
 * the API, so run `npm run build` first. Reads and writes the collections
 * directly.
 *
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/migrateSystemClassSettings.js           # report only, changes nothing
 *   node scripts/migrateSystemClassSettings.js --apply   # write the changes
 */
const apply = process.argv.includes('--apply');

const {
  DEFAULT_MAX_LEVEL,
  DEFAULT_MULTICLASSING,
  defaultProficiencyBonus,
  fitProficiencyBonus,
  isMulticlassScore,
  isProficiencyBonusValue
} = require('../dist/mod20_api/utils/systemGameplay');
const same = (a = [], b = []) => a.length === b.length && a.every((value, index) => value === b[index]);

async function migrateSystemClassSettings() {
  try {
    await connectDB();
    const db = mongoose.connection.db;
    const systemsCol = db.collection('systems');
    const abilitiesCol = db.collection('abilities');

    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');

    let changedSystems = 0;
    for (const system of await systemsCol.find({}, { projection: { name: 1, gameplay: 1 } }).toArray()) {
      const gameplay = system.gameplay ?? {};
      const maxLevel = Number.isInteger(gameplay.maxLevel) ? gameplay.maxLevel : DEFAULT_MAX_LEVEL;
      const changes = [];
      const set = {};

      const stored = gameplay.proficiencyBonus;
      const proficiencyBonus = Array.isArray(stored) && stored.length && stored.every(isProficiencyBonusValue)
        ? fitProficiencyBonus(stored, maxLevel)
        : defaultProficiencyBonus(maxLevel);
      if (!same(stored, proficiencyBonus)) {
        set['gameplay.proficiencyBonus'] = proficiencyBonus;
        changes.push(`proficiencyBonus ${JSON.stringify(stored ?? null)} -> ${JSON.stringify(proficiencyBonus)}`);
      }

      const current = gameplay.hitPointAbility
        ? await abilitiesCol.findOne({ _id: gameplay.hitPointAbility, system: system._id }, { projection: { _id: 1 } })
        : null;
      if (!current) {
        const constitution = await abilitiesCol.findOne(
          { system: system._id, name: { $regex: '^\\s*constitution\\s*$', $options: 'i' } },
          { projection: { name: 1 } }
        );
        if (constitution) {
          set['gameplay.hitPointAbility'] = constitution._id;
          changes.push(`hitPointAbility -> ${constitution.name}`);
        } else {
          if (gameplay.hitPointAbility !== null) set['gameplay.hitPointAbility'] = null;
          changes.push('no Constitution ability: hitPointAbility left empty (set it in the admin)');
        }
      }

      // Kept settings that are valid; the defaults for the rest
      const multiclassing = gameplay.multiclassing;
      const fittedMulticlassing = {
        enabled: typeof multiclassing?.enabled === 'boolean' ? multiclassing.enabled : DEFAULT_MULTICLASSING.enabled,
        minimumScore: isMulticlassScore(multiclassing?.minimumScore)
          ? multiclassing.minimumScore
          : DEFAULT_MULTICLASSING.minimumScore
      };
      if (
        fittedMulticlassing.enabled !== multiclassing?.enabled ||
        fittedMulticlassing.minimumScore !== multiclassing?.minimumScore
      ) {
        set['gameplay.multiclassing'] = fittedMulticlassing;
        changes.push(`multiclassing ${JSON.stringify(multiclassing ?? null)} -> ${JSON.stringify(fittedMulticlassing)}`);
      }

      if (changes.length) {
        changedSystems++;
        console.log(`${system.name}:\n  - ${changes.join('\n  - ')}`);
      }
      if (apply && Object.keys(set).length) {
        await systemsCol.updateOne({ _id: system._id }, { $set: set });
      }
    }

    console.log(`\n${changedSystems} system(s) ${apply ? 'updated' : 'to update'}.`);
  } catch (error) {
    console.error('Migration failed:', error);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

migrateSystemClassSettings();
