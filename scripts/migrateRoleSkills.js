const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Moves each role's skills list into its proficiency grants (the
 * ProficiencyGrant type race traits use), as one skill grant:
 * - 3 or more skills: choose 2 of them
 * - 2 skills: choose 1 of them
 * - 1 skill: granted (a fixed grant)
 * - none: no grant
 * Counts are a starting point: every role changed is listed so you can fix
 * them in the admin. Skills that aren't skills of the role's system are
 * dropped and reported. Existing grants are kept; the old skills field is unset.
 * Safe to run twice: migrated roles have no skills field left.
 *
 * Reads and writes the collection directly: the Role schema no longer has
 * skills.
 *
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/migrateRoleSkills.js           # report only, changes nothing
 *   node scripts/migrateRoleSkills.js --apply   # write the changes
 */
const apply = process.argv.includes('--apply');

const DEFAULT_CHOICE_COUNT = 2;

const skillGrant = (skillIds) => {
  if (skillIds.length === 0) return null;
  if (skillIds.length === 1) return { category: 'skill', type: 'fixed', options: skillIds };
  const count = skillIds.length <= 2 ? skillIds.length - 1 : DEFAULT_CHOICE_COUNT;
  return { category: 'skill', type: 'choice', count, options: skillIds };
};

async function migrateRoleSkills() {
  try {
    await connectDB();
    const db = mongoose.connection.db;
    const rolesCol = db.collection('roles');
    const skillsCol = db.collection('skills');

    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');

    const roles = await rolesCol
      .find({ skills: { $exists: true } }, { projection: { name: 1, system: 1, skills: 1, proficiencies: 1 } })
      .toArray();

    for (const role of roles) {
      const stored = Array.isArray(role.skills) ? role.skills : [];
      const skills = await skillsCol
        .find({ _id: { $in: stored }, system: role.system }, { projection: { name: 1 } })
        .toArray();
      // Keep the role's order
      const ordered = stored
        .map((id) => skills.find((skill) => skill._id.equals(id)))
        .filter(Boolean);

      const grant = skillGrant(ordered.map((skill) => skill._id));
      const names = ordered.map((skill) => skill.name).join(', ');
      const summary = !grant
        ? 'no skills: no grant'
        : grant.type === 'fixed'
          ? `grants ${names}`
          : `choose ${grant.count} of ${names}`;
      const dropped = stored.length - ordered.length;
      console.log(`${role.name}: ${summary}${dropped ? ` (${dropped} skill id(s) not in its system dropped)` : ''}`);

      if (apply) {
        await rolesCol.updateOne(
          { _id: role._id },
          {
            $set: { proficiencies: [...(role.proficiencies ?? []), ...(grant ? [grant] : [])] },
            $unset: { skills: '' }
          }
        );
      }
    }

    console.log(`\n${roles.length} role(s) ${apply ? 'migrated' : 'to migrate'}. Check each count in the admin.`);
  } catch (error) {
    console.error('Migration failed:', error);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

migrateRoleSkills();
