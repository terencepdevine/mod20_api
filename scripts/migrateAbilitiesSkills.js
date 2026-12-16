const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Brings existing systems' abilities and skills in line with their own
 * endpoints (PUT /systems/:slug/abilities and /skills), which save order and
 * keep the system's id lists in step.
 *
 * Per system:
 * - skills without an `order` (all skills saved before the endpoints) get one,
 *   alphabetically, which is how the System page used to list them
 * - a skill's related ability that no longer exists, or belongs to another
 *   system, is cleared (the old system save could leave these behind)
 * - gameplay.abilities and gameplay.skills are rebuilt from the system's
 *   actual abilities and skills, in order, dropping ids of deleted items
 * Safe to run twice: a second run finds nothing to change.
 *
 * Reads and writes the collections directly, so it works before or after the
 * API restarts with the new schema.
 *
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/migrateAbilitiesSkills.js           # report only, changes nothing
 *   node scripts/migrateAbilitiesSkills.js --apply   # write the changes
 */
const apply = process.argv.includes('--apply');

const sameIds = (a = [], b = []) =>
  a.length === b.length && a.every((id, index) => String(id) === String(b[index]));

async function migrateAbilitiesSkills() {
  try {
    await connectDB();
    const db = mongoose.connection.db;
    const systemsCol = db.collection('systems');
    const abilitiesCol = db.collection('abilities');
    const skillsCol = db.collection('skills');

    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');

    let changedSystems = 0;
    for (const system of await systemsCol.find({}, { projection: { name: 1, gameplay: 1 } }).toArray()) {
      const changes = [];

      const abilities = await abilitiesCol.find({ system: system._id }).sort({ order: 1, _id: 1 }).toArray();
      const abilityIds = new Set(abilities.map((ability) => String(ability._id)));
      const skills = await skillsCol.find({ system: system._id }).toArray();

      // Order skills that have none, alphabetically after any that do
      const unordered = skills.filter((skill) => typeof skill.order !== 'number');
      if (unordered.length) {
        const ordered = skills.filter((skill) => typeof skill.order === 'number');
        const start = ordered.length ? Math.max(...ordered.map((skill) => skill.order)) + 1 : 0;
        unordered.sort((a, b) => a.name.localeCompare(b.name));
        unordered.forEach((skill, index) => { skill.order = start + index; });
        changes.push(`order ${unordered.length} skill(s) alphabetically`);
        if (apply) {
          await skillsCol.bulkWrite(unordered.map((skill) => ({
            updateOne: { filter: { _id: skill._id }, update: { $set: { order: skill.order } } }
          })));
        }
      }

      // Related abilities must be one of this system's abilities
      const dangling = skills.filter((skill) => skill.relatedAbility && !abilityIds.has(String(skill.relatedAbility)));
      if (dangling.length) {
        changes.push(`clear the missing related ability of: ${dangling.map((skill) => skill.name).join(', ')}`);
        if (apply) {
          await skillsCol.updateMany({ _id: { $in: dangling.map((skill) => skill._id) } }, { $set: { relatedAbility: null } });
        }
      }

      // The system's id lists, rebuilt in order
      const abilityList = abilities.map((ability) => ability._id);
      const skillList = [...skills].sort((a, b) => a.order - b.order).map((skill) => skill._id);
      const gameplay = system.gameplay ?? {};
      if (!sameIds(gameplay.abilities, abilityList)) changes.push(`rebuild gameplay.abilities (${gameplay.abilities?.length ?? 0} -> ${abilityList.length})`);
      if (!sameIds(gameplay.skills, skillList)) changes.push(`rebuild gameplay.skills (${gameplay.skills?.length ?? 0} -> ${skillList.length})`);
      if (apply && (!sameIds(gameplay.abilities, abilityList) || !sameIds(gameplay.skills, skillList))) {
        await systemsCol.updateOne(
          { _id: system._id },
          { $set: { 'gameplay.abilities': abilityList, 'gameplay.skills': skillList } }
        );
      }

      if (changes.length) {
        changedSystems++;
        console.log(`${system.name}:\n  - ${changes.join('\n  - ')}`);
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

migrateAbilitiesSkills();
