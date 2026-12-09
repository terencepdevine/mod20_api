const connectDB = require('./connectDB');

/**
 * One-off migration: system list item descriptions are now rich text (HTML).
 *
 * - A description that is still the old seeded plain-text default is replaced
 *   with the new seeded HTML default (the sense rules were also expanded).
 * - Any other plain-text description is wrapped in <p>, with HTML escaped.
 * - Descriptions that already are HTML are left alone, so the script is safe
 *   to re-run.
 *
 * Uses the compiled defaults, so run `npm run build` first.
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/migrateListDescriptionsToHtml.js           # report only, changes nothing
 *   node scripts/migrateListDescriptionsToHtml.js --apply   # write the changes
 */
const apply = process.argv.includes('--apply');

// The plain-text defaults systems were seeded with before descriptions became HTML
const OLD_DEFAULTS = {
  sizes: {
    Tiny: 'Occupies a 2½ by 2½ foot space.',
    Small: 'Occupies a 5 by 5 foot space.',
    Medium: 'Occupies a 5 by 5 foot space.',
    Large: 'Occupies a 10 by 10 foot space.',
    Huge: 'Occupies a 15 by 15 foot space.',
    Gargantuan: 'Occupies a 20 by 20 foot space or larger.'
  },
  'sense-types': {
    Blindsight: 'Perceive surroundings within a range without relying on sight.',
    Darkvision: 'See in darkness within a range as if it were dim light, in shades of gray.',
    Tremorsense: 'Detect and pinpoint vibrations from creatures and objects touching the same surface within a range.',
    Truesight: 'See in normal and magical darkness, see invisible things, and see through illusions and shape changes within a range.'
  }
};

const escapeHtml = (text) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function migrateListDescriptionsToHtml() {
  try {
    const db = await connectDB();
    const { SYSTEM_LIST_DEFAULTS } = require('../dist/mod20_api/utils/systemListKinds');
    console.log(apply ? 'Mode: APPLY (writing changes)\n' : 'Mode: DRY RUN (pass --apply to write changes)\n');

    const items = db.collection('systemlistitems');
    const plain = await items
      .find({ description: { $type: 'string', $not: /^\s*</ } }, { projection: { name: 1, kind: 1, description: 1 } })
      .toArray();
    console.log(`Plain-text descriptions: ${plain.length}`);

    for (const item of plain) {
      const oldDefault = OLD_DEFAULTS[item.kind]?.[item.name];
      const newDefault = SYSTEM_LIST_DEFAULTS[item.kind]?.find((entry) => entry.name === item.name)?.description;
      const html =
        oldDefault && newDefault && item.description.trim() === oldDefault
          ? newDefault
          : `<p>${escapeHtml(item.description.trim())}</p>`;

      if (apply) {
        await items.updateOne({ _id: item._id }, { $set: { description: html } });
      }
      console.log(`${apply ? 'Set' : 'Would set'} ${item.kind} "${item.name}" -> ${html.length > 80 ? `${html.slice(0, 77)}...` : html}`);
    }

    process.exit(0);
  } catch (err) {
    console.error('Migration failed:', err);
    process.exit(1);
  }
}

migrateListDescriptionsToHtml();
