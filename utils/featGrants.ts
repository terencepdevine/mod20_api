import { Types } from 'mongoose';
import { FeatGrantInput } from '@mod20/types';
import { parseScalingAmount, AmountColumn } from './scalingAmount';
import { isHexId } from './objectId';

const AppError = require('./appError');

export const MAX_FEAT_GRANTS = 5;
const MAX_GRANT_FEATS = 20;

const isId = (value: unknown): value is string => typeof value === 'string' && isHexId(value);

// Distinct ids, at most max
const idList = (value: unknown, label: string): string[] => {
  if (!Array.isArray(value) || !value.every(isId)) throw new AppError(`${label} must be a list of ids`, 400);
  if (new Set(value).size !== value.length) throw new AppError(`${label} lists something twice`, 400);
  if (value.length > MAX_GRANT_FEATS) throw new AppError(`${label} can have at most ${MAX_GRANT_FEATS} entries`, 400);
  return value;
};

/**
 * Validates feat grants (FeatGrantInput) for anything that grants feats
 * (role, subrole and feat features; race traits): at most 5. A fixed grant
 * names 1 or more feats of the system. A choice has a count (a
 * ScalingAmount; column amounts count columns) and categories of the
 * system's feat-categories, feats or both; with both, every feat must be in
 * one of the categories. label prefixes messages ('Trait 2').
 */
export const parseFeatGrants = async (
  raw: unknown,
  systemId: Types.ObjectId,
  label: string,
  columns: AmountColumn[] = []
): Promise<FeatGrantInput[]> => {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new AppError(`${label}: featGrants must be a list`, 400);
  if (raw.length > MAX_FEAT_GRANTS) throw new AppError(`${label}: at most ${MAX_FEAT_GRANTS} feat grants`, 400);

  const Feat = require('../models/featModel');
  const SystemListItem = require('../models/systemListItemModel');
  const grants: FeatGrantInput[] = [];

  for (const [index, rawGrant] of raw.entries()) {
    const position = `${label}: feat grant ${index + 1}`;
    if (!rawGrant || typeof rawGrant !== 'object' || Array.isArray(rawGrant)) {
      throw new AppError(`${position} must be { type, ... }`, 400);
    }
    const { type, feats, count, categories } = rawGrant as Record<string, unknown>;
    if (type !== 'fixed' && type !== 'choice') throw new AppError(`${position}: type must be "fixed" or "choice"`, 400);

    const featIds = feats === undefined || feats === null ? [] : idList(feats, `${position}: feats`);
    const categoryIds =
      type === 'fixed' || categories === undefined || categories === null ? [] : idList(categories, `${position}: categories`);

    if (type === 'fixed' && !featIds.length) throw new AppError(`${position} needs at least one feat`, 400);
    if (type === 'choice' && !featIds.length && !categoryIds.length) {
      throw new AppError(`${position} needs feat categories, feats or both to choose from`, 400);
    }

    if (categoryIds.length) {
      const found = await SystemListItem.countDocuments({ _id: { $in: categoryIds }, system: systemId, kind: 'feat-categories' });
      if (found !== categoryIds.length) throw new AppError(`${position}: categories must be this system's feat-categories`, 400);
    }
    if (featIds.length) {
      const found: Array<{ name: string; category: Types.ObjectId }> = await Feat.find(
        { _id: { $in: featIds }, system: systemId },
        'name category',
        { skipPopulation: true }
      ).lean();
      if (found.length !== featIds.length) throw new AppError(`${position}: feats must be this system's feats`, 400);
      const outside = categoryIds.length && found.find((feat) => !categoryIds.some((id) => feat.category.equals(id)));
      if (outside) throw new AppError(`${position}: "${outside.name}" isn't in the grant's categories`, 400);
    }

    grants.push(
      type === 'fixed'
        ? { type, feats: featIds }
        : {
            type,
            count: await parseScalingAmount(count, { systemId, columns, label: `${position}: count` }),
            categories: categoryIds,
            ...(featIds.length && { feats: featIds })
          }
    );
  }

  return grants;
};
