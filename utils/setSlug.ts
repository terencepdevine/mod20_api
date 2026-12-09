import mongoose from 'mongoose';
import { toSlug } from './slug';

type UpdateWithName = {
  name?: string;
  slug?: string;
  $set?: { name?: string; slug?: string };
};

/**
 * Mongoose pre('save') / pre('findOneAndUpdate') hook that derives `slug` from `name`.
 */
function setSlug(this: any, next: () => void) {
  // Handle save operations (new documents)
  if (this instanceof mongoose.Document && (this as any).name) {
    (this as any).slug = toSlug((this as any).name);
  }
  // Handle update operations
  else if (this.getUpdate) {
    const update: UpdateWithName = this.getUpdate();
    const name = update.name || update.$set?.name;
    if (name) {
      if (update.$set) {
        update.$set.slug = toSlug(name);
      } else {
        update.slug = toSlug(name);
      }
    }
  }
  next();
}

module.exports = setSlug;
