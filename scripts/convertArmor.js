const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Brings stored armor to abilities and skills from the system's own lists:
 * - armorClass.addDex (and dexMax) becomes armorClass.ability: { ability:
 *   the system's Dexterity, max }
 * - strengthRequirement becomes requirement: { ability: the system's
 *   Strength, score }
 * - stealthDisadvantage becomes disadvantageSkill: the system's Stealth
 * The abilities and skill are found by name (ignoring case), in each item's
 * system. Armor that needs one its system doesn't have is listed and left
 * alone; set it in the armor form. Reads the collections directly, so it
 * works whatever the models say. Armor already converted is left alone, so
 * it can run again.
 *
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/convertArmor.js           # report only, changes nothing
 *   node scripts/convertArmor.js --apply   # convert it
 */
const apply = process.argv.includes('--apply');

const OLD_FIELDS = ['armor.armorClass.addDex', 'armor.armorClass.dexMax', 'armor.strengthRequirement', 'armor.stealthDisadvantage'];

async function convertArmor() {
  try {
    const db = await connectDB();
    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');

    const equipment = db.collection('equipment');
    const armor = await equipment
      .find({ $or: OLD_FIELDS.map((field) => ({ [field]: { $exists: true } })) }, { projection: { name: 1, system: 1, armor: 1 } })
      .toArray();
    const named = new Map(); // `${collection}:${system}:${name}` -> id
    const find = async (collection, system, name) => {
      const key = `${collection}:${system}:${name}`;
      if (!named.has(key)) {
        const found = await db
          .collection(collection)
          .findOne({ system, name: { $regex: `^${name}$`, $options: 'i' } }, { projection: { _id: 1 } });
        named.set(key, found?._id);
      }
      return named.get(key);
    };

    const counts = { converted: 0, unmatched: 0 };
    for (const item of armor) {
      const { armorClass = {}, strengthRequirement, stealthDisadvantage } = item.armor;
      const missing = [];
      const set = {};
      const changes = [];

      if (armorClass.addDex) {
        const dexterity = await find('abilities', item.system, 'Dexterity');
        if (dexterity) {
          set['armor.armorClass.ability'] = { ability: dexterity, ...(armorClass.dexMax !== undefined && { max: armorClass.dexMax }) };
          changes.push(`adds Dexterity${armorClass.dexMax !== undefined ? ` (max ${armorClass.dexMax})` : ''}`);
        } else missing.push('an ability named Dexterity');
      }
      if (strengthRequirement !== undefined && strengthRequirement !== null) {
        const strength = await find('abilities', item.system, 'Strength');
        if (strength) {
          set['armor.requirement'] = { ability: strength, score: strengthRequirement };
          changes.push(`needs Strength ${strengthRequirement}`);
        } else missing.push('an ability named Strength');
      }
      if (stealthDisadvantage) {
        const stealth = await find('skills', item.system, 'Stealth');
        if (stealth) {
          set['armor.disadvantageSkill'] = stealth;
          changes.push('Disadvantage on Stealth');
        } else missing.push('a skill named Stealth');
      }

      if (missing.length) {
        counts.unmatched++;
        console.log(`${item.name}: NEEDS ${missing.join(' and ')} in its system; left alone (set it in the armor form)`);
        continue;
      }
      counts.converted++;
      console.log(`${item.name}: ${changes.length ? changes.join(', ') : 'adds nothing (old fields removed)'}`);
      if (apply) {
        await equipment.updateOne(
          { _id: item._id },
          { ...(Object.keys(set).length && { $set: set }), $unset: Object.fromEntries(OLD_FIELDS.map((field) => [field, ''])) }
        );
      }
    }

    console.log(
      `\n${counts.converted} armor item(s) ${apply ? 'converted' : 'to convert'}` +
        `${counts.unmatched ? `; ${counts.unmatched} left alone (no matching ability or skill)` : ''}.`
    );
  } catch (error) {
    console.error('Converting armor failed:', error.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

convertArmor();
