import mongoose, { Schema, Model, Types } from 'mongoose';
import { PowerSystemFormulas, PowerSystemLabels, PowerSystemRules } from '@mod20/types';
import { StoredPowerCategory, StoredPowerComponent, StoredResourceTable } from '../utils/powerSystemDefaults';
import {
  ABBREVIATION_MAX_LENGTH,
  ITEM_NAME_MAX_LENGTH,
  LABEL_MAX_LENGTH,
  MAX_TIER_MAX,
  MAX_TIER_MIN,
  MULTICLASS_FRACTIONS,
  MULTICLASS_ROUNDINGS,
  POWER_SYSTEM_NAME_MAX_LENGTH,
  POWER_SYSTEM_NAME_MIN_LENGTH,
  RESOURCE_TABLE_KINDS
} from '../utils/powerSystemInput';
const setSlug = require('../utils/setSlug');

// Stored shape. Clients send PowerSystemInput and receive PowerSystemType.
// Every field is checked by parsePowerSystemInput.
interface PowerSystemDocument {
  name: string;
  slug: string;
  description?: string;
  labels: PowerSystemLabels;
  maxTier: number;
  rules: PowerSystemRules;
  formulas: PowerSystemFormulas;
  categories: StoredPowerCategory[];
  components: StoredPowerComponent[];
  resourceTables: StoredResourceTable[];
  multiclassTable: Types.ObjectId | null;
  order: number;
  system: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const noId = { _id: false };
// List items keep their _id, sent as `id`: powers and roles point at them
const withId = { toJSON: { virtuals: true }, toObject: { virtuals: true } };
const labelField = { type: String, trim: true, maxlength: LABEL_MAX_LENGTH };

const labelledRuleSchema = new Schema(
  { enabled: { type: Boolean, required: true }, label: { ...labelField, required: true } },
  noId
);

const powerSystemSchema = new Schema<PowerSystemDocument>(
  {
    name: {
      type: String,
      required: [true, 'A power system must have a name'],
      trim: true,
      minlength: POWER_SYSTEM_NAME_MIN_LENGTH,
      maxlength: POWER_SYSTEM_NAME_MAX_LENGTH
    },
    slug: { type: String, required: true, lowercase: true },
    // Rich text HTML: the rules
    description: { type: String, trim: true },
    labels: {
      type: new Schema(
        {
          power: new Schema({ singular: { ...labelField, required: true }, plural: { ...labelField, required: true } }, noId),
          tier: { ...labelField, required: true },
          tierZero: labelField, // Absent: no tier 0
          prepared: { ...labelField, required: true },
          focus: { ...labelField, required: true },
          book: { ...labelField, required: true }
        },
        noId
      ),
      required: true
    },
    maxTier: { type: Number, required: true, min: MAX_TIER_MIN, max: MAX_TIER_MAX },
    rules: {
      type: new Schema(
        {
          ritual: labelledRuleSchema,
          concentration: labelledRuleSchema,
          book: new Schema({ enabled: { type: Boolean, required: true } }, noId),
          focus: new Schema({ enabled: { type: Boolean, required: true } }, noId)
        },
        noId
      ),
      required: true
    },
    formulas: {
      type: new Schema(
        {
          saveDC: new Schema(
            {
              enabled: { type: Boolean, required: true },
              base: { type: Number, required: true },
              addAbility: { type: Boolean, required: true },
              addProficiencyBonus: { type: Boolean, required: true }
            },
            noId
          ),
          attack: new Schema(
            {
              enabled: { type: Boolean, required: true },
              addAbility: { type: Boolean, required: true },
              addProficiencyBonus: { type: Boolean, required: true }
            },
            noId
          )
        },
        noId
      ),
      required: true
    },
    // The categories powers belong to (5e: schools)
    categories: {
      type: [
        new Schema(
          { name: { type: String, required: true, trim: true, maxlength: ITEM_NAME_MAX_LENGTH }, description: String },
          withId
        )
      ],
      default: []
    },
    // Components powers can need (5e: V, S, M)
    components: {
      type: [
        new Schema(
          {
            name: { type: String, required: true, trim: true, maxlength: ITEM_NAME_MAX_LENGTH },
            abbreviation: { type: String, required: true, trim: true, maxlength: ABBREVIATION_MAX_LENGTH },
            hasDetails: { type: Boolean, required: true },
            hasCost: { type: Boolean, required: true },
            canBeConsumed: { type: Boolean, required: true }
          },
          withId
        )
      ],
      default: []
    },
    // Uses by character level (ResourceTable). rows' shape depends on kind;
    // unit is for pool and capacity tables, tierCosts for pool tables.
    resourceTables: {
      type: [
        new Schema(
          {
            name: { type: String, required: true, trim: true, maxlength: ITEM_NAME_MAX_LENGTH },
            kind: { type: String, required: true, enum: RESOURCE_TABLE_KINDS },
            // A recharges item of the game system (checked by parsePowerSystemInput)
            recharge: { type: Schema.Types.ObjectId, ref: 'SystemListItem', required: true },
            unit: labelField,
            rows: { type: Schema.Types.Mixed, required: true },
            tierCosts: { type: [Number], default: undefined },
            multiclass: {
              type: new Schema(
                {
                  fraction: { type: Number, required: true, enum: MULTICLASS_FRACTIONS },
                  rounding: { type: String, required: true, enum: MULTICLASS_ROUNDINGS }
                },
                noId
              ),
              default: null
            }
          },
          withId
        )
      ],
      default: []
    },
    // A resource table's _id; null for none
    multiclassTable: { type: Schema.Types.ObjectId, default: null },
    order: { type: Number, default: 0 },
    system: { type: Schema.Types.ObjectId, ref: 'System', required: true, immutable: true }
  },
  { timestamps: true, toJSON: { virtuals: true }, toObject: { virtuals: true } }
);

// Slugs are unique within a system: every lookup is by { slug, system }
powerSystemSchema.index({ slug: 1, system: 1 }, { unique: true });
powerSystemSchema.index({ system: 1, order: 1, name: 1 });

powerSystemSchema.pre('validate', setSlug);
powerSystemSchema.pre('findOneAndUpdate', setSlug);

const PowerSystem: Model<PowerSystemDocument> = mongoose.model<PowerSystemDocument>('PowerSystem', powerSystemSchema);

module.exports = PowerSystem;
