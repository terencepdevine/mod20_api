import { Schema } from 'mongoose';
import { amountAbilityPaths, scalingAmountSchema } from './scalingAmountSchema';

// A FeatGrant (@mod20/types): fixed feats, or a choice of count feats from
// categories (optionally only some feats). Checked by parseFeatGrants.
// Populate `<path>.feats`, `<path>.categories` and `<path>.count.ability`.
export const featGrantSchema = new Schema(
  {
    type: { type: String, required: true, enum: ['fixed', 'choice'] },
    feats: { type: [{ type: Schema.Types.ObjectId, ref: 'Feat' }], default: undefined },
    count: scalingAmountSchema, // choice
    categories: { type: [{ type: Schema.Types.ObjectId, ref: 'SystemListItem' }], default: undefined } // choice
  },
  { _id: false }
);

/**
 * Populate options for the feat grants at path (on a find query): feats as
 * FeatSummary, categories as FeatCategorySummary, count abilities
 */
export const featGrantPopulates = (path: string) => [
  { path: `${path}.feats`, select: 'name slug', options: { skipPopulation: true } },
  { path: `${path}.categories`, select: 'name slug' },
  { path: amountAbilityPaths(`${path}.count`), select: 'name abbr description' }
];
