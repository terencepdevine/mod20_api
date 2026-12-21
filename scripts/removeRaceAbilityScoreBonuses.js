const connectDB = require('./connectDB');

/**
 * Removes the retired abilityScoreBonuses field from races. Ability score
 * increases belong to backgrounds now (Background.abilityScoreIncrease), and
 * the race model no longer has the field, so stored values would never be
 * read again. Nothing is moved: the systems hold minimal test data.
 *
 * Works on the raw collection (the field isn't in the race model any more),
 * so no build is needed.
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/removeRaceAbilityScoreBonuses.js           # report only, changes nothing
 *   node scripts/removeRaceAbilityScoreBonuses.js --apply   # unset the field
 */
const apply = process.argv.includes('--apply');

async function removeRaceAbilityScoreBonuses() {
  try {
    const mongoose = require('mongoose');
    await connectDB();
    const races = mongoose.connection.db.collection('races');
    const abilities = mongoose.connection.db.collection('abilities');

    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');

    const filter = { abilityScoreBonuses: { $exists: true } };
    const found = await races.find(filter, { projection: { name: 1, abilityScoreBonuses: 1 } }).toArray();
    const abilityIds = found.flatMap((race) => (race.abilityScoreBonuses ?? []).map((bonus) => bonus.ability));
    const abilityNames = new Map(
      (await abilities.find({ _id: { $in: abilityIds } }, { projection: { name: 1 } }).toArray()).map((ability) => [
        ability._id.toString(),
        ability.name
      ])
    );

    for (const race of found) {
      const bonuses = (race.abilityScoreBonuses ?? [])
        .map((bonus) => `${abilityNames.get(String(bonus.ability)) ?? 'Unknown ability'} +${bonus.bonus}`)
        .join(', ');
      console.log(`${race.name}: ${bonuses || '(empty list)'}`);
    }

    if (apply && found.length) await races.updateMany(filter, { $unset: { abilityScoreBonuses: '' } });
    console.log(`\n${found.length} race(s) ${apply ? 'cleaned' : 'to clean'}.`);
    process.exit(0);
  } catch (error) {
    console.error('Removing race ability score bonuses failed:', error);
    process.exit(1);
  }
}

removeRaceAbilityScoreBonuses();
