const path = require('path');
const { spawnSync } = require('child_process');
const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Runs the data migration scripts in date order, and records each one that
 * has run in the database (the migrations collection), so it runs once.
 * Never run on start-up: run it yourself after deploying.
 *
 * Usage (from the mod20_api folder; run `npm run build` first, the scripts
 * load dist/):
 *   npm run migrate                      # list the migrations not run yet
 *   npm run migrate -- --apply           # run them, in order, each with --apply
 *   npm run migrate:mark -- --through <name>        # list what would be marked
 *   npm run migrate:mark -- --through <name> --apply
 *       record every migration up to and including <name> as already run,
 *       without running it (for a database the scripts were run on by hand)
 *   npm run migrate:mark -- <name> [<name> ...] [--apply]
 *       record just those
 * A name is a migration's id or its script ("convertArmor" or
 * "convertArmor.js"). A failing migration stops the run, unrecorded.
 *
 * To add one: write the script in scripts/ (a dry run unless --apply), and
 * add it at the end of MIGRATIONS with the date it was written.
 */

// In the order they run: by date, and on the same day in the order listed
// (convertRecharges after convertTraitUses, updateSystemListDetails after
// convertPowerDetails, the index sync after everything that fixes data)
const MIGRATIONS = [
  ['2025-07-28', 'addTimestamps'],
  ['2025-07-28', 'fixRaceIndexes'],
  ['2025-07-28', 'fixRoleIndexes'],
  ['2026-12-08', 'migrateSystemRefs'],
  ['2026-12-08', 'retireGlobalTaxonomies'],
  ['2026-12-08', 'seedSystemLists'],
  ['2026-12-08', 'migrateListDescriptionsToHtml'],
  ['2026-12-08', 'migrateRaceCreatureType'],
  ['2026-12-08', 'migrateRaceSize'],
  ['2026-12-08', 'migrateRaceTraitLinks'],
  ['2026-12-08', 'migrateRaceLoreFields'],
  ['2026-12-08', 'migrateRaceLore'],
  ['2026-12-08', 'cleanupOrphanedSystemData'],
  ['2026-12-09', 'migrateRaceMovement'],
  ['2026-12-16', 'removeSystemIsNew'],
  ['2026-12-16', 'removeMentalSystem'],
  ['2026-12-16', 'migrateSystemClassSettings'],
  ['2026-12-16', 'migrateAbilitiesSkills'],
  ['2026-12-16', 'migrateRolePrimaryAbilities'],
  ['2026-12-16', 'migrateRoleSkills'],
  ['2026-12-17', 'migrateSystemCurrencies'],
  ['2026-12-17', 'migrateEquipmentLists'],
  ['2026-12-17', 'migrateRoleSubroleLevel'],
  ['2026-12-21', 'addLanguageCategories'],
  ['2026-12-21', 'convertFightingStyles'],
  ['2026-12-21', 'removeRaceAbilityScoreBonuses'],
  ['2026-12-24', 'cleanRichText'],
  ['2026-12-24', 'fixImageRecords'],
  ['2026-12-24', 'migrateUserRoles'],
  ['2026-12-24', 'relinkLanguages'],
  ['2026-12-24', 'linkLineagePowers'],
  ['2026-12-24', 'removeSystemCharacters'],
  ['2026-12-25', 'convertTraitUses'],
  ['2026-12-25', 'convertRecharges'],
  ['2026-12-25', 'convertPowerDetails'],
  ['2026-12-25', 'updateSystemListDetails'],
  ['2026-12-25', 'convertArmor'],
  ['2026-12-25', 'syncIndexes'],
  ['2026-12-26', 'fillMissingArrays'],
  ['2027-01-01', 'moveMediaLibrary']
].map(([date, script]) => ({ id: `${date}-${script}`, date, script: `${script}.js` }));

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const mark = args.includes('--mark');

// The migration a name stands for, or an error that lists them
const findMigration = (name) => {
  const script = name.endsWith('.js') ? name : `${name}.js`;
  const migration = MIGRATIONS.find((entry) => entry.id === name || entry.script === script);
  if (!migration) throw new Error(`No migration "${name}". They are: ${MIGRATIONS.map((entry) => entry.script).join(', ')}`);
  return migration;
};

// The migrations a mark command names: --through <name>, or the names given
const markedMigrations = () => {
  const through = args.indexOf('--through');
  if (through >= 0) {
    if (!args[through + 1] || args[through + 1].startsWith('--')) throw new Error('--through needs a migration name');
    return MIGRATIONS.slice(0, MIGRATIONS.indexOf(findMigration(args[through + 1])) + 1);
  }
  const names = args.filter((arg) => !arg.startsWith('--'));
  if (!names.length) throw new Error('Name the migrations to mark, or use --through <name>');
  return names.map(findMigration);
};

// Runs one script as you would, with --apply; true when it succeeded
const runScript = ({ script }) =>
  spawnSync(process.execPath, [path.join(__dirname, script), '--apply'], { stdio: 'inherit' }).status === 0;

async function migrate() {
  try {
    const db = await connectDB();
    const records = db.collection('migrations');
    const done = new Set((await records.find({}, { projection: { _id: 1 } }).toArray()).map((record) => record._id));

    if (mark) {
      const toMark = markedMigrations().filter((migration) => !done.has(migration.id));
      console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');
      for (const migration of toMark) {
        if (apply) await records.insertOne({ _id: migration.id, script: migration.script, markedAt: new Date() });
        console.log(`${migration.id}: ${apply ? 'marked' : 'to mark'} as run`);
      }
      console.log(`\n${toMark.length} migration(s) ${apply ? 'marked' : 'to mark'} as run.`);
      return;
    }

    const pending = MIGRATIONS.filter((migration) => !done.has(migration.id));
    if (!pending.length) {
      console.log('Every migration has run.');
      return;
    }
    if (!apply) {
      console.log('Not run yet, in the order they run (npm run migrate -- --apply):');
      for (const migration of pending) console.log(`  ${migration.id}`);
      console.log(`\n${pending.length} migration(s) to run.`);
      return;
    }

    for (const migration of pending) {
      console.log(`\n=== ${migration.id}`);
      if (!runScript(migration)) throw new Error(`${migration.script} failed: it and the ones after it weren't recorded`);
      await records.insertOne({ _id: migration.id, script: migration.script, ranAt: new Date() });
    }
    console.log(`\n${pending.length} migration(s) run.`);
  } catch (error) {
    console.error('Migrating failed:', error.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

migrate();
