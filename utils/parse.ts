import { Request } from 'express';
import { Types } from 'mongoose';
import { isHexId } from './objectId';
import { routeParam } from './routeParams';
import { toSlug } from './slug';

import AppError = require('./appError');

/**
 * The checks every input parser shares. Each throws a 400 AppError naming
 * the field (label) when a value doesn't fit.
 */

/** A request object's fields, before they're checked */
export type Fields = Record<string, unknown>;

/** Whether a value is a plain object (not null, not an array) */
export const isObject = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** The value as an object's fields, or a 400 */
export const asObject = (value: unknown, label: string): Fields => {
  if (!isObject(value)) throw new AppError(`${label} must be an object`, 400);
  return value;
};

/** Whether a value is a whole number from min to max */
export const isWhole = (value: unknown, min = -Infinity, max = Infinity): value is number =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max;

/** The value as a whole number from min to max, or a 400 */
export const wholeNumber = (value: unknown, min: number, max: number, label: string): number => {
  if (!isWhole(value, min, max)) throw new AppError(`${label} must be a whole number from ${min} to ${max}`, 400);
  return value;
};

/** Trimmed text of min to max characters, or a 400 */
export const text = (value: unknown, max: number, label: string, min = 1): string => {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (trimmed.length < min || trimmed.length > max) {
    throw new AppError(`${label} must have ${min} to ${max} characters`, 400);
  }
  return trimmed;
};

/** Trimmed text of at most max characters; undefined when left out, null or empty */
export const optionalText = (value: unknown, max: number, label: string): string | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new AppError(`${label} must be text`, 400);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new AppError(`${label} must have ${max} characters or fewer`, 400);
  return trimmed || undefined;
};

/** A list of ids, each once, at most max: a 400 for each way it fails */
export const idList = (value: unknown, label: string, max = Infinity): string[] => {
  if (!Array.isArray(value) || !value.every(isHexId)) throw new AppError(`${label} must be a list of ids`, 400);
  if (new Set(value).size !== value.length) throw new AppError(`${label} lists something twice`, 400);
  if (value.length > max) throw new AppError(`${label} can have at most ${max} entries`, 400);
  return value;
};

/** A list of ids, each once: one 400 for any problem */
export const distinctIds = (value: unknown, label: string): string[] => {
  if (!Array.isArray(value) || !value.every(isHexId) || new Set(value).size !== value.length) {
    throw new AppError(`${label} must be a list of distinct ids`, 400);
  }
  return value;
};

/**
 * The _id an entry sent with an id keeps ({} for a new entry: no id, null
 * or ""), or a 400 for an id that isn't one
 */
export const keepId = (id: unknown, label: string): { _id?: string } => {
  if (id === undefined || id === null || id === '') return {};
  if (!isHexId(id)) throw new AppError(`${label} has an invalid id`, 400);
  return { _id: id };
};

/** A 400 (message) for the first value that repeats another, ignoring case */
export const assertDistinct = (values: string[], message: (value: string) => string): void => {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value.toLowerCase())) throw new AppError(message(value), 400);
    seen.add(value.toLowerCase());
  }
};

/**
 * The system of the :systemSlug route param, with only the given fields (a
 * projection), or a 404
 */
export const findSystem = async <T extends { _id: Types.ObjectId }>(req: Request, fields: string): Promise<T> => {
  // Required here, not at the top: the system model loads parsers that use this file
  const System = require('../models/systemModel');
  const system: T | null = await System.findOne({ slug: routeParam(req, 'systemSlug') }, fields, {
    skipPopulation: true
  }).lean();
  if (!system) throw new AppError('No system found with that slug', 404);
  return system;
};

interface NamedModel {
  findOne: (filter: object, fields: string, options: object) => PromiseLike<{ name: string } | null>;
}

/**
 * A 400 when another record in scope (its system, or a role for subroles)
 * already has a name with the same slug: the { slug, scope } unique index
 * would refuse it less clearly. Nothing to check when name isn't text.
 * what names the record with its article ("a feat", "an item").
 */
export const assertNameFree = async (
  Model: NamedModel,
  scope: Record<string, unknown>,
  name: unknown,
  what: string,
  exceptId?: Types.ObjectId,
  owner = 'This system'
): Promise<void> => {
  if (typeof name !== 'string') return;
  const clash = await Model.findOne(
    { ...scope, slug: toSlug(name), ...(exceptId && { _id: { $ne: exceptId } }) },
    'name',
    { skipPopulation: true }
  );
  if (clash) throw new AppError(`${owner} already has ${what} named "${clash.name}"`, 400);
};
