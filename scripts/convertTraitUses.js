const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Converts race trait uses to a feature's uses (FeatureUses): the amount
 * becomes a ScalingAmount. A number becomes { type: 'fixed', value } and
 * 'proficiencyBonus' becomes { type: 'proficiencyBonus' }; the recharge is
 * kept. Lists each change (race, trait, old and new amount). Uses already
 * converted are left alone; an amount that is neither is reported and left
 * for you to fix. Reads the collection directly, so it works whatever the
 * model says.
 *
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/convertTraitUses.js           # report only, changes nothing
 *   node scripts/convertTraitUses.js --apply   # convert them
 */
const apply = process.argv.includes('--apply');

const convert = (amount) => {
  if (amount === 'proficiencyBonus') return { type: 'proficiencyBonus' };
  if (Number.isInteger(amount) && amount >= 1) return { type: 'fixed', value: amount };
  return null;
};

async function convertTraitUses() {
  try {
    const db = await connectDB();
    const races = db.collection('races');
    const traitNames = new Map(
      (await db.collection('traits').find({}, { projection: { name: 1 } }).toArray()).map((trait) => [trait._id.toString(), trait.name])
    );

    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');

    let converted = 0;
    let unknown = 0;
    // Old amounts are a number or text, new ones an object
    const found = await races.find({ 'traits.uses.amount': { $not: { $type: 'object' } } }, { projection: { name: 1, traits: 1 } }).toArray();
    for (const race of found) {
      let changed = false;
      const traits = race.traits.map((link) => {
        const amount = link.uses?.amount;
        if (amount === undefined || (typeof amount === 'object' && amount !== null)) return link;
        const name = `${race.name}: ${traitNames.get(String(link.trait)) ?? link.trait}`;
        const next = convert(amount);
        if (!next) {
          unknown++;
          console.log(`${name}: ${JSON.stringify(amount)} is not a number or 'proficiencyBonus'; left as it is`);
          return link;
        }
        converted++;
        changed = true;
        console.log(`${name}: ${JSON.stringify(amount)} -> ${JSON.stringify(next)}`);
        return { ...link, uses: { ...link.uses, amount: next } };
      });
      if (apply && changed) await races.updateOne({ _id: race._id }, { $set: { traits } });
    }

    console.log(`\n${converted} trait use(s) ${apply ? 'converted' : 'to convert'}${unknown ? `, ${unknown} to fix by hand` : ''}.`);
  } catch (error) {
    console.error('Converting trait uses failed:', error.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

convertTraitUses();
