import mongoose, { Schema, Types } from 'mongoose';
import { FeatureEntityType, FeatureType } from '@mod20/types';

const FEATURE_ENTITY_TYPES: FeatureEntityType[] = ['Role', 'Subrole', 'Race'];
// Owners whose features are gained at a level
const LEVELLED_ENTITY_TYPES: FeatureEntityType[] = ['Role', 'Subrole'];

/**
 * A feature granted by an entity (a role's level-gated features, a race's traits, ...).
 *
 * The shared FeatureType describes the JSON shape (ids serialised as strings).
 * In the database the references are ObjectIds.
 */
export interface FeatureDocument
  extends Omit<FeatureType, 'id' | 'entity' | 'system' | 'createdAt' | 'updatedAt'> {
  entity: Types.ObjectId;
  system: Types.ObjectId;
}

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

// Role/race pages list an entity's features in level order
featureSchema.index({ entity: 1, entityType: 1, level: 1, order: 1 });
// Cascade deletes when a system is removed
featureSchema.index({ system: 1 });

const Feature = mongoose.model<FeatureDocument>('Feature', featureSchema);

module.exports = Feature;
