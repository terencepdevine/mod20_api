import { Schema } from 'mongoose';
import { amountAbilityPaths, scalingAmountSchema } from './scalingAmountSchema';

const recharge = { type: Schema.Types.ObjectId, ref: 'SystemListItem', required: true };

// How often something can be used (FeatureUses): an amount restored by a
// recharge (an item of the system's recharges list), and some uses restored
// by another recharge. Checked by parseFeatureUses before saving; populate
// with featureUsesPopulates.
export const featureUsesSchema = new Schema(
  {
    amount: { type: scalingAmountSchema, required: true },
    recharge,
    partialRegain: new Schema({ recharge, amount: { type: scalingAmountSchema, required: true } }, { _id: false })
  },
  { _id: false }
);

/** What uses at path populate: their amounts' abilities and their recharges ({ id, name, slug }) */
export const featureUsesPopulates = (path: string) => [
  { path: amountAbilityPaths(`${path}.amount`, `${path}.partialRegain.amount`), select: 'name abbr description' },
  { path: `${path}.recharge ${path}.partialRegain.recharge`, select: 'name slug', options: { skipPopulation: true } }
];

/** The recharge paths of uses at path, for in-use checks */
export const featureUsesRechargePaths = (path: string): string[] => [`${path}.recharge`, `${path}.partialRegain.recharge`];
