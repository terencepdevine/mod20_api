import { systemScopedHandlers } from './systemScopedFactory';

const Trait = require('../models/traitModel');
const Race = require('../models/raceModel');

// Mounted at /systems/:systemSlug/traits
const handlers = systemScopedHandlers(Trait, {
  name: 'trait',
  fields: ['name', 'description', 'order'],
  richText: ['description'],
  // Races link traits (traits[].trait) and subraces may hide them (hiddenParentTraits)
  onDelete: async (trait) => {
    await Race.updateMany(
      { $or: [{ 'traits.trait': trait._id }, { hiddenParentTraits: trait._id }] },
      { $pull: { traits: { trait: trait._id }, hiddenParentTraits: trait._id } }
    );
  }
});

exports.getAllTraits = handlers.getAll;
exports.getTrait = handlers.getOne;
exports.createTrait = handlers.createOne;
exports.updateTrait = handlers.updateOne;
exports.deleteTrait = handlers.deleteOne;
