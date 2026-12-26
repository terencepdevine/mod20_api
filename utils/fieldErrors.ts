import AppError = require('./appError');

/**
 * Field paths for request errors: a parser runs each part of a request "at"
 * its field, so a 400 thrown inside gets the path to it ("casting" ->
 * "casting.0" -> "casting.0.prepared"). FieldErrors collects the problems of
 * several fields instead of stopping at the first.
 */

export interface FieldError {
  field: string;
  message: string;
}

/** "casting" + "0" = "casting.0"; either part may be empty */
export const joinField = (prefix: string, field: string | undefined): string =>
  [prefix, field].filter((part) => part !== undefined && part !== '').join('.');

const isFieldError = (error: unknown): error is AppError =>
  error instanceof AppError && error.statusCode === 400;

// The same 400 with its field paths under prefix
const underField = (prefix: string, error: AppError) => {
  const errors: FieldError[] = error.fieldErrors().map((entry: FieldError) => ({
    field: joinField(prefix, entry.field),
    message: entry.message
  }));
  if (errors.length === 1 && !error.errors) {
    const moved = new AppError(error.message, 400, errors[0].field);
    moved.stack = error.stack;
    return moved;
  }
  return AppError.fromFieldErrors(errors);
};

/** Runs fn; a 400 it throws is about field (under it, when it names its own) */
export const atField = <T>(field: string | number, fn: () => T): T => {
  try {
    const result = fn();
    if (result instanceof Promise) {
      return result.catch((error: unknown) => {
        throw isFieldError(error) ? underField(String(field), error) : error;
      }) as T;
    }
    return result;
  } catch (error) {
    throw isFieldError(error) ? underField(String(field), error) : error;
  }
};

/**
 * Collects the 400s of a request's fields: each check runs one field and
 * keeps going after a problem; throwIfAny throws them together
 */
export class FieldErrors {
  private errors: FieldError[] = [];

  /** Runs one field's parsing; undefined when it had a problem */
  async check<T>(field: string, fn: () => T | Promise<T>): Promise<T | undefined> {
    try {
      return await atField(field, fn);
    } catch (error) {
      if (!isFieldError(error)) throw error;
      this.errors.push(...error.fieldErrors());
      return undefined;
    }
  }

  /** Adds a problem found without running a parser */
  add(field: string, message: string): void {
    this.errors.push({ field, message });
  }

  /** Whether a problem was found at field or under it */
  has(field: string): boolean {
    return this.errors.some((error) => error.field === field || error.field.startsWith(`${field}.`));
  }

  get count(): number {
    return this.errors.length;
  }

  throwIfAny(): void {
    if (this.errors.length === 1) throw new AppError(this.errors[0].message, 400, this.errors[0].field);
    if (this.errors.length) throw AppError.fromFieldErrors(this.errors);
  }
}
