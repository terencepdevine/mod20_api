import mongoose, { Schema, Model, Types } from 'mongoose';
import { PrimaryAbilityMode, ProficiencyGrant, RoleColumnFormat, RoleFields } from '@mod20/types';
import { addProficiencyGrants } from './schemas/proficiencyGrantSchema';
import { startingEquipmentItemPath, startingEquipmentSchema } from './schemas/startingEquipmentSchema';
import { castingPopulates, castingSchema } from './schemas/castingSchema';
import { DEFAULT_SUBROLE_LEVEL, MAX_PRIMARY_ABILITIES, PRIMARY_ABILITY_MODES, ROLE_HIT_DICE } from '../utils/roleInput';
import { MAX_ROLE_COLUMNS, ROLE_COLUMN_FORMATS, ROLE_COLUMN_NAME_MAX_LENGTH } from '../utils/roleColumns';
const setSlug = require('../utils/setSlug');

// Stored shape: shared scalar fields plus ObjectId references.
// Clients send RoleInput (ids) and receive RoleType (populated).
interface RoleDocument extends RoleFields {
  slug: string;
  system: Types.ObjectId;
  primaryAbilities: { abilities: Types.ObjectId[]; mode: PrimaryAbilityMode };
  savingThrows: Types.ObjectId[];
  proficiencies: ProficiencyGrant<Types.ObjectId>[];
  columns: Array<{ _id: Types.ObjectId; name: string; format: RoleColumnFormat; values: string[] }>;
  multiclass: {
    prerequisites?: { abilities: Types.ObjectId[]; mode: PrimaryAbilityMode };
    proficiencies: ProficiencyGrant<Types.ObjectId>[];
  };
  subroleLevel: number;
  startingEquipment?: {
    options: Array<{
      _id: Types.ObjectId;
      label: string;
      items: Array<{ item: Types.ObjectId; quantity: number }>;
      money?: { amount: number; currency: Types.ObjectId };
    }>;
    note?: string;
  };
  // PowerCasting, ids as stored
  casting: Array<{ powerSystem: Types.ObjectId; [field: string]: unknown }>;
  createdAt: Date;
  updatedAt: Date;
}

// 1 to 3 abilities and how they combine (RolePrimaryAbilities): a role's
// primary abilities and its multiclass prerequisites. Checked by parseRoleInput.
const roleAbilitiesSchema = new Schema(
  {
    abilities: {
      type: [{ type: Schema.Types.ObjectId, ref: 'Ability' }],
      validate: {
        validator: (abilities: Types.ObjectId[]) => abilities.length <= MAX_PRIMARY_ABILITIES,
        message: `A role can list at most ${MAX_PRIMARY_ABILITIES} abilities`
      }
    },
    mode: {
      type: String,
      enum: { values: PRIMARY_ABILITY_MODES, message: 'Ability mode must be "all" or "any"' },
      default: 'any'
    }
  },
  { _id: false }
);

// What taking the role as a multiclass needs and gives (RoleMulticlass). No
// prerequisites means the role's primary abilities.
const roleMulticlassSchema = new Schema({ prerequisites: roleAbilitiesSchema }, { _id: false });
addProficiencyGrants(roleMulticlassSchema, 'proficiencies');

// A class table column (RoleColumn in @mod20/types). Keeps its _id, sent as
// `id`, so other things can point at a column across edits. Values (one per
// level of the system's max level) are checked by parseRoleColumns and fitted
// to a new max level by fitRoleColumns.
const roleColumnSchema = new Schema(
  {
    name: {
      type: String,
      required: [true, 'A column needs a name'],
      trim: true,
      maxlength: [ROLE_COLUMN_NAME_MAX_LENGTH, `A column name must have ${ROLE_COLUMN_NAME_MAX_LENGTH} characters or fewer`]
    },
    format: {
      type: String,
      required: true,
      enum: { values: ROLE_COLUMN_FORMATS, message: 'Unknown column format: {VALUE}' }
    },
    values: { type: [String], default: [] }
  },
  {
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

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
      type: roleAbilitiesSchema,
      default: () => ({ abilities: [], mode: 'any' })
    },
    // Multiclass prerequisites and proficiencies (RoleMulticlass)
    multiclass: {
      type: roleMulticlassSchema,
      default: () => ({})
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
    // The level the subrole is chosen at, 1 to the system's max level
    // (checked by parseRoleInput; lowering a max level below it is refused)
    subroleLevel: {
      type: Number,
      required: true,
      default: DEFAULT_SUBROLE_LEVEL,
      min: [1, 'The subrole level must be at least 1'],
      validate: { validator: Number.isInteger, message: 'The subrole level must be a whole number' }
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
    // Class table columns in display order (Rages, Sneak Attack)
    columns: {
      type: [roleColumnSchema],
      default: [],
      validate: {
        validator: (columns: unknown[]) => columns.length <= MAX_ROLE_COLUMNS,
        message: `A role can have at most ${MAX_ROLE_COLUMNS} columns`
      }
    },
    // Options to choose from (StartingEquipment); absent when none
    startingEquipment: startingEquipmentSchema,
    // How the role casts (PowerCasting), one entry per power system, checked
    // by parseCasting
    casting: { type: [castingSchema], default: [] },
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
// A system's roles by name (lists, search); not unique (names that slugify
// alike clash on the slug)
roleSchema.index({ system: 1, name: 1 });

// Skill, weapon, armor and tool proficiencies (ProficiencyGrant), validated by parseRoleInput
addProficiencyGrants(roleSchema, 'proficiencies');

// Virtual populate for features (features are stored in separate collection)
roleSchema.virtual('features', {
  ref: 'Feature',
  localField: '_id',
  foreignField: 'entity',
  match: { entityType: 'Role' }
});

// The role's subroles (SubroleSummary), sorted by name. role is selected so
// the virtual can match them; the summaries skip their own population.
roleSchema.virtual('subroles', {
  ref: 'Subrole',
  localField: '_id',
  foreignField: 'role'
});

roleSchema.pre('validate', setSlug);
roleSchema.pre('findOneAndUpdate', setSlug);

// Populated shape must match RoleType in @mod20/types
roleSchema.pre(/^find/, function(this: any, next: () => void) {
  if (this.options.skipPopulation) return next();

  this.populate({
    path: 'primaryAbilities.abilities savingThrows multiclass.prerequisites.abilities',
    select: 'name abbr description'
  }).populate({
    path: 'proficiencies.options proficiencies.group multiclass.proficiencies.options multiclass.proficiencies.group',
    select: 'name description'
  }).populate({
    path: startingEquipmentItemPath('startingEquipment'),
    select: 'name slug type',
    options: { skipPopulation: true }
  }).populate({
    path: 'subroles',
    select: 'name slug introduction role',
    options: { sort: { name: 1 }, skipPopulation: true }
  });
  for (const options of castingPopulates('casting')) this.populate(options);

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
