import mongoose, { Schema } from 'mongoose';
import { SystemType } from '@mod20/types/src/SystemType';
import { mentalSystemSchema } from './schemas';
const setSlug = require('../utils/setSlug');

// Mongoose document type extends SystemType but with Date instead of string for timestamps
interface SystemDocument extends Omit<SystemType, 'createdAt' | 'updatedAt'> {
  createdAt: Date;
  updatedAt: Date;
}

// SystemIntroduction subdocument schema
const systemIntroductionSchema = new Schema({
  excerpt: String,
  introduction: String,
  featuredImageId: String,
  thumbnailImageId: String
}, { _id: false });

// SystemGameplay subdocument schema
const systemGameplaySchema = new Schema({
  maxLevel: {
    type: Number,
    default: 20,
    min: [1, 'Max level must be at least 1'],
    max: [100, 'Max level must be 100 or less']
  },
  abilities: [{
    type: Schema.Types.ObjectId,
    ref: 'Ability'
  }],
  skills: [{
    type: Schema.Types.ObjectId,
    ref: 'Skill'
  }],
  languages: [{
    type: Schema.Types.ObjectId,
    ref: 'Language'
  }],
  mentalSystem: {
    type: mentalSystemSchema,
    default: () => ({ enabled: false })
  }
}, { _id: false });

// What a system calls one kind of entity (SystemEntityLabel)
const entityLabelSchema = new Schema({
  singular: { type: String, trim: true, maxlength: [30, 'A label must have 30 characters or fewer'] },
  plural: { type: String, trim: true, maxlength: [30, 'A label must have 30 characters or fewer'] }
}, { _id: false });

// SystemGuide subdocument schema (placeholder for future content)
const systemGuideSchema = new Schema({
  // TODO: Add GM-facing content fields
}, { _id: false });

const systemSchema = new Schema<SystemDocument>(
  {
    name: {
      type: String,
      required: [true, 'A System must have a name'],
      unique: true,
      trim: true,
      minlength: 4,
      maxlength: 40
    },
    slug: {
      type: String
    },
    isNew: {
      type: Boolean,
      default: true
    },
    backgroundImageId: {
      type: String,
      required: false
    },
    // Display names (SystemLabels). Only labels the system sets are stored;
    // the client falls back to its defaults. Normalised by parseSystemLabels.
    labels: {
      type: new Schema(
        { race: { type: entityLabelSchema } },
        { _id: false }
      )
    },

    // Required nested sections
    introduction: {
      type: systemIntroductionSchema,
      default: () => ({})
    },
    character: {
      type: Schema.Types.ObjectId,
      ref: 'SystemCharacter',
      required: false // Will be created in pre-save hook
    },
    gameplay: {
      type: systemGameplaySchema,
      default: () => ({ mentalSystem: { enabled: false } })
    },
    guide: {
      type: systemGuideSchema,
      default: () => ({})
    },

    // Required timestamps
    createdAt: {
      type: Date,
      required: true,
      default: Date.now
    },
    updatedAt: {
      type: Date,
      required: true,
      default: Date.now
    }
  },
  {
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

systemSchema.pre('validate', setSlug);
systemSchema.pre('findOneAndUpdate', setSlug);

systemSchema.pre('save', async function(this: SystemType, next: () => void) {
  if (this.isNew && !this.character) {
    try {
      const SystemCharacter = mongoose.model('SystemCharacter');
      const newSystemCharacter = await SystemCharacter.create({
        name: `${this.name} System Character`
      });
      this.character = newSystemCharacter._id;
    } catch (err) {
      throw err;
    }
  }
  next();
});

systemSchema.pre(/^find/, function(this: any, next: () => void) {
  if (this.options.skipPopulation) return next();

  this.populate({
    path: 'character',
    select: '-__v'
  }).populate({
    path: 'gameplay.abilities',
    select: 'name description abbr order',
    options: { sort: { order: 1 } }
  }).populate({
    path: 'gameplay.skills',
    select: 'name description'
  }).populate({
    path: 'gameplay.languages',
    select: 'name description order',
    options: { sort: { order: 1 } }
  });
  next();
});

const System = mongoose.model<SystemDocument>(
  'System',
  systemSchema
);

module.exports = System;
