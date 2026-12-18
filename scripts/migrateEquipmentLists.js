const connectDB = require('./connectDB');

/**
 * Gives existing systems the lists equipment picks from, and links their
 * weapon and armor proficiencies to them:
 * - seeds every empty list with the defaults (weapon categories, weapon and
 *   mastery properties, armor and gear categories)
 * - links weapon-proficiencies items to a weapon category and armor-proficiencies
 *   items to an armor category by name, using the defaults (Martial Weapons:
 *   Martial, Shields: Shield). Items already linked, renamed items and
 *   categories a system doesn't have are left alone.
 * Safe to run twice: a second run finds nothing to change.
 *
 * Uses the compiled list code, so run `npm run build` first.
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/migrateEquipmentLists.js           # report only, changes nothing
 *   node scripts/migrateEquipmentLists.js --apply   # write the changes
 */
const apply = process.argv.includes('--apply');

async function migrateEquipmentLists() {
  try {
    await connectDB();
    const System = require('../dist/mod20_api/models/systemModel');
    const SystemListItem = require('../dist/mod20_api/models/systemListItemModel');
    const { SYSTEM_LIST_DEFAULTS, SYSTEM_LIST_KINDS, SYSTEM_LIST_LINKS } = require('../dist/mod20_api/utils/systemListKinds');
    const { seedSystemLists } = require('../dist/mod20_api/utils/seedSystemLists');
    const { toSlug } = require('../dist/mod20_api/utils/slug');

    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');

    let changedSystems = 0;
    for (const system of await System.find({}, 'name', { skipPopulation: true })) {
      const changes = [];

      const emptyKinds = [];
      for (const kind of SYSTEM_LIST_KINDS) {
        if (!(await SystemListItem.exists({ system: system._id, kind }))) emptyKinds.push(kind);
      }
      if (emptyKinds.length) {
        changes.push(`seed ${emptyKinds.join(', ')}`);
        if (apply) await seedSystemLists(system._id);
      }

      for (const kind of ['weapon-proficiencies', 'armor-proficiencies']) {
        const { field, kind: linkKind } = SYSTEM_LIST_LINKS[kind];
        // Category slugs to ids. A dry run counts the defaults a list about to
        // be seeded would get.
        const categories = await SystemListItem.find({ system: system._id, kind: linkKind }, '_id slug name');
        const categoryIds = new Map(categories.map((category) => [category.slug, category._id]));
        if (!apply && emptyKinds.includes(linkKind)) {
          for (const { name } of SYSTEM_LIST_DEFAULTS[linkKind]) categoryIds.set(toSlug(name), null);
        }

        const unlinked = await SystemListItem.find(
          { system: system._id, kind, [field]: { $exists: false } },
          '_id slug name'
        );
        for (const item of unlinked) {
          const linkName = SYSTEM_LIST_DEFAULTS[kind].find((entry) => toSlug(entry.name) === item.slug)?.link;
          if (!linkName || !categoryIds.has(toSlug(linkName))) continue;

          changes.push(`${item.name} -> ${linkName}`);
          if (apply) {
            await SystemListItem.updateOne({ _id: item._id }, { $set: { [field]: categoryIds.get(toSlug(linkName)) } });
          }
        }
      }

      if (changes.length) {
        changedSystems++;
        console.log(`${system.name}:\n  - ${changes.join('\n  - ')}`);
      }
    }

    console.log(`\n${changedSystems} system(s) ${apply ? 'updated' : 'to update'}.`);
    process.exit(0);
  } catch (error) {
    console.error('Migration failed:', error);
    process.exit(1);
  }
}

migrateEquipmentLists();
