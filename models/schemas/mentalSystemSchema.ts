import { Schema } from 'mongoose';
import { mentalConditionSchema } from './mentalConditionSchema';
import { mentalTierSchema } from './mentalTierSchema';

export const mentalSystemSchema = new Schema({
  enabled: {
    type: Boolean,
    default: false
  },
  statName: {
    type: String,
    trim: true,
    maxlength: 50
  },
  conditions: [mentalConditionSchema],
  tiers: [mentalTierSchema]
}, { _id: false });
