import { Schema } from 'mongoose';

export const mentalConditionSchema = new Schema({
  id: String,
  name: String,
  slug: String,
  description: String,
  severity: Number,
  minPercentage: Number,
  maxPercentage: Number,
  system: String,
  createdAt: {
    type: Date,
    default: Date.now
  },
  updatedAt: {
    type: Date,
    default: Date.now
  }
}, { _id: false });
