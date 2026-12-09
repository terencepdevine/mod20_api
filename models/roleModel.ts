import mongoose, { Schema, Model, Types } from 'mongoose';
import { RoleFields } from '@mod20/types';
const setSlug = require('../utils/setSlug');

// Stored shape: shared scalar fields plus ObjectId references.
// Clients send RoleInput (ids) and receive RoleType (populated).
interface RoleDocument extends RoleFields {
  slug: string;
  system: Types.ObjectId;
  primaryAbility: Types.ObjectId | null;
  savingThrows: Types.ObjectId[];
  skills: Types.ObjectId[];
  createdAt: Date;
  updatedAt: Date;
}

const roleSchema = new Schema<RoleDocument>(
  {
    name: {
      type: String,
      required: [true, 'A role must have a name'],
      trim: true,
      maxlength: [40, 'A role name must have less or equal then 40 characters'],
      minlength: [4, 'A role name must have more or equal then 10 characters']
    },
    slug: {
      type: String
    },
    introduction: {
      type: String,
      trim: true,
      maxlength: [500, 'Introduction text must have less than 500 characters']
    },
    primaryAbility: {
      type: Schema.Types.ObjectId,
      ref: 'Ability',
      default: null,
      set: function(v: any) {
        // Convert empty strings to null to prevent casting errors
        return v === '' || v === undefined ? null : v;
      }
    },
    savingThrows: [
      {
        type: Schema.Types.ObjectId,
        ref: 'Ability',
        required: true
      }
    ],
    skills: [
      {
        type: Schema.Types.ObjectId,
        ref: 'Skill',
        required: true
      }
    ],
    hp_dice: {
      type: Number,
      required: true,
      default: 8,
      enum: {
        values: [4, 6, 8, 10, 12],
        message:
          'hp_dice must be one of the following values: 4, 6, 8, 10, or 12'
      }
    },
    system: {
      type: Schema.Types.ObjectId,
      ref: 'System',
      required: true
    },
    images: {
      type: [
        {
          imageId: {
            type: String,
            required: true
          },
          orderby: {
            type: Number,
            required: true
          }
        }
      ],
      default: [],
      validate: {
        validator: function(
          images: Array<{ imageId: string; orderby: number }>
        ) {
          return images.length <= 9;
        },
        message: 'A role cannot have more than 9 images'
      }
    },
    backgroundImageId: String,
    characterSheets: {
      type: [
        {
          name: {
            type: String,
            required: true
          },
          fileId: {
            type: String,
            required: true
          },
          orderby: {
            type: Number,
            required: true,
            default: 0
          }
        }
      ],
      default: []
    },
    createdAt: {
      type: Date,
      default: Date.now
    },
    updatedAt: {
      type: Date,
      default: Date.now
    }
  },
  {
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// Add compound unique index for name + system
roleSchema.index({ name: 1, system: 1 }, { unique: true });

// Virtual populate for features (features are stored in separate collection)
roleSchema.virtual('features', {
  ref: 'Feature',
  localField: '_id',
  foreignField: 'entity',
  match: { entityType: 'Role' }
});

roleSchema.pre('validate', setSlug);
roleSchema.pre('findOneAndUpdate', setSlug);

// Populated shape must match RoleType in @mod20/types
roleSchema.pre(/^find/, function(this: any, next: () => void) {
  if (this.options.skipPopulation) return next();

  this.populate({ path: 'primaryAbility', select: 'name abbr description' })
    .populate({ path: 'savingThrows', select: 'name abbr description' })
    .populate({ path: 'skills', select: 'name description relatedAbility' });

  // Only populate features if explicitly requested (prevents timeout when loading systems list)
  // Features will be populated when directly querying a single role
  if (this.options.populateFeatures) {
    this.populate({
      path: 'features',
      options: { sort: { level: 1, order: 1 } } // Sort by level, then by order
    });
  }
  next();
});

const Role: Model<RoleDocument> = mongoose.model<RoleDocument>('Role', roleSchema);

module.exports = Role;
