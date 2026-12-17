import mongoose, { Schema, Model, Types } from 'mongoose';
import { PrimaryAbilityMode, ProficiencyGrant, RoleFields } from '@mod20/types';
import { addProficiencyGrants } from './schemas/proficiencyGrantSchema';
import { MAX_PRIMARY_ABILITIES, PRIMARY_ABILITY_MODES, ROLE_HIT_DICE } from '../utils/roleInput';
const setSlug = require('../utils/setSlug');

// Stored shape: shared scalar fields plus ObjectId references.
// Clients send RoleInput (ids) and receive RoleType (populated).
interface RoleDocument extends RoleFields {
  slug: string;
  system: Types.ObjectId;
  primaryAbilities: { abilities: Types.ObjectId[]; mode: PrimaryAbilityMode };
  savingThrows: Types.ObjectId[];
  proficiencies: ProficiencyGrant<Types.ObjectId>[];
  createdAt: Date;
  updatedAt: Date;
}

const roleSchema = new Schema<RoleDocument>(
  {
    name: {
      type: String,
      required: [true, 'A role must have a name'],
      trim: true,
      minlength: [2, 'A role name must have at least 2 characters'],
      maxlength: [40, 'A role name must have 40 characters or fewer']
    },
    slug: {
      type: String,
      required: [true, 'A role must have a slug'],
      lowercase: true
    },
    // Rich text HTML, no length limit (like Race)
    introduction: {
      type: String,
      trim: true
    },
    // "Strength or Dexterity" (any) or "Dexterity and Wisdom" (all). Saved
    // roles have 1 to 3 (parseRoleInput); migrated ones without may have none.
    primaryAbilities: {
      type: new Schema(
        {
          abilities: {
            type: [{ type: Schema.Types.ObjectId, ref: 'Ability' }],
            validate: {
              validator: (abilities: Types.ObjectId[]) => abilities.length <= MAX_PRIMARY_ABILITIES,
              message: `A role can have at most ${MAX_PRIMARY_ABILITIES} primary abilities`
            }
          },
          mode: {
            type: String,
            enum: { values: PRIMARY_ABILITY_MODES, message: 'Primary ability mode must be "all" or "any"' },
            default: 'any'
          }
        },
        { _id: false }
      ),
      default: () => ({ abilities: [], mode: 'any' })
    },
    savingThrows: [
      {
        type: Schema.Types.ObjectId,
        ref: 'Ability',
        required: true
      }
    ],
    hitDie: {
      type: Number,
      required: true,
      default: 8,
      enum: {
        values: ROLE_HIT_DICE,
        message: `hitDie must be one of ${ROLE_HIT_DICE.join(', ')}`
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
    }
  },
  {
    // createdAt and updatedAt, kept by Mongoose on create and update
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// Slugs are unique within a system: every lookup is by { slug, system }
roleSchema.index({ slug: 1, system: 1 }, { unique: true });
// Lookups by name, not unique (names that slugify alike clash on the slug)
roleSchema.index({ name: 1, system: 1 });

// Skill, weapon, armor and tool proficiencies (ProficiencyGrant), validated by parseRoleInput
addProficiencyGrants(roleSchema, 'proficiencies');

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

  this.populate({ path: 'primaryAbilities.abilities', select: 'name abbr description' })
    .populate({ path: 'savingThrows', select: 'name abbr description' })
    .populate({ path: 'proficiencies.options', select: 'name description' });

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
