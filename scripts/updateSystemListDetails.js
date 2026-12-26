const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Brings existing systems' lists to the current seeds:
 * 1. Conditions whose text is still exactly the old seed get the 2024 text
 *    (SRD 5.2), with distances in the system's distance unit. Conditions a
 *    system has edited are left alone and listed.
 * 2. The seeded sizes (by slug) get their space and carrying capacity
 *    multiplier where they have none, and their old seeded description
 *    becomes the short one (the space is data now).
 * 3. A creature types list with no default gets one on Humanoid (by slug), so
 *    new races keep getting it. A system without a Humanoid is listed: new
 *    races there need a creature type until one is marked as the default.
 * Reads the collections directly. Uses the compiled seeds, so run
 * `npm run build` first. Data already updated is left alone, so it can run
 * again.
 *
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/updateSystemListDetails.js           # report only, changes nothing
 *   node scripts/updateSystemListDetails.js --apply   # update them
 */
const apply = process.argv.includes('--apply');

// The seeds this replaces, exactly as systems were created with them
const OLD_CONDITIONS = {
  blinded:
    "<p>You can't see, and automatically fail any ability check that requires sight. Attack rolls against you have advantage, and your attack rolls have disadvantage.</p>",
  charmed:
    "<p>You can't attack the one who charmed you or target them with harmful abilities or magic, and they have advantage on ability checks to interact with you socially.</p>",
  deafened: "<p>You can't hear, and automatically fail any ability check that requires hearing.</p>",
  exhaustion:
    '<p>Exhaustion builds up in levels, each one making your d20 tests and speed worse. A long rest removes one level; reaching the highest level is fatal.</p>',
  frightened:
    "<p>While the source of your fear is in sight, you have disadvantage on ability checks and attack rolls, and you can't willingly move closer to it.</p>",
  grappled:
    "<p>Your speed is 0 and can't increase. The condition ends if the grappler is incapacitated or you are moved out of their reach.</p>",
  incapacitated: "<p>You can't take actions or reactions, and you can't concentrate.</p>",
  invisible:
    "<p>You can't be seen without magic or a special sense. Attack rolls against you have disadvantage, and your attack rolls have advantage.</p>",
  paralyzed:
    "<p>You are incapacitated and can't move or speak. You automatically fail Strength and Dexterity saving throws, attacks against you have advantage, and any hit from within 5 feet is a critical hit.</p>",
  petrified:
    '<p>You are turned to an inanimate substance such as stone, and are incapacitated and unaware of your surroundings. You have resistance to all damage and are immune to poison and disease.</p>',
  poisoned: '<p>You have disadvantage on attack rolls and ability checks.</p>',
  prone:
    '<p>You can only crawl until you stand up, and your attack rolls have disadvantage. Attacks against you have advantage from within 5 feet and disadvantage from farther away.</p>',
  restrained:
    '<p>Your speed is 0. Attack rolls against you have advantage, your attack rolls have disadvantage, and you have disadvantage on Dexterity saving throws.</p>',
  stunned:
    '<p>You are incapacitated and can barely speak. You automatically fail Strength and Dexterity saving throws, and attack rolls against you have advantage.</p>',
  unconscious:
    "<p>You are incapacitated, can't move or speak, are unaware of your surroundings, drop what you hold and fall prone. Attacks against you have advantage, and any hit from within 5 feet is a critical hit.</p>"
};
const OLD_SIZES = {
  tiny: '<p>Occupies a 2½ by 2½ foot space.</p>',
  small: '<p>Occupies a 5 by 5 foot space.</p>',
  medium: '<p>Occupies a 5 by 5 foot space.</p>',
  large: '<p>Occupies a 10 by 10 foot space.</p>',
  huge: '<p>Occupies a 15 by 15 foot space.</p>',
  gargantuan: '<p>Occupies a 20 by 20 foot space or larger.</p>'
};

const toSlug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

