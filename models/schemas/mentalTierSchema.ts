import { Schema } from 'mongoose';

export const mentalTierSchema = new Schema({
  minPercentage: {
    type: Number,
    required: true,
    min: 0,
    max: 100
  },
  maxPercentage: {
    type: Number,
    required: true,
    min: 0,
    max: 100
  },
  condition: {
    type: String,
    required: true
  }
}, { _id: false });
