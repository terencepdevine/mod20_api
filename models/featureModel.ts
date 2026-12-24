import mongoose, { Schema, Types } from 'mongoose';
import {
  FeatureEntityType,
  FeatureType,
  ProficiencyGrant,
  ScalingAmount,
  TraitRecharge,
  WeaponKind
} from '@mod20/types';
import { addProficiencyGrants } from './schemas/proficiencyGrantSchema';
import { scalingAmountSchema } from './schemas/scalingAmountSchema';
import { featGrantPopulates, featGrantSchema } from './schemas/featGrantSchema';
import { MAX_FEAT_GRANTS } from '../utils/featGrants';
import { powerGrantPopulates, powerGrantSchema } from './schemas/powerGrantSchema';
import { MAX_POWER_GRANTS, StoredPowerGrant } from '../utils/powerGrants';
import {
  CHOICE_NAME_MAX_LENGTH,
  MAX_CHOICE_OPTIONS,
  MAX_FEATURE_CHOICES,
  PREREQUISITE_MAX_LENGTH,
  RECHARGES
} from '../utils/featureInput';

const FEATURE_ENTITY_TYPES: FeatureEntityType[] = ['Role', 'Subrole', 'Race', 'Feat', 'Background'];
// Owners whose features are gained at a level
const LEVELLED_ENTITY_TYPES: FeatureEntityType[] = ['Role', 'Subrole'];

/**
 * A feature granted by an entity (a role's level-gated features, a race's traits, ...).
 *
 * The shared FeatureType describes the JSON shape (ids serialised as strings).
 * In the database the references are ObjectIds.
 */
export interface FeatureDocument
  extends Omit<
    FeatureType,
    | 'id'
    | 'entity'
    | 'system'
    | 'uses'
    | 'proficiencies'
    | 'improves'
    | 'choices'
    | 'weaponMastery'
    | 'featGrants'
    | 'powerGrants'
    | 'createdAt'
    | 'updatedAt'
  > {
  entity: Types.ObjectId;
  system: Types.ObjectId;
  uses?: {
    amount: ScalingAmount<Types.ObjectId>;
    recharge: TraitRecharge;
    shortRestRegain?: ScalingAmount<Types.ObjectId>;
  };
  proficiencies: ProficiencyGrant<Types.ObjectId>[];
  improves?: Types.ObjectId;
  choices: Array<{
    _id: Types.ObjectId;
    name: string;
    count: ScalingAmount<Types.ObjectId>;
    options: Array<{ _id: Types.ObjectId; name: string; description?: string; minLevel?: number; prerequisite?: string }>;
  }>;
  weaponMastery?: {
    count: ScalingAmount<Types.ObjectId>;
    categories: Types.ObjectId[];
    kind?: WeaponKind;
  };
  featGrants: Array<{
    type: 'fixed' | 'choice';
    feats?: Types.ObjectId[];
    count?: ScalingAmount<Types.ObjectId>;
    categories?: Types.ObjectId[];
  }>;
  powerGrants: StoredPowerGrant[];
}

// Choices a feature offers (FeatureChoice in @mod20/types). Choices and
// options keep their _id, sent as `id`, so a character can record its pick.
// parseFeatureInput checks names, counts and levels.
const virtualIds = { toJSON: { virtuals: true }, toObject: { virtuals: true } };
const featureChoiceOptionSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: CHOICE_NAME_MAX_LENGTH },
    description: { type: String, trim: true },
    minLevel: { type: Number, min: 1 },
    prerequisite: { type: String, trim: true, maxlength: PREREQUISITE_MAX_LENGTH }
  },
  virtualIds
);
const featureChoiceSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: CHOICE_NAME_MAX_LENGTH },
    count: { type: scalingAmountSchema, required: true },
    options: {
      type: [featureChoiceOptionSchema],
      validate: {
        validator: (options: unknown[]) => options.length >= 1 && options.length <= MAX_CHOICE_OPTIONS,
        message: `A choice needs 1 to ${MAX_CHOICE_OPTIONS} options`
      }
    }
  },
  virtualIds
);

// How often a feature can be used (FeatureUses in @mod20/types), checked by
// parseFeatureInput: amounts from the owner's system and columns
const featureUsesSchema = new Schema(
  {
    amount: { type: scalingAmountSchema, required: true },
    recharge: { type: String, required: true, enum: RECHARGES },
    shortRestRegain: scalingAmountSchema
  },
  { _id: false }
);

