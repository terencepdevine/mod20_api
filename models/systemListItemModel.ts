import mongoose, { Schema, Model, Types } from 'mongoose';
import { AreaMeasurement, SystemListKind, TimeUnitKind } from '@mod20/types';
import { AREA_MEASUREMENTS, CARRY_MULTIPLIER_MAX, SIZE_SPACE_MAX, SYSTEM_LIST_KINDS, TIME_UNIT_KINDS } from '../utils/systemListKinds';

const setSlug = require('../utils/setSlug');

// Stored shape. Clients receive SystemListItemType and save SystemListInput.
export interface SystemListItemDocument {
  name: string;
  slug: string;
  order: number;
  description?: string;
  kind: SystemListKind;
  system: Types.ObjectId;
  isDefault?: boolean;
  timeKind?: TimeUnitKind;
  measurements?: AreaMeasurement[];
  space?: number;
  carryMultiplier?: number;
  group?: Types.ObjectId;
  weaponCategory?: Types.ObjectId;
  armorCategory?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const systemListItemSchema = new Schema<SystemListItemDocument>(
  {
    name: {
      type: String,
      required: [true, 'A list item must have a name'],
      trim: true,
      maxlength: [40, 'A list item name must have 40 characters or fewer']
    },
    slug: {
      type: String,
      required: true,
      lowercase: true
    },
    order: {
      type: Number,
      required: true,
      default: 0
    },
    description: {
      type: String,
      trim: true
    },
    kind: {
      type: String,
      required: true,
      enum: {
        values: SYSTEM_LIST_KINDS,
        message: 'Unknown list kind: {VALUE}'
      }
    },
    system: {
      type: Schema.Types.ObjectId,
      ref: 'System',
      required: true
    },
    // The list's default item (only stored as true, on at most one item, for
    // kinds in SYSTEM_LIST_KINDS_WITH_DEFAULT; checked by the list controller)
    isDefault: {
      type: Boolean
    },
    // Links to an item of another list, one field per kind (SYSTEM_LIST_LINKS),
    // checked by the list controller. A tool's group (tool-groups):
    group: {
      type: Schema.Types.ObjectId,
      ref: 'SystemListItem'
    },
    // The category a weapon proficiency covers (weapon-categories)
    weaponCategory: {
      type: Schema.Types.ObjectId,
      ref: 'SystemListItem'
    },
    // The category an armor proficiency covers (armor-categories)
    armorCategory: {
      type: Schema.Types.ObjectId,
      ref: 'SystemListItem'
    },
    // time-units only: an action type, a reaction or a length of time
    // (checked by the list controller)
    timeKind: {
      type: String,
      enum: TIME_UNIT_KINDS
    },
    // area-shapes only: what an area of the shape measures, in order
    // (checked by the list controller)
    measurements: {
      type: [{ type: String, enum: AREA_MEASUREMENTS }],
      default: undefined
    },
    // sizes only, optional: the square a creature of the size occupies, in
    // the system's distance unit, and its carrying capacity multiplier
    // (checked by the list controller)
    space: {
      type: Number,
      validate: { validator: (value: number) => value > 0, message: 'A space must be above 0' },
      max: SIZE_SPACE_MAX
    },
    carryMultiplier: {
      type: Number,
      validate: { validator: (value: number) => value > 0, message: 'A carrying capacity multiplier must be above 0' },
      max: CARRY_MULTIPLIER_MAX
    }
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// Names (and therefore slugs) are unique within one list of one system
systemListItemSchema.index({ system: 1, kind: 1, slug: 1 }, { unique: true });
systemListItemSchema.index({ system: 1, kind: 1, order: 1 });

systemListItemSchema.pre('validate', setSlug);
systemListItemSchema.pre('findOneAndUpdate', setSlug);

const SystemListItem: Model<SystemListItemDocument> = mongoose.model<SystemListItemDocument>(
  'SystemListItem',
  systemListItemSchema
);

module.exports = SystemListItem;
