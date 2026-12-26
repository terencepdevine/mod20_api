const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Brings stored data to recharges as a system list:
 * 1. Systems with no recharges list get the seeded Short Rest and Long Rest.
 * 2. Every stored "shortRest" and "longRest" becomes the system's Short Rest
 *    or Long Rest item: feature and race trait uses, power grant casting uses
 *    (on features, feature options, race traits, trait options and lineage
 *    levels), power system resource tables, and casting.changePrepared.when
 *    on roles and subroles (stored as changePrepared.recharge; "levelUp"
 *    stays as no recharge).
 * 3. uses.shortRestRegain becomes uses.partialRegain: { recharge: Short Rest,
 *    amount }.
 * This is the one place the seeds are found by slug (short-rest, long-rest):
 * a system whose list has neither is listed and left alone. Reads the
 * collections directly. Uses the compiled seeds, so run `npm run build`
 * first. Data already converted is left alone, so it can run again.
 *
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/convertRecharges.js           # report only, changes nothing
 *   node scripts/convertRecharges.js --apply   # convert them
 */
const apply = process.argv.includes('--apply');

const OLD = { shortRest: 'short-rest', longRest: 'long-rest' };
// The fields of each collection that can hold old recharges
const COLLECTIONS = {
  features: ['uses', 'powerGrants', 'choices'],
  races: ['traits', 'lineages'],
  powersystems: ['resourceTables'],
  roles: ['casting'],
  subroles: ['casting']
};

/**
 * Converts old recharges anywhere in value, in place. ids maps "shortRest" and
 * "longRest" to the system's items (undefined when it has none). Returns what
 * changed, and the old values it couldn't convert.
 */
const convert = (value, ids, found = { changed: 0, missing: new Set() }) => {
  if (Array.isArray(value)) {
    value.forEach((entry) => convert(entry, ids, found));
    return found;
  }
  if (value === null || typeof value !== 'object' || value instanceof mongoose.Types.ObjectId) return found;

  const swap = (old) => {
    if (ids[old]) return ids[old];
    found.missing.add(old);
    return undefined;
  };
  // Uses and resource tables: recharge
  if (typeof value.recharge === 'string' && value.recharge in OLD) {
    const id = swap(value.recharge);
    if (id) {
      value.recharge = id;
      found.changed++;
    }
  }
  // Uses: a short rest regain becomes a partial regain on a Short Rest
  if (value.shortRestRegain) {
    const id = swap('shortRest');
    if (id) {
      value.partialRegain = { recharge: id, amount: value.shortRestRegain };
      delete value.shortRestRegain;
      found.changed++;
    }
  }
  // Casting: changePrepared.when
  if (typeof value.when === 'string' && 'count' in value) {
    if (value.when === 'levelUp') {
      delete value.when;
      found.changed++;
    } else if (value.when in OLD) {
      const id = swap(value.when);
      if (id) {
        value.recharge = id;
        delete value.when;
        found.changed++;
      }
    }
  }
  for (const [key, child] of Object.entries(value)) {
    if (key !== '_id') convert(child, ids, found);
  }
  return found;
};

async function convertRecharges() {
  try {
    const db = await connectDB();
    const { SYSTEM_LIST_DEFAULTS } = require('../dist/mod20_api/utils/systemListKinds');
    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');

    const items = db.collection('systemlistitems');
    const counts = { seeded: 0, documents: 0, skipped: 0 };
    const systems = await db.collection('systems').find({}, { projection: { name: 1 } }).toArray();

    for (const system of systems) {
      // 1. The recharges list
      let recharges = await items.find({ system: system._id, kind: 'recharges' }).toArray();
      if (!recharges.length) {
        counts.seeded++;
        recharges = SYSTEM_LIST_DEFAULTS.recharges.map((item, order) => ({
          _id: new mongoose.Types.ObjectId(),
          ...item,
          slug: item.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
          order,
          kind: 'recharges',
          system: system._id,
          createdAt: new Date(),
          updatedAt: new Date()
        }));
        console.log(`System ${system.name}: seed recharges ${recharges.map((item) => item.name).join(', ')}`);
        if (apply) await items.insertMany(recharges);
      }
      const ids = Object.fromEntries(
        Object.entries(OLD).map(([old, slug]) => [old, recharges.find((item) => item.slug === slug)?._id])
      );

      // 2. and 3. Everything that stores a recharge
      for (const [collection, fields] of Object.entries(COLLECTIONS)) {
        const docs = await db
          .collection(collection)
          .find({ system: system._id }, { projection: { name: 1, ...Object.fromEntries(fields.map((field) => [field, 1])) } })
          .toArray();
        for (const doc of docs) {
          const set = {};
          const missing = new Set();
          let changed = 0;
          for (const field of fields) {
            if (doc[field] === undefined) continue;
            const result = convert(doc[field], ids);
            result.missing.forEach((old) => missing.add(old));
            if (result.changed) {
              changed += result.changed;
              set[field] = doc[field];
            }
          }
          if (missing.size) {
            counts.skipped++;
            console.log(
              `System ${system.name}: ${collection} ${doc.name}: NEEDS ${[...missing].join(' and ')}, but the system has no ${[...missing].map((old) => OLD[old]).join(' or ')} recharge; left alone`
            );
            continue;
          }
          if (!changed) continue;
          counts.documents++;
          console.log(`System ${system.name}: ${collection} ${doc.name}: ${changed} recharge(s)`);
          if (apply) await db.collection(collection).updateOne({ _id: doc._id }, { $set: set });
        }
      }
    }

    console.log(
      `\n${counts.seeded} recharges list(s) ${apply ? 'seeded' : 'to seed'} and ${counts.documents} document(s) ${apply ? 'converted' : 'to convert'}` +
        `${counts.skipped ? `; ${counts.skipped} document(s) left alone (no matching recharge)` : ''}.`
    );
  } catch (error) {
    console.error('Converting recharges failed:', error.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

convertRecharges();
