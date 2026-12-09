import mongoose, { Schema, Model, Types } from 'mongoose';

// Stored shape: relatedAbility and system are ObjectId references.
// Clients send SkillInput (ids) and receive SkillType (populated).
interface SkillDocument {
  name: string;
  description?: string;
  relatedAbility?: Types.ObjectId | null;
  system: Types.ObjectId;
}

const skillSchema = new Schema<SkillDocument>({
  name: { type: String, required: true },
  description: { type: String },
  relatedAbility: { type: Schema.Types.ObjectId, ref: 'Ability' },
  system: { type: Schema.Types.ObjectId, ref: 'System', required: true }
}, {
  // Responses carry `id` (SkillType), like every other model
  toJSON: { virtuals: true },
  toObject: { virtuals: true }
});

// Populated shape must match SkillType in @mod20/types
skillSchema.pre(/^find/, function(this: any, next: () => void) {
  if (this.options.skipPopulation) return next();

  this.populate({
    path: 'relatedAbility',
    select: 'name'
  });
  next();
});

const Skill: Model<SkillDocument> = mongoose.model<SkillDocument>('Skill', skillSchema);

module.exports = Skill;