async function updateSystemListDetails() {
  try {
    const db = await connectDB();
    const { SYSTEM_LIST_DEFAULTS, renderSeedText } = require('../dist/mod20_api/utils/systemListKinds');
    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');

    const conditionSeeds = new Map(SYSTEM_LIST_DEFAULTS.conditions.map((item) => [toSlug(item.name), item]));
    const sizeSeeds = new Map(SYSTEM_LIST_DEFAULTS.sizes.map((item) => [toSlug(item.name), item]));
    const items = db.collection('systemlistitems');
    const counts = { conditions: 0, sizes: 0, defaults: 0, edited: 0, noHumanoid: 0 };
    const update = async (id, set) => {
      if (apply) await items.updateOne({ _id: id }, { $set: set });
    };

    const systems = await db.collection('systems').find({}, { projection: { name: 1, 'gameplay.units': 1 } }).toArray();
    for (const system of systems) {
      const unit = system.gameplay?.units?.distance;
      if (!unit?.plural) {
        console.log(`System ${system.name}: SKIPPED, its distance unit has no plural (run convertPowerDetails.js first)`);
        continue;
      }

      // 1. Conditions still on the old seed
      const conditions = await items.find({ system: system._id, kind: 'conditions' }).toArray();
      const updated = [];
      const edited = [];
      for (const item of conditions) {
        const seed = conditionSeeds.get(item.slug);
        if (!seed || !OLD_CONDITIONS[item.slug]) continue;
        const text = renderSeedText(seed.description, unit);
        if (item.description === text) continue;
        if (item.description !== OLD_CONDITIONS[item.slug]) {
          edited.push(item.name);
          continue;
        }
        updated.push(item.name);
        await update(item._id, { description: text });
      }
      counts.conditions += updated.length;
      counts.edited += edited.length;
      if (updated.length) console.log(`System ${system.name}: 2024 text for ${updated.join(', ')}`);
      if (edited.length) console.log(`System ${system.name}: left alone (edited): ${edited.join(', ')}`);

      // 2. Seeded sizes: space, carrying capacity multiplier, short description
      const sizes = await items.find({ system: system._id, kind: 'sizes' }).toArray();
      for (const item of sizes) {
        const seed = sizeSeeds.get(item.slug);
        if (!seed) continue;
        const set = {
          ...(item.space === undefined && { space: seed.space }),
          ...(item.carryMultiplier === undefined && { carryMultiplier: seed.carryMultiplier }),
          ...(item.description === OLD_SIZES[item.slug] && { description: seed.description })
        };
        const changes = Object.keys(set);
        if (!changes.length) continue;
        counts.sizes++;
        console.log(
          `System ${system.name}: size ${item.name}: ${changes.map((key) => (key === 'description' ? 'short description' : `${key} ${set[key]}`)).join(', ')}`
        );
        await update(item._id, set);
      }

      // 3. A default creature type
      if (!(await items.findOne({ system: system._id, kind: 'creature-types', isDefault: true }))) {
        const humanoid = await items.findOne({ system: system._id, kind: 'creature-types', slug: 'humanoid' });
        if (humanoid) {
          counts.defaults++;
          console.log(`System ${system.name}: default creature type ${humanoid.name}`);
          await update(humanoid._id, { isDefault: true });
        } else {
          counts.noHumanoid++;
          console.log(`System ${system.name}: NO Humanoid: new races need a creature type until one is marked as the default`);
        }
      }
    }

    const verb = apply ? 'updated' : 'to update';
    console.log(
      `\n${counts.conditions} condition(s), ${counts.sizes} size(s) and ${counts.defaults} default creature type(s) ${verb}` +
        `${counts.edited ? `; ${counts.edited} edited condition(s) left alone` : ''}` +
        `${counts.noHumanoid ? `; ${counts.noHumanoid} system(s) have no default creature type` : ''}.`
    );
  } catch (error) {
    console.error('Updating system lists failed:', error.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

updateSystemListDetails();
