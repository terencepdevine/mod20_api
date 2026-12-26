import { Schema } from 'mongoose';
import { amountAbilityPaths, scalingAmountSchema } from './scalingAmountSchema';
import { addProficiencyGrants } from './proficiencyGrantSchema';
import { featGrantPopulates, featGrantSchema } from './featGrantSchema';
import { powerGrantPopulates, powerGrantSchema } from './powerGrantSchema';
import { CHOICE_NAME_MAX_LENGTH, MAX_CHOICE_OPTIONS, PREREQUISITE_MAX_LENGTH } from '../../utils/featureInput';

/**
 * Choices and uses, shared by features and race traits (FeatureChoice and
 * FeatureUses in @mod20/types). Choices and options keep their _id, sent as
 * `id`, so a character can record its pick. parseFeatureChoices and
 * parseFeatureUses check everything before saving.
 */

const virtualIds = { toJSON: { virtuals: true }, toObject: { virtuals: true } };

// An option, with what picking it grants
const featureChoiceOptionSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: CHOICE_NAME_MAX_LENGTH },
    description: { type: String, trim: true },
    minLevel: { type: Number, min: 1 },
    prerequisite: { type: String, trim: true, maxlength: PREREQUISITE_MAX_LENGTH },
    featGrants: { type: [featGrantSchema], default: [] },
    powerGrants: { type: [powerGrantSchema], default: [] }
  },
  virtualIds
);
addProficiencyGrants(featureChoiceOptionSchema, 'proficiencies');

export const featureChoiceSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: CHOICE_NAME_MAX_LENGTH },
    count: { type: scalingAmountSchema, required: true },
    options: {
      type: [featureChoiceOptionSchema],
      validate: {
        validator: (options: unknown[]) => options.length >= 1 && options.length <= MAX_CHOICE_OPTIONS,
        message: `A choice needs 1 to ${MAX_CHOICE_OPTIONS} options`
      }
    }
  },
  virtualIds
);

/** What a list of choices at path populates: counts, and each option's grants */
export const featureChoicePopulates = (path: string) => [
  { path: amountAbilityPaths(`${path}.count`), select: 'name abbr description' },
  { path: `${path}.options.proficiencies.options ${path}.options.proficiencies.group`, select: 'name description', options: { skipPopulation: true } },
  ...featGrantPopulates(`${path}.options.featGrants`),
  ...powerGrantPopulates(`${path}.options.powerGrants`)
];

