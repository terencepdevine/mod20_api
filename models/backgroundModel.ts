import mongoose, { Schema, Model, Types } from 'mongoose';
import { DownloadableFileType, FeatGrant, ProficiencyGrant } from '@mod20/types';
import { addProficiencyGrants } from './schemas/proficiencyGrantSchema';
import { abilityScoreIncreaseSchema } from './schemas/abilityScoreIncreaseSchema';
import { featGrantPopulates, featGrantSchema } from './schemas/featGrantSchema';
import { startingEquipmentItemPath, startingEquipmentSchema } from './schemas/startingEquipmentSchema';
import { BACKGROUND_NAME_MAX_LENGTH, BACKGROUND_NAME_MIN_LENGTH } from '../utils/backgroundInput';
import { MAX_FEAT_GRANTS } from '../utils/featGrants';
import { MAX_GALLERY_IMAGES } from '../utils/mediaInput';
const setSlug = require('../utils/setSlug');

// Stored shape. Clients send BackgroundInput (ids) and receive
// BackgroundType (populated). Every field is checked by parseBackgroundInput.
interface BackgroundDocument {
  name: string;
  slug: string;
  introduction?: string;
  abilityScoreIncrease?: {
    abilities: Types.ObjectId[];
    points: number;
    maxPerAbility: number;
    scoreMaximum: number;
  };
  featGrants: FeatGrant<Types.ObjectId, Types.ObjectId, Types.ObjectId>[];
  proficiencies: ProficiencyGrant<Types.ObjectId>[];
  startingEquipment?: {
    options: Array<{
      _id: Types.ObjectId;
      label: string;
      items: Array<{ item: Types.ObjectId; quantity: number }>;
      money?: { amount: number; currency: Types.ObjectId };
    }>;
    note?: string;
  };
  images: Array<{ imageId: string; orderby: number }>;
  backgroundImageId?: string;
  characterSheets: DownloadableFileType[];
  system: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const noId = { _id: false };

const backgroundSchema = new Schema<BackgroundDocument>(
  {
    name: {
      type: String,
      required: [true, 'A background must have a name'],
      trim: true,
      minlength: [
        BACKGROUND_NAME_MIN_LENGTH,
        `A background name must have at least ${BACKGROUND_NAME_MIN_LENGTH} characters`
      ],
      maxlength: [
        BACKGROUND_NAME_MAX_LENGTH,
        `A background name must have ${BACKGROUND_NAME_MAX_LENGTH} characters or fewer`
      ]
    },
    slug: {
      type: String,
      required: [true, 'A background must have a slug'],
      lowercase: true
    },
    // Rich text HTML
    introduction: {
      type: String,
      trim: true
    },
    // 2024: three listed abilities, 3 points, at most 2 per ability, up to 20
    abilityScoreIncrease: abilityScoreIncreaseSchema,
    // Feats the background grants (FeatGrant; 2024: one Origin feat),
    // checked by parseFeatGrants
    featGrants: {
      type: [featGrantSchema],
      default: [],
      validate: {
        validator: (grants: unknown[]) => grants.length <= MAX_FEAT_GRANTS,
        message: `A background can grant at most ${MAX_FEAT_GRANTS} feats`
      }
    },
    // Options to choose from (StartingEquipment); absent when none
    startingEquipment: startingEquipmentSchema,
    images: {
      type: [
        new Schema({ imageId: { type: String, required: true }, orderby: { type: Number, required: true } }, noId)
      ],
      default: [],
      validate: {
        validator: (images: unknown[]) => images.length <= MAX_GALLERY_IMAGES,
        message: `A background cannot have more than ${MAX_GALLERY_IMAGES} images`
      }
    },
    backgroundImageId: String,
    characterSheets: {
      type: [
        {
          name: { type: String, required: true },
          fileId: { type: String, required: true },
          orderby: { type: Number, required: true, default: 0 }
        }
      ],
      default: []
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
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// Slugs are unique within a system: every lookup is by { slug, system }
backgroundSchema.index({ slug: 1, system: 1 }, { unique: true });
backgroundSchema.index({ system: 1, name: 1 });

// Skill, weapon, armor, tool and language proficiencies (ProficiencyGrant),
// checked by parseBackgroundInput
addProficiencyGrants(backgroundSchema, 'proficiencies');

// A special feature (2014 rules, homebrew), with no level
backgroundSchema.virtual('features', {
  ref: 'Feature',
  localField: '_id',
  foreignField: 'entity',
  match: { entityType: 'Background' }
});

backgroundSchema.pre('validate', setSlug);
backgroundSchema.pre('findOneAndUpdate', setSlug);

// Populated shape must match BackgroundType in @mod20/types
backgroundSchema.pre(/^find/, function (this: any, next: () => void) {
  if (this.options.skipPopulation) return next();

  this.populate({ path: 'abilityScoreIncrease.abilities', select: 'name abbr description' })
    .populate({ path: 'proficiencies.options proficiencies.group', select: 'name description' })
    .populate({
      path: startingEquipmentItemPath('startingEquipment'),
      select: 'name slug type',
      options: { skipPopulation: true }
    });
  for (const options of featGrantPopulates('featGrants')) this.populate(options);

  // Features only on a single background request
  if (this.options.populateFeatures) {
    this.populate({ path: 'features', options: { sort: { order: 1 } } });
  }
  next();
});

const Background: Model<BackgroundDocument> = mongoose.model<BackgroundDocument>('Background', backgroundSchema);

module.exports = Background;
