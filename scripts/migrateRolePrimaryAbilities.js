const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Moves roles to the new primary ability and hit die fields:
 * - primaryAbility (one id or null) -> primaryAbilities { abilities: [it], mode: "any" },
 *   an empty list when the role had none. A primaryAbility that isn't an
 *   ability of the role's system is dropped and reported.
 * - hp_dice -> hitDie (d4 to d12; a role without one gets the default d8).
 * - The old primaryAbility and hp_dice fields are unset.
 * Safe to run twice: migrated roles have no old fields left.
 *
 * Reads and writes the collection directly: the Role schema no longer has the
 * old fields.
 *
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/migrateRolePrimaryAbilities.js           # report only, changes nothing
 *   node scripts/migrateRolePrimaryAbilities.js --apply   # write the changes
 */
const apply = process.argv.includes('--apply');

async function migrateRolePrimaryAbilities() {
  try {
    await connectDB();
    const db = mongoose.connection.db;
    const rolesCol = db.collection('roles');
    const abilitiesCol = db.collection('abilities');

    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');

    const filter = { $or: [{ primaryAbility: { $exists: true } }, { hp_dice: { $exists: true } }] };
    const roles = await rolesCol
      .find(filter, { projection: { name: 1, system: 1, primaryAbility: 1, hp_dice: 1, hitDie: 1, primaryAbilities: 1 } })
      .toArray();

    for (const role of roles) {
      const hitDie = role.hp_dice ?? role.hitDie ?? 8;

      let abilities = role.primaryAbilities?.abilities ?? [];
      const notes = [];
      if (role.primaryAbility) {
        const ability = await abilitiesCol.findOne(
          { _id: role.primaryAbility, system: role.system },
          { projection: { name: 1 } }
        );
        if (ability) {
          abilities = [ability._id];
          notes.push(`primary ability ${ability.name}`);
        } else {
          notes.push(`primary ability ${role.primaryAbility} is not an ability of its system: dropped`);
        }
      } else {
        notes.push('no primary ability');
      }

      console.log(`${role.name}: ${notes.join(', ')}; hit die d${hitDie}`);
      if (apply) {
        await rolesCol.updateOne(
          { _id: role._id },
          {
            $set: { primaryAbilities: { abilities, mode: role.primaryAbilities?.mode ?? 'any' }, hitDie },
            $unset: { primaryAbility: '', hp_dice: '' }
          }
        );
      }
    }

    console.log(`\n${roles.length} role(s) ${apply ? 'migrated' : 'to migrate'}.`);
  } catch (error) {
    console.error('Migration failed:', error);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

migrateRolePrimaryAbilities();
