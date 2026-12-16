import mongoose, { Schema, Model, Types } from 'mongoose';

// Stored shape of AbilityType in @mod20/types. Abilities are saved as a whole
// list per system (controllers/abilityController); order is the list position.
interface AbilityDocument {
  name: string;
  abbr?: string;
  description?: string;
  system: Types.ObjectId;
  order: number;
}

const abilitySchema = new Schema<AbilityDocument>({
  name: { type: String, required: true, trim: true },
  abbr: { type: String, trim: true },
  description: { type: String },
  system: { type: Schema.Types.ObjectId, ref: 'System', required: true },
  order: { type: Number, default: 0 }
}, {
  // Responses carry `id`, like every other model
  toJSON: { virtuals: true },
  toObject: { virtuals: true }
});

abilitySchema.index({ system: 1, order: 1 });

const Ability: Model<AbilityDocument> = mongoose.model<AbilityDocument>('Ability', abilitySchema);

module.exports = Ability;
