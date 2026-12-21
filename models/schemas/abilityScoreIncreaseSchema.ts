import { Schema } from 'mongoose';

// An AbilityScoreIncrease (@mod20/types), shared by feats and backgrounds.
// Checked by parseAbilityScoreIncrease before saving. Populate
// `<path>.abilities` for the AbilityType responses carry.
export const abilityScoreIncreaseSchema = new Schema(
  {
    // Empty: any ability of the system
    abilities: { type: [{ type: Schema.Types.ObjectId, ref: 'Ability' }], default: [] },
    points: { type: Number, required: true },
    maxPerAbility: { type: Number, required: true },
    scoreMaximum: { type: Number, required: true }
  },
  { _id: false }
);