// Weapon Mastery a feature grants (FeatureWeaponMastery), checked by
// parseFeatureWeaponMastery: a count, weapon categories, and optionally a kind
const featureWeaponMasterySchema = new Schema(
  {
    count: { type: scalingAmountSchema, required: true },
    categories: [{ type: Schema.Types.ObjectId, ref: 'SystemListItem', required: true }],
    kind: { type: String, enum: ['melee', 'ranged'] }
  },
  { _id: false }
);

const featureSchema = new Schema<FeatureDocument>(
  {
    name: {
      type: String,
      required: [true, 'Feature name is required'],
      trim: true,
      maxlength: [80, 'A feature name must have 80 characters or fewer']
    },
    description: {
      type: String,
      trim: true
    },
    level: {
      type: Number,
      min: [1, 'Feature level must be at least 1'],
      validate: {
        validator: Number.isInteger,
        message: 'Feature level must be a whole number'
      },
      // Role and subrole features are gained at a level. Race traits etc. have no level.
      required: [
        function(this: FeatureDocument) {
          return LEVELLED_ENTITY_TYPES.includes(this.entityType);
        },
        'Role features must have a level'
      ]
    },
    entity: {
      type: Schema.Types.ObjectId,
      required: [true, 'Entity reference is required'],
      refPath: 'entityType'
    },
    entityType: {
      type: String,
      required: [true, 'Entity type is required'],
      enum: FEATURE_ENTITY_TYPES
    },
    system: {
      type: Schema.Types.ObjectId,
      ref: 'System',
      required: [true, 'System reference is required']
    },
    order: {
      type: Number,
      default: 0
    },
    uses: featureUsesSchema,
    // An earlier feature of the same owner, at a lower level (checked by the
    // feature controller). Cleared when that feature is deleted.
    improves: {
      type: Schema.Types.ObjectId,
      ref: 'Feature'
    },
    // Whether the name appears in the class table's Features column
    showInTable: {
      type: Boolean,
      default: true
    },
    choices: {
      type: [featureChoiceSchema],
      default: [],
      validate: {
        validator: (choices: unknown[]) => choices.length <= MAX_FEATURE_CHOICES,
        message: `A feature can offer at most ${MAX_FEATURE_CHOICES} choices`
      }
    },
    weaponMastery: featureWeaponMasterySchema,
    // Feats the feature grants (FeatGrant), checked by parseFeatGrants
    featGrants: {
      type: [featGrantSchema],
      default: [],
      validate: {
        validator: (grants: unknown[]) => grants.length <= MAX_FEAT_GRANTS,
        message: `A feature can grant at most ${MAX_FEAT_GRANTS} feats`
      }
    },
    // Powers the feature grants (PowerGrant), checked by parsePowerGrants
    powerGrants: {
      type: [powerGrantSchema],
      default: [],
      validate: {
        validator: (grants: unknown[]) => grants.length <= MAX_POWER_GRANTS,
        message: `A feature can have at most ${MAX_POWER_GRANTS} power grants`
      }
    }
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform(_doc, ret: Record<string, unknown>) {
        ret.id = String(ret._id);
        delete ret._id;
        delete ret.__v;
        return ret;
      }
    }
  }
);

// Proficiencies or expertise the feature grants (ProficiencyGrant), checked
// by parseFeatureInput
addProficiencyGrants(featureSchema, 'proficiencies');

// Populated shape must match FeatureType in @mod20/types
featureSchema.pre(/^find/, function (this: any, next: () => void) {
  if (this.options.skipPopulation) return next();
  this.populate({
    path: 'uses.amount.ability uses.shortRestRegain.ability choices.count.ability weaponMastery.count.ability',
    select: 'name abbr description'
  })
    // Skills or list items, by each grant's category, and tool groups
    .populate({ path: 'proficiencies.options proficiencies.group weaponMastery.categories', select: 'name description' });
  for (const options of featGrantPopulates('featGrants')) this.populate(options);
  for (const options of powerGrantPopulates('powerGrants')) this.populate(options);
  next();
});

// Role/race pages list an entity's features in level order
featureSchema.index({ entity: 1, entityType: 1, level: 1, order: 1 });
// Cascade deletes when a system is removed
featureSchema.index({ system: 1 });

const Feature = mongoose.model<FeatureDocument>('Feature', featureSchema);

module.exports = Feature;
