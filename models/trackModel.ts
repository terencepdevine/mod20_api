import mongoose, { Schema, Model, Types } from 'mongoose';
import { TrackDirection } from '@mod20/types';
import { toSlug } from '../utils/slug';

const setSlug = require('../utils/setSlug');
const AppError = require('../utils/appError');

const NAME_MAX_LENGTH = 40;
const ROLL_MAX_LENGTH = 100;
const DIRECTIONS: TrackDirection[] = ['up-is-worse', 'down-is-worse'];

// Stored shape of TrackThreshold in @mod20/types
export interface TrackThresholdDocument {
  _id: Types.ObjectId;
  name: string;
  from: number;
  to: number;
  description?: string;
  roll?: string;
  conditions: Types.ObjectId[];
}

// Stored shape of TrackType in @mod20/types
export interface TrackDocument {
  name: string;
  slug: string;
  description?: string;
  min: number;
  max: number;
  start: number;
  direction: TrackDirection;
  thresholds: Types.DocumentArray<TrackThresholdDocument & Types.Subdocument>;
  system: Types.ObjectId;
  order: number;
  createdAt: Date;
  updatedAt: Date;
}

const wholeNumber = (label: string) => ({
  validator: Number.isInteger,
  message: `${label} must be a whole number`
});

const trackThresholdSchema = new Schema<TrackThresholdDocument>(
  {
    name: {
      type: String,
      required: [true, 'A threshold must have a name'],
      trim: true,
      maxlength: [NAME_MAX_LENGTH, `A threshold name must have ${NAME_MAX_LENGTH} characters or fewer`]
    },
    // Inclusive, in track units
    from: { type: Number, required: [true, 'A threshold must have a "from" value'], validate: wholeNumber('"From"') },
    to: { type: Number, required: [true, 'A threshold must have a "to" value'], validate: wholeNumber('"To"') },
    description: { type: String, trim: true },
    roll: {
      type: String,
      trim: true,
      maxlength: [ROLL_MAX_LENGTH, `A roll must have ${ROLL_MAX_LENGTH} characters or fewer`]
    },
    // Items of the system's "conditions" list (checked in the validate hook)
    conditions: [{ type: Schema.Types.ObjectId, ref: 'SystemListItem' }]
  },
  { toJSON: { virtuals: true }, toObject: { virtuals: true } }
);

const trackSchema = new Schema<TrackDocument>(
  {
    name: {
      type: String,
      required: [true, 'A track must have a name'],
      trim: true,
      maxlength: [NAME_MAX_LENGTH, `A track name must have ${NAME_MAX_LENGTH} characters or fewer`]
    },
    slug: { type: String, required: true, lowercase: true },
    description: { type: String, trim: true },
    min: { type: Number, required: [true, 'A track must have a min'], validate: wholeNumber('Min') },
    max: { type: Number, required: [true, 'A track must have a max'], validate: wholeNumber('Max') },
    start: { type: Number, required: [true, 'A track must have a start'], validate: wholeNumber('Start') },
    direction: {
      type: String,
      required: [true, 'A track must have a direction'],
      enum: { values: DIRECTIONS, message: 'Unknown direction: {VALUE}' }
    },
    thresholds: { type: [trackThresholdSchema], default: [] },
    system: { type: Schema.Types.ObjectId, ref: 'System', required: true },
    order: {
      type: Number,
      required: true,
      default: 0,
      min: [0, 'Order must be 0 or more'],
      validate: wholeNumber('Order')
    }
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// Names (and therefore slugs) are unique within a system
trackSchema.index({ system: 1, slug: 1 }, { unique: true });
trackSchema.index({ system: 1, order: 1 });

trackSchema.pre('validate', setSlug);

/**
 * Rules that span fields or need the database: the range, the thresholds
 * inside it, and conditions from the system's list. Runs before the field
 * validators, so it skips checks whose values are missing or not numbers and
 * leaves those to them. Thresholds keep the order they're saved in.
 */
trackSchema.pre('validate', async function (this: mongoose.HydratedDocument<TrackDocument>) {
  if (this.name?.trim() && !this.slug) {
    throw new AppError(`"${this.name.trim()}" needs at least one letter or number`, 400);
  }
  if (this.slug && (await Track.exists({ system: this.system, slug: this.slug, _id: { $ne: this._id } }))) {
    throw new AppError(`This system already has a track named "${this.name.trim()}"`, 400);
  }

  const { min, max, start } = this;
  const isNumber = (value: unknown): value is number => typeof value === 'number' && !Number.isNaN(value);
  const hasRange = isNumber(min) && isNumber(max);

  if (hasRange && min >= max) throw new AppError('Min must be below max', 400);
  if (hasRange && isNumber(start) && (start < min || start > max)) {
    throw new AppError(`Start must be between ${min} and ${max}`, 400);
  }

  const thresholdNames = new Map<string, string>();
  for (const threshold of this.thresholds) {
    const name = threshold.name?.trim();
    if (name) {
      const slug = toSlug(name);
      if (!slug) throw new AppError(`Threshold "${name}" needs at least one letter or number`, 400);
      const clash = thresholdNames.get(slug);
      if (clash) throw new AppError(`Thresholds "${clash}" and "${name}" have the same name`, 400);
      thresholdNames.set(slug, name);
    }

    const { from, to } = threshold;
    if (isNumber(from) && isNumber(to)) {
      if (from > to) throw new AppError(`Threshold "${name}" starts after it ends`, 400);
      if (hasRange && (from < min || to > max)) {
        throw new AppError(`Threshold "${name}" must stay within ${min} to ${max}`, 400);
      }
    }

    const conditionIds = threshold.conditions.map(String);
    if (new Set(conditionIds).size !== conditionIds.length) {
      throw new AppError(`Threshold "${name}" lists a condition twice`, 400);
    }
  }

  // Overlaps, checked in value order
  const byValue = this.thresholds
    .filter((threshold) => isNumber(threshold.from) && isNumber(threshold.to))
    .sort((a, b) => a.from - b.from);
  byValue.forEach((threshold, index) => {
    const previous = byValue[index - 1];
    if (previous && threshold.from <= previous.to) {
      throw new AppError(`Thresholds "${previous.name}" and "${threshold.name}" overlap`, 400);
    }
  });

  const conditionIds = [...new Set(this.thresholds.flatMap((threshold) => threshold.conditions.map(String)))];
  if (conditionIds.length) {
    const found = await mongoose
      .model('SystemListItem')
      .countDocuments({ _id: { $in: conditionIds }, system: this.system, kind: 'conditions' });
    if (found !== conditionIds.length) {
      throw new AppError("Threshold conditions must be items of this system's conditions list", 400);
    }
  }
});

// Threshold conditions come with their name and slug; pass skipPopulation for ids
trackSchema.pre(/^find/, function (this: any, next: () => void) {
  if (this.options.skipPopulation) return next();
  this.populate({ path: 'thresholds.conditions', select: 'name slug' });
  next();
});

const Track: Model<TrackDocument> = mongoose.model<TrackDocument>('Track', trackSchema);

module.exports = Track;
