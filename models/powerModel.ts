import mongoose, { Schema, Model, Types } from 'mongoose';
import {
  DURATION_TYPES,
  EFFECT_KINDS,
  POWER_ATTACKS,
  POWER_NAME_MAX_LENGTH,
  POWER_NAME_MIN_LENGTH,
  RANGE_TYPES,
  RANGE_UNITS,
  SAVE_EFFECTS,
  StoredPowerEffect
} from '../utils/powerInput';
import { AREA_MEASUREMENTS } from '../utils/systemListKinds';
import { MAX_GALLERY_IMAGES } from '../utils/mediaInput';
const setSlug = require('../utils/setSlug');

// Stored shape. Clients send PowerInput (ids) and receive PowerType
// (populated). Every field is checked by parsePowerInput.
interface PowerDocument {
  name: string;
  slug: string;
  powerSystem: Types.ObjectId;
  tier: number;
  category?: Types.ObjectId; // A category _id of the power system
  roles: Types.ObjectId[];
  subroles: Types.ObjectId[];
  description?: string;
  higherTiers?: string;
  tierZeroUpgrade?: string;
  ritual: boolean;
  castingTime: { amount: number; unit: Types.ObjectId; trigger?: string };
  range: { type: string; distance?: number; unit?: string };
  area?: { shape: Types.ObjectId; measurements: Record<string, number> };
  components: Array<{
    component: Types.ObjectId; // A component _id of the power system
    details?: string;
    cost?: { amount: number; currency: Types.ObjectId };
    consumed?: boolean;
  }>;
  duration: { type: string; amount?: number; unit?: Types.ObjectId; concentration: boolean };
  resourceCost?: number;
  effects: StoredPowerEffect[];
  damageTypes: Types.ObjectId[];
  savingThrow: Types.ObjectId | null;
  saveEffect: string | null;
  attack: string | null;
  conditions: Types.ObjectId[];
  images: Array<{ imageId: string; orderby: number }>;
  system: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

type Doc = Record<string, unknown>;
const noId = { _id: false };
const listItemRef = { type: Schema.Types.ObjectId, ref: 'SystemListItem' };

/**
 * A power as JSON. Its category and components are subdocuments of the
 * power system (not populatable by id), so they are found among the
 * populated power system's, which then leaves them out of its summary.
 */
const toPowerJSON = (_doc: unknown, ret: Doc): Doc => {
  const powerSystem = ret.powerSystem as Doc | undefined;
  if (!powerSystem || typeof powerSystem !== 'object' || !Array.isArray(powerSystem.components)) return ret;
  const { categories, components, maxTier: _maxTier, ...summary } = powerSystem as Doc & {
    categories: Doc[];
    components: Doc[];
  };
  const idOf = (item: Doc) => String(item._id ?? item.id);
  const category = categories.find((item) => idOf(item) === String(ret.category));
  const { category: _category, ...rest } = ret;
  return {
    ...rest,
    powerSystem: { ...summary, id: idOf(summary) },
    ...(category && { category: { id: idOf(category), name: category.name } }),
    components: (ret.components as Doc[]).map((use) => {
      const component = components.find((item) => idOf(item) === String(use.component));
      return component
        ? { ...use, component: { id: idOf(component), name: component.name, abbreviation: component.abbreviation } }
        : use;
    })
  };
};

const powerSchema = new Schema<PowerDocument>(
  {
    name: {
      type: String,
      required: [true, 'A power must have a name'],
      trim: true,
      minlength: POWER_NAME_MIN_LENGTH,
      maxlength: POWER_NAME_MAX_LENGTH
    },
    slug: { type: String, required: true, lowercase: true },
    // The power system it belongs to, for good
    powerSystem: { type: Schema.Types.ObjectId, ref: 'PowerSystem', required: true, immutable: true },
    tier: { type: Number, required: true, min: 0 },
    category: Schema.Types.ObjectId,
    // Roles and subroles whose lists it is on
    roles: { type: [{ type: Schema.Types.ObjectId, ref: 'Role' }], default: [] },
    subroles: { type: [{ type: Schema.Types.ObjectId, ref: 'Subrole' }], default: [] },
    // Rich text HTML
    description: { type: String, trim: true },
    higherTiers: { type: String, trim: true },
    tierZeroUpgrade: { type: String, trim: true },
    ritual: { type: Boolean, default: false },
    castingTime: {
      type: new Schema(
        { amount: { type: Number, required: true }, unit: { ...listItemRef, required: true }, trigger: String },
        noId
      ),
      required: true
    },
    range: {
      type: new Schema(
        { type: { type: String, required: true, enum: RANGE_TYPES }, distance: Number, unit: { type: String, enum: RANGE_UNITS } },
        noId
      ),
      required: true
    },
    // Exactly the shape's measurements (checked by parsePowerInput)
    area: new Schema(
      {
        shape: { ...listItemRef, required: true },
        measurements: {
          type: new Schema(Object.fromEntries(AREA_MEASUREMENTS.map((measurement) => [measurement, Number])), noId),
          required: true
        }
      },
      noId
    ),
    components: {
      type: [
        new Schema(
          {
            component: { type: Schema.Types.ObjectId, required: true },
            details: String,
            cost: new Schema({ amount: { type: Number, required: true }, currency: { type: Schema.Types.ObjectId, required: true } }, noId),
            consumed: Boolean
          },
          noId
        )
      ],
      default: []
    },
    duration: {
      type: new Schema(
        {
          type: { type: String, required: true, enum: DURATION_TYPES },
          amount: Number,
          unit: listItemRef,
          concentration: { type: Boolean, default: false }
        },
        noId
      ),
      required: true
    },
    resourceCost: Number,
    // Damage and healing (checked by parsePowerInput). dice is "8d6" or a
    // flat number.
    effects: {
      type: [
        new Schema(
          {
            kind: { type: String, required: true, enum: EFFECT_KINDS },
            dice: { type: Schema.Types.Mixed, required: true },
            addAbility: { type: Boolean, default: false },
            damageTypes: { type: [listItemRef], default: [] },
            perHigherTier: Schema.Types.Mixed,
            atLevels: {
              type: [new Schema({ level: { type: Number, required: true }, dice: { type: Schema.Types.Mixed, required: true } }, noId)],
              default: []
            }
          },
          noId
        )
      ],
      default: []
    },
    // For filtering: the effects' damage types when there are effects
    damageTypes: { type: [listItemRef], default: [] },
    savingThrow: { type: Schema.Types.ObjectId, ref: 'Ability', default: null },
    // What a successful save does; only with a savingThrow
    saveEffect: { type: String, enum: [...SAVE_EFFECTS, null], default: null },
    attack: { type: String, enum: [...POWER_ATTACKS, null], default: null },
    conditions: { type: [listItemRef], default: [] },
    images: {
      type: [new Schema({ imageId: { type: String, required: true }, orderby: { type: Number, required: true } }, noId)],
      default: [],
      validate: {
        validator: (images: unknown[]) => images.length <= MAX_GALLERY_IMAGES,
        message: `A power cannot have more than ${MAX_GALLERY_IMAGES} images`
      }
    },
    system: { type: Schema.Types.ObjectId, ref: 'System', required: true, immutable: true }
  },
  {
    timestamps: true,
    toJSON: { virtuals: true, transform: toPowerJSON },
    toObject: { virtuals: true }
  }
);

// Slugs are unique within a game system: every lookup is by { slug, system }
powerSchema.index({ slug: 1, system: 1 }, { unique: true });
// Lists: one power system's powers by tier then name (the usual order), or
// every power's; by name; and the role, subrole and category filters
powerSchema.index({ system: 1, powerSystem: 1, tier: 1, name: 1 });
powerSchema.index({ system: 1, tier: 1, name: 1 });
powerSchema.index({ system: 1, name: 1 });
powerSchema.index({ system: 1, roles: 1 });
powerSchema.index({ system: 1, subroles: 1 });
powerSchema.index({ system: 1, powerSystem: 1, category: 1 });
powerSchema.index({ system: 1, damageTypes: 1 });

powerSchema.pre('validate', setSlug);
powerSchema.pre('findOneAndUpdate', setSlug);

// Populated shape must match PowerType in @mod20/types
powerSchema.pre(/^find/, function (this: any, next: () => void) {
  if (this.options.skipPopulation) return next();

  this.populate({ path: 'powerSystem', select: 'name slug labels rules maxTier categories components' })
    .populate({
      path: 'castingTime.unit duration.unit area.shape damageTypes effects.damageTypes conditions',
      select: 'name description timeKind measurements'
    })
    .populate({ path: 'savingThrow', select: 'name abbr description' })
    .populate({ path: 'roles', select: 'name slug', options: { skipPopulation: true } })
    .populate({
      path: 'subroles',
      select: 'name slug role',
      options: { skipPopulation: true },
      populate: { path: 'role', select: 'name slug', options: { skipPopulation: true } }
    });
  next();
});

const Power: Model<PowerDocument> = mongoose.model<PowerDocument>('Power', powerSchema);

module.exports = Power;
