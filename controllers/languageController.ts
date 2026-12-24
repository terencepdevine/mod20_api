import { Types } from 'mongoose';
import { systemScopedHandlers } from './systemScopedFactory';
import { parseLanguageCategory } from '../utils/languageInput';
import { LANGUAGE_REFERENCES } from '../utils/systemListRefs';

const Language = require('../models/languageModel');
const System = require('../models/systemModel');

// Mounted at /systems/:systemSlug/languages
const handlers = systemScopedHandlers<{ system: Types.ObjectId }>(Language, {
  name: 'language',
  fields: ['name', 'description', 'order', 'category'],
  richText: ['description'],
  // The category is one of the system's language categories; empty removes it
  parseFields: async ({ category, ...fields }, systemId) => {
    if (category === undefined) return fields;
    const id = await parseLanguageCategory(category, systemId, 'Language');
    return id ? { ...fields, category: id } : { ...fields, $unset: { category: '' } };
  },
  // A language granted by anything, or in the starting languages, stays
  references: LANGUAGE_REFERENCES,
  // The system lists its languages in gameplay.languages: a new one joins
  // it, or the next save of the system form would drop it
  onCreate: async (language, session) => {
    await System.updateOne(
      { _id: language.system },
      { $addToSet: { 'gameplay.languages': language._id } },
      { session }
    );
  },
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
