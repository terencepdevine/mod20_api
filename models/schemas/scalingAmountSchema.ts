import { Schema } from 'mongoose';
import { SCALING_AMOUNT_TYPES } from '../../utils/scalingAmount';

// A ScalingAmount (@mod20/types). Each type uses only its own keys; full
// validation (ability from the owner's system, column from the owning role,
// whole numbers) is done by parseScalingAmount before saving. Populate
// `<path>.ability` for the AbilityType responses carry.
export const scalingAmountSchema = new Schema(
  {
    type: { type: String, required: true, enum: SCALING_AMOUNT_TYPES },
    value: Number, // fixed
    ability: { type: Schema.Types.ObjectId, ref: 'Ability' }, // abilityModifier
    minimum: Number, // abilityModifier
    column: Schema.Types.ObjectId, // column: a RoleColumn _id of the owning role
    multiplier: Number // level
  },
  { _id: false }
);
