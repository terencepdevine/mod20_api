import mongoose, { Schema, Document, Model } from 'mongoose';

const setSlug = require('../utils/setSlug');

interface LanguageDocument extends Document {
  name: string;
  slug: string;
  description?: string;
  system: mongoose.Types.ObjectId;
  order?: number;
  category?: mongoose.Types.ObjectId;
  createdAt?: Date;
  updatedAt?: Date;
}

const languageSchema = new Schema<LanguageDocument>({
  name: {
    type: String,
    required: [true, 'A language must have a name'],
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
  // A language-categories list item of the system (Standard, Rare), checked
  // by parseLanguageCategory before saving
  category: {
    type: Schema.Types.ObjectId,
    ref: 'SystemListItem'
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
languageSchema.index({ slug: 1, system: 1 }, { unique: true });
// A system's languages in order then by name (lists, search); not unique
languageSchema.index({ system: 1, order: 1, name: 1 });

// Add slug generation middleware
languageSchema.pre('validate', setSlug);
languageSchema.pre('findOneAndUpdate', setSlug);
// Renames in a whole-list save (replaceSystemCollection)
languageSchema.pre('updateOne', setSlug);

const Language: Model<LanguageDocument> = mongoose.model<LanguageDocument>('Language', languageSchema);

module.exports = Language;
