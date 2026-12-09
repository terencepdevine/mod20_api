import slugify from 'slugify';

// Consistent slug options across the application
// (mirrored by generateSlug in mod20_client/src/utils/slugUtils.ts)
const SLUG_OPTIONS = {
  lower: true,
  strict: true,
  remove: /[*+~.()'"!:@#]/g
};

export const toSlug = (name: string): string => slugify(name, SLUG_OPTIONS);
