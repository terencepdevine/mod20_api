/**
 * Whether a value is a 24-character hex ObjectId. Use it to tell an id from
 * a slug: Types.ObjectId.isValid also accepts any 12-character string, so
 * it takes slugs like "spellcasting" for ids.
 */
export const isHexId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{24}$/i.test(value);
