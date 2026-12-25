import mongoose, { Schema, Model, Types } from 'mongoose';
import { PrimaryAbilityMode, ProficiencyGrant } from '@mod20/types';
import { addProficiencyGrants } from './schemas/proficiencyGrantSchema';
import { abilityScoreIncreaseSchema } from './schemas/abilityScoreIncreaseSchema';
import { FEAT_NAME_MAX_LENGTH, FEAT_NAME_MIN_LENGTH } from '../utils/featInput';
import { MAX_GALLERY_IMAGES } from '../utils/mediaInput';
const setSlug = require('../utils/setSlug');

// Stored shape. Clients send FeatInput (ids) and receive FeatType
// (populated). Every field is checked by parseFeatInput.
interface FeatDocument {
  name: string;
  slug: string;
  category: Types.ObjectId;
  introduction?: string;
  repeatable: boolean;
  abilityScoreIncrease?: {
    abilities: Types.ObjectId[];
    points: number;
    maxPerAbility: number;
    scoreMaximum: number;
  };
  proficiencies: ProficiencyGrant<Types.ObjectId>[];
  prerequisites: {
    minLevel?: number;
    abilityScores?: { abilities: Types.ObjectId[]; mode: PrimaryAbilityMode; minimum: number };
    feats?: Types.ObjectId[];
    feature?: string;
    proficiencies?: Types.ObjectId[];
    text?: string;
  };
  images: Array<{ imageId: string; orderby: number }>;
  system: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const noId = { _id: false };

// What a character needs to take the feat (FeatPrerequisites): every part set
// must hold
const featPrerequisitesSchema = new Schema(
  {
    minLevel: Number,
    abilityScores: new Schema(
      {
        abilities: [{ type: Schema.Types.ObjectId, ref: 'Ability', required: true }],
        mode: { type: String, enum: ['all', 'any'], required: true },
        minimum: { type: Number, required: true }
      },
      noId
    ),
    feats: { type: [{ type: Schema.Types.ObjectId, ref: 'Feat' }], default: undefined },
    feature: { type: String, trim: true },
    // weapon-, armor- or tool-proficiencies items
    proficiencies: { type: [{ type: Schema.Types.ObjectId, ref: 'SystemListItem' }], default: undefined },
    text: { type: String, trim: true }
  },
  noId
);

const featSchema = new Schema<FeatDocument>(
  {
    name: {
      type: String,
      required: [true, 'A feat must have a name'],
      trim: true,
      minlength: [FEAT_NAME_MIN_LENGTH, `A feat name must have at least ${FEAT_NAME_MIN_LENGTH} characters`],
      maxlength: [FEAT_NAME_MAX_LENGTH, `A feat name must have ${FEAT_NAME_MAX_LENGTH} characters or fewer`]
    },
    slug: {
      type: String,
      required: [true, 'A feat must have a slug'],
      lowercase: true
    },
    // feat-categories item (Origin, General, Fighting Style, Epic Boon)
    category: {
      type: Schema.Types.ObjectId,
      ref: 'SystemListItem',
      required: [true, 'A feat must have a category']
    },
    // Rich text HTML: the introduction and benefits not modelled as features
    introduction: {
      type: String,
      trim: true
    },
    // Can be taken more than once (Ability Score Improvement)
    repeatable: {
      type: Boolean,
      default: false
    },
    abilityScoreIncrease: abilityScoreIncreaseSchema,
    prerequisites: {
      type: featPrerequisitesSchema,
      default: () => ({})
    },
    images: {
      type: [
        new Schema({ imageId: { type: String, required: true }, orderby: { type: Number, required: true } }, noId)
      ],
      default: [],
      validate: {
        validator: (images: unknown[]) => images.length <= MAX_GALLERY_IMAGES,
        message: `A feat cannot have more than ${MAX_GALLERY_IMAGES} images`
      }
    },
    system: {
      type: Schema.Types.ObjectId,
      ref: 'System',
      required: true,
      immutable: true
    }
  },
  {
    timestamps: true,
    // minimize: false keeps prerequisites in responses when it's empty ({}):
    // FeatType always has it
    toJSON: { virtuals: true, minimize: false },
    toObject: { virtuals: true }
  }
);

// Slugs are unique within a system: every lookup is by { slug, system }
featSchema.index({ slug: 1, system: 1 }, { unique: true });
// Lists: by name, or one category's by name
featSchema.index({ system: 1, category: 1, name: 1 });
featSchema.index({ system: 1, name: 1 });

// Skill, weapon, armor and tool proficiencies (ProficiencyGrant), checked by parseFeatInput
addProficiencyGrants(featSchema, 'proficiencies');

// The feat's benefits beyond its text (uses, choices, grants)
featSchema.virtual('features', {
  ref: 'Feature',
  localField: '_id',
  foreignField: 'entity',
  match: { entityType: 'Feat' }
});

featSchema.pre('validate', setSlug);
featSchema.pre('findOneAndUpdate', setSlug);

// Populated shape must match FeatType in @mod20/types
featSchema.pre(/^find/, function (this: any, next: () => void) {
  if (this.options.skipPopulation) return next();

  this.populate({
    path: 'category proficiencies.options proficiencies.group prerequisites.proficiencies',
    select: 'name description'
  })
    .populate({
      path: 'abilityScoreIncrease.abilities prerequisites.abilityScores.abilities',
      select: 'name abbr description'
    })
    .populate({ path: 'prerequisites.feats', select: 'name slug', options: { skipPopulation: true } });

  // Features only on a single feat request
  if (this.options.populateFeatures) {
    this.populate({ path: 'features', options: { sort: { order: 1 } } });
  }
  next();
});

const Feat: Model<FeatDocument> = mongoose.model<FeatDocument>('Feat', featSchema);

module.exports = Feat;
