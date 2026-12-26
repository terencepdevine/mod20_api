import { Schema } from 'mongoose';
import { SCALING_AMOUNT_ROUNDINGS, SCALING_AMOUNT_TYPES } from '../../utils/scalingAmount';

// One part of a ScalingAmount (@mod20/types). Each type uses only its own
// keys; full validation (ability from the owner's system, numeric column of
// the owning role, whole numbers) is done by parseScalingAmount before saving.
const partFields = {
  type: { type: String, required: true, enum: SCALING_AMOUNT_TYPES },
  value: Number, // fixed
  ability: { type: Schema.Types.ObjectId, ref: 'Ability' }, // abilityModifier
  minimum: Number, // abilityModifier
  column: Schema.Types.ObjectId, // column: a RoleColumn _id of the owning role
  multiplier: Number, // level
  divisor: Number, // level
  rounding: { type: String, enum: SCALING_AMOUNT_ROUNDINGS } // level, stored only as up
};

const scalingAmountPartSchema = new Schema(partFields, { _id: false });

// A ScalingAmount: a part, plus one more part. Populate `<path>.ability` and
// `<path>.plus.ability` (amountAbilityPaths) for the AbilityType responses carry.
export const scalingAmountSchema = new Schema({ ...partFields, plus: scalingAmountPartSchema }, { _id: false });

/** The ability paths to populate for the amounts at each path ("uses.amount") */
export const amountAbilityPaths = (...paths: string[]): string =>
  paths.flatMap((path) => [`${path}.ability`, `${path}.plus.ability`]).join(' ');
