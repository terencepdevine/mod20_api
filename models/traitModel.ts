import mongoose, { Schema, Model, Types } from 'mongoose';
import { TraitInput } from '@mod20/types';

const setSlug = require('../utils/setSlug');

// Stored shape. Clients send TraitInput and receive TraitType.
interface TraitDocument extends TraitInput {
  slug: string;
  system: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const traitSchema = new Schema<TraitDocument>({
  name: { 
    type: String, 
    required: [true, 'A trait must have a name'],
    trim: true,
    minlength: 2,
    maxlength: 40
  },
  slug: {
    type: String,
    lowercase: true
  },
  description: { 
    type: String,
    trim: true 
  },
  system: { 
    type: Schema.Types.ObjectId, 
    ref: 'System', 
    required: true 
  },
  order: { 
    type: Number, 
    default: 0 
  },
  createdAt: {
    type: Date,
    default: Date.now
  },
  updatedAt: {
    type: Date,
    default: Date.now
  }
}, {
  toJSON: { virtuals: true },
  toObject: { virtuals: true }
});

// Add compound unique index for slug + system (slugs must be unique within a system)
traitSchema.index({ slug: 1, system: 1 }, { unique: true });
// A system's traits in order then by name (lists, search); not unique
traitSchema.index({ system: 1, order: 1, name: 1 });

// Add slug generation middleware
traitSchema.pre('validate', setSlug);
traitSchema.pre('findOneAndUpdate', setSlug);

const Trait: Model<TraitDocument> = mongoose.model<TraitDocument>('Trait', traitSchema);

module.exports = Trait;