import { Schema } from 'mongoose';
import { ProficiencyCategory } from '@mod20/types';

// Where each category's options live: the system's skills or languages, or
// its lists
const OPTION_MODELS: Record<ProficiencyCategory, 'Skill' | 'Language' | 'SystemListItem'> = {
  skill: 'Skill',
  weapon: 'SystemListItem',
  armor: 'SystemListItem',
  tool: 'SystemListItem',
  language: 'Language'
};

// A grant (ProficiencyGrant in @mod20/types). Options populate from the model
// for the grant's category; the group is a tool-groups or language-categories
// list item. Full
// validation (options and group from the owner's system, count rules,
// expertise categories) is done by parseProficiencyGrants before saving.
const proficiencyGrantSchema = new Schema(
  {
    category: { type: String, required: true, enum: Object.keys(OPTION_MODELS) },
    type: { type: String, required: true, enum: ['fixed', 'choice'] },
    count: {
      type: Number,
      min: [1, 'A proficiency choice must be of at least 1'],
      validate: { validator: Number.isInteger, message: 'A proficiency choice count must be a whole number' }
    },
    options: {
      type: [
        {
          type: Schema.Types.ObjectId,
          ref: (grant: { category: ProficiencyCategory }) => OPTION_MODELS[grant.category]
        }
      ],
      default: []
    },
    // Tool and language choices only, instead of options: a tool-groups or
    // language-categories list item
    group: { type: Schema.Types.ObjectId, ref: 'SystemListItem' },
    // Skill and tool grants only; stored only as true
    expertise: { type: Boolean }
  },
  { _id: false }
);

/**
 * Adds a list of proficiency grants at `path` of `schema`, defaulting to none.
 */
export const addProficiencyGrants = (schema: Schema, path: string): void => {
  schema.add({ [path]: { type: [proficiencyGrantSchema], default: [] } });
};
