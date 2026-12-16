import mongoose, { Schema, Model, Types } from 'mongoose';

// Stored shape: relatedAbility and system are ObjectId references. Skills are
// saved as a whole list per system (controllers/skillController); order is the
// list position. Clients send SkillInput (ids) and receive SkillType (populated).
interface SkillDocument {
  name: string;
  description?: string;
  relatedAbility?: Types.ObjectId | null;
  system: Types.ObjectId;
  order: number;
}

const skillSchema = new Schema<SkillDocument>({
  name: { type: String, required: true, trim: true },
  description: { type: String },
  relatedAbility: { type: Schema.Types.ObjectId, ref: 'Ability' },
  system: { type: Schema.Types.ObjectId, ref: 'System', required: true },
  order: { type: Number, default: 0 }
}, {
  // Responses carry `id` (SkillType), like every other model
  toJSON: { virtuals: true },
  toObject: { virtuals: true }
});

skillSchema.index({ system: 1, order: 1 });

// Populated shape must match SkillType in @mod20/types
skillSchema.pre(/^find/, function(this: any, next: () => void) {
  if (this.options.skipPopulation) return next();

  this.populate({
    path: 'relatedAbility',
    select: 'name abbr'
  });
  next();
});

const Skill: Model<SkillDocument> = mongoose.model<SkillDocument>('Skill', skillSchema);

module.exports = Skill;
