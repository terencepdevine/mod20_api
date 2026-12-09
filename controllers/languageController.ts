import { Types } from 'mongoose';
import { systemScopedHandlers } from './systemScopedFactory';

const Language = require('../models/languageModel');
const System = require('../models/systemModel');

// Mounted at /systems/:systemSlug/languages
const handlers = systemScopedHandlers<{ system: Types.ObjectId }>(Language, {
  name: 'language',
  fields: ['name', 'description', 'order'],
  // The system lists its languages in gameplay.languages
  onDelete: async (language) => {
    await System.updateOne(
      { _id: language.system },
      { $pull: { 'gameplay.languages': language._id } }
    );
  }
});

exports.getAllLanguages = handlers.getAll;
exports.getLanguage = handlers.getOne;
exports.createLanguage = handlers.createOne;
exports.updateLanguage = handlers.updateOne;
exports.deleteLanguage = handlers.deleteOne;
