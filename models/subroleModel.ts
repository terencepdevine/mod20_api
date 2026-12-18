import mongoose, { Schema, Model, Types } from 'mongoose';
import { ProficiencyGrant, SubroleFields } from '@mod20/types';
import { addProficiencyGrants } from './schemas/proficiencyGrantSchema';
import { MAX_GALLERY_IMAGES } from '../utils/mediaInput';

const setSlug = require('../utils/setSlug');

// Stored shape: shared scalar fields plus ObjectId references.
// Clients send SubroleInput and receive SubroleType (populated).
interface SubroleDocument extends SubroleFields {
  slug: string;
  role: Types.ObjectId;
  system: Types.ObjectId;
  proficiencies: ProficiencyGrant<Types.ObjectId>[];
  createdAt: Date;
  updatedAt: Date;
}

const subroleSchema = new Schema<SubroleDocument>(
  {
    name: {
      type: String,
      required: [true, 'A subrole must have a name'],
      trim: true,
      minlength: [2, 'A subrole name must have at least 2 characters'],
      maxlength: [40, 'A subrole name must have 40 characters or fewer']
    },
    slug: {
      type: String,
      required: [true, 'A subrole must have a slug'],
      lowercase: true
    },
    // Rich text HTML
    introduction: String,
    // The role it belongs to, set on create from the URL
    role: {
      type: Schema.Types.ObjectId,
      ref: 'Role',
      required: true,
      immutable: true
    },
    system: {
      type: Schema.Types.ObjectId,
      ref: 'System',
      required: true,
      immutable: true
    },
    images: {
      type: [
        {
          imageId: { type: String, required: true },
          orderby: { type: Number, required: true }
        }
      ],
      default: [],
      validate: {
        validator: (images: unknown[]) => images.length <= MAX_GALLERY_IMAGES,
        message: `A subrole cannot have more than ${MAX_GALLERY_IMAGES} images`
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
    }
  },
  {
    // createdAt and updatedAt, kept by Mongoose on create and update
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// Slugs are unique within a role: every lookup is by { role, slug }
subroleSchema.index({ role: 1, slug: 1 }, { unique: true });
// Cascade deletes when a system is removed
subroleSchema.index({ system: 1 });

// Skill, weapon, armor and tool proficiencies (ProficiencyGrant), validated by parseSubroleInput
addProficiencyGrants(subroleSchema, 'proficiencies');

// Level-gated features (stored in the features collection)
subroleSchema.virtual('features', {
  ref: 'Feature',
  localField: '_id',
  foreignField: 'entity',
  match: { entityType: 'Subrole' }
});

subroleSchema.pre('validate', setSlug);
subroleSchema.pre('findOneAndUpdate', setSlug);

// Populated shape must match SubroleType in @mod20/types
subroleSchema.pre(/^find/, function (this: any, next: () => void) {
  if (this.options.skipPopulation) return next();

  // The parent role summary: its columns (column amounts of features) and the
  // level the subrole is chosen at
  this.populate({ path: 'role', select: 'name slug subroleLevel columns', options: { skipPopulation: true } })
    .populate({ path: 'proficiencies.options proficiencies.group', select: 'name description' });

  // Features only for a single subrole (populateFeatures), as for roles
  if (this.options.populateFeatures) {
    this.populate({ path: 'features', options: { sort: { level: 1, order: 1 } } });
  }
  next();
});

const Subrole: Model<SubroleDocument> = mongoose.model<SubroleDocument>('Subrole', subroleSchema);

module.exports = Subrole;
