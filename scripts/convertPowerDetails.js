const mongoose = require('mongoose');
const connectDB = require('./connectDB');

/**
 * Brings stored data to the power details model:
 * 1. Area shapes get their measurements. The 2024 shapes are known by name
 *    (Cone: length; Cube: size; Cylinder: radius, height; Emanation:
 *    distance; Line: length, width; Sphere: radius). Other shapes are listed
 *    to set in the list editor, and their powers are left alone.
 * 2. System units get a plural (foot: feet, pound: pounds, otherwise the
 *    name plus "s"), listed so you can correct one in the system's units.
 * 3. Powers: an area's size becomes the shape's first measurement
 *    ({ shape, size: 20 } -> { shape, measurements: { radius: 20 } }),
 *    castingTime.reactionTrigger becomes castingTime.trigger, and a distance
 *    range gets unit: 'distance'. Cylinder, Line and other two-measurement
 *    powers are listed: edit each to add its second number.
 * Reads the collections directly, so it works whatever the models say. Data
 * already converted is left alone, so it can run again.
 *
 * Dry run by default. Usage (from the mod20_api folder):
 *   node scripts/convertPowerDetails.js           # report only, changes nothing
 *   node scripts/convertPowerDetails.js --apply   # convert them
 */
const apply = process.argv.includes('--apply');

const SHAPE_MEASUREMENTS = {
  cone: ['length'],
  cube: ['size'],
  cylinder: ['radius', 'height'],
  emanation: ['distance'],
  line: ['length', 'width'],
  sphere: ['radius']
};
const PLURALS = { foot: 'feet', pound: 'pounds', mile: 'miles' };
const pluralOf = (name) => PLURALS[name.toLowerCase()] ?? `${name}s`;

async function convertPowerDetails() {
  try {
    const db = await connectDB();
    console.log(apply ? 'Applying changes.\n' : 'Dry run: nothing will be written (use --apply).\n');
    const counts = { shapes: 0, units: 0, powers: 0, secondNumbers: 0, unknownShapes: 0 };

    // 1. Area shapes
    const items = db.collection('systemlistitems');
    const shapes = await items.find({ kind: 'area-shapes' }, { projection: { name: 1, measurements: 1 } }).toArray();
    const measurementsOf = new Map();
    for (const shape of shapes) {
      if (shape.measurements?.length) {
        measurementsOf.set(String(shape._id), shape.measurements);
        continue;
      }
      const measurements = SHAPE_MEASUREMENTS[shape.name.toLowerCase()];
      if (!measurements) {
        counts.unknownShapes++;
        console.log(`Shape ${shape.name}: not a 2024 shape; set its measurements in the area shapes list, then run this again`);
        continue;
      }
      counts.shapes++;
      measurementsOf.set(String(shape._id), measurements);
      console.log(`Shape ${shape.name}: measurements ${measurements.join(', ')}`);
      if (apply) await items.updateOne({ _id: shape._id }, { $set: { measurements } });
    }

    // 2. Unit plurals
    const systems = db.collection('systems');
    for (const system of await systems.find({}, { projection: { name: 1, 'gameplay.units': 1 } }).toArray()) {
      const set = {};
      for (const key of ['distance', 'longDistance', 'weight']) {
        const unit = system.gameplay?.units?.[key];
        if (unit?.name && !unit.plural) set[`gameplay.units.${key}.plural`] = pluralOf(unit.name);
      }
      if (!Object.keys(set).length) continue;
      counts.units += Object.keys(set).length;
      const list = Object.entries(set).map(([path, plural]) => `${path.split('.')[2]}: ${plural}`);
      console.log(`System ${system.name}: unit plurals ${list.join(', ')}`);
      if (apply) await systems.updateOne({ _id: system._id }, { $set: set });
    }

    // 3. Powers
    const powers = db.collection('powers');
    const found = await powers
      .find(
        {
          $or: [
            { 'area.size': { $exists: true } },
            { 'castingTime.reactionTrigger': { $exists: true } },
            { 'range.type': 'distance', 'range.unit': { $exists: false } }
          ]
        },
        { projection: { name: 1, area: 1, castingTime: 1, range: 1 } }
      )
      .toArray();
    for (const power of found) {
      const set = {};
      const unset = {};
      const notes = [];
      if (power.area?.size !== undefined) {
        const measurements = measurementsOf.get(String(power.area.shape));
        if (!measurements) {
          notes.push('area left as it is: its shape has no measurements yet');
        } else {
          set['area.measurements'] = { [measurements[0]]: power.area.size };
          unset['area.size'] = '';
          notes.push(`area size ${power.area.size} -> ${measurements[0]} ${power.area.size}`);
          if (measurements.length > 1) {
            counts.secondNumbers++;
            notes.push(`NEEDS ${measurements.slice(1).join(' and ')}: edit the power to add it`);
          }
        }
      }
      if (power.castingTime?.reactionTrigger !== undefined) {
        set['castingTime.trigger'] = power.castingTime.reactionTrigger;
        unset['castingTime.reactionTrigger'] = '';
        notes.push('reactionTrigger -> trigger');
      }
      if (power.range?.type === 'distance' && !power.range.unit) {
        set['range.unit'] = 'distance';
        notes.push('range unit: distance');
      }
      if (!Object.keys(set).length) {
        console.log(`Power ${power.name}: ${notes.join('; ')}`);
        continue;
      }
      counts.powers++;
      console.log(`Power ${power.name}: ${notes.join('; ')}`);
      if (apply) {
        await powers.updateOne({ _id: power._id }, { $set: set, ...(Object.keys(unset).length && { $unset: unset }) });
      }
    }

    // Powers converted before that still miss a number
    const convertedIds = new Set(found.map((power) => String(power._id)));
    const withAreas = await powers.find({ 'area.measurements': { $exists: true } }, { projection: { name: 1, area: 1 } }).toArray();
    for (const power of withAreas) {
      if (convertedIds.has(String(power._id))) continue;
      const missing = (measurementsOf.get(String(power.area.shape)) ?? []).filter((key) => power.area.measurements[key] === undefined);
      if (!missing.length) continue;
      counts.secondNumbers++;
      console.log(`Power ${power.name}: NEEDS ${missing.join(' and ')}: edit the power to add it`);
    }

    const verb = apply ? 'converted' : 'to convert';
    console.log(
      `\n${counts.shapes} shape(s), ${counts.units} unit plural(s) and ${counts.powers} power(s) ${verb}` +
        `${counts.secondNumbers ? `; ${counts.secondNumbers} power(s) need a second number` : ''}` +
        `${counts.unknownShapes ? `; ${counts.unknownShapes} shape(s) need measurements` : ''}.`
    );
  } catch (error) {
    console.error('Converting power details failed:', error.message);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
}

convertPowerDetails();
