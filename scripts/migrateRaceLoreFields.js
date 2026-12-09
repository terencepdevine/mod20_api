const connectDB = require('./connectDB');

/**
 * One-off migration: race age, alignment and languages become optional lore text.
 *
 * - age:        Number                       -> "<p>{age} years</p>"
 * - alignment:  { value, description }       -> description HTML, prefixed with
 *                                                "<p>{value}</p>" when a value was chosen.
 *                                                "True Neutral" was the schema default, so it
 *                                                is treated as "not set" and dropped.
 * - languages:  [Language ObjectId]          -> "<p>{name}, {name}</p>"
 *
 * Empty results are unset. Fields that are already strings are skipped, so the
 * script is safe to re-run. abilityScoreBonuses is left untouched (hidden, kept
 * for the future Background entity).
 *
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/migrateRaceLoreFields.js           # report only, changes nothing
 *   node scripts/migrateRaceLoreFields.js --apply   # write the changes
 */
const apply = process.argv.includes('--apply');

const DEFAULT_ALIGNMENT = 'True Neutral';

const isBlankHtml = (html) =>
  !html || html.replace(/<[^>]*>/g, '').trim() === '';

const ageToText = (age) =>
  typeof age === 'number' && !Number.isNaN(age) ? `<p>${age} years</p>` : null;

const alignmentToText = (alignment) => {
  if (!alignment || typeof alignment !== 'object') return null;
  const value = alignment.value && alignment.value !== DEFAULT_ALIGNMENT ? alignment.value : null;
  const description = isBlankHtml(alignment.description) ? null : alignment.description.trim();
  const parts = [value && `<p>${value}</p>`, description].filter(Boolean);
  return parts.length ? parts.join('') : null;
};

const languagesToText = (languageIds, languageNames) => {
  if (!Array.isArray(languageIds) || languageIds.length === 0) return null;
  const names = languageIds
    .map((id) => languageNames.get(id.toString()))
    .filter(Boolean);
  return names.length ? `<p>${names.join(', ')}</p>` : null;
};

async function migrateRaceLoreFields() {
  try {
    const db = await connectDB();
    console.log(apply ? 'Mode: APPLY (writing changes)\n' : 'Mode: DRY RUN (pass --apply to write changes)\n');

    const languages = await db.collection('languages').find({}, { projection: { name: 1 } }).toArray();
    const languageNames = new Map(languages.map((l) => [l._id.toString(), l.name]));

    const races = db.collection('races');
    const allRaces = await races.find({}).toArray();
    let changed = 0;

    for (const race of allRaces) {
      const $set = {};
      const $unset = {};
      const convert = (field, current, toText) => {
        if (current === undefined || typeof current === 'string') return;
        const text = toText(current);
        if (text) $set[field] = text;
        else $unset[field] = '';
      };

      convert('age', race.age, ageToText);
      convert('alignment', race.alignment, alignmentToText);
      convert('languages', race.languages, (ids) => languagesToText(ids, languageNames));

      if (!Object.keys($set).length && !Object.keys($unset).length) continue;
      changed++;

      console.log(`Race "${race.name}" (${race._id})`);
      Object.entries($set).forEach(([k, v]) => console.log(`  set   ${k}: ${v}`));
      Object.keys($unset).forEach((k) => console.log(`  unset ${k} (was ${JSON.stringify(race[k])})`));

      if (apply) {
        const update = {};
        if (Object.keys($set).length) update.$set = $set;
        if (Object.keys($unset).length) update.$unset = $unset;
        await races.updateOne({ _id: race._id }, update);
      }
    }

    console.log(`\n${changed} of ${allRaces.length} races ${apply ? 'updated' : 'would be updated'}`);
    process.exit(0);
  } catch (err) {
    console.error('Migration failed:', err);
    process.exit(1);
  }
}

migrateRaceLoreFields();
