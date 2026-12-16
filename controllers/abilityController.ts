import { Request, Response, NextFunction } from 'express';
import mongoose, { Types } from 'mongoose';
import { findSystemId } from '../utils/systemScope';
import { ABILITY_REFERENCES } from '../utils/systemListRefs';
import { createNamedItemParser, ParsedNamedItem, readListItems } from '../utils/namedListInput';
import { replaceSystemCollection } from '../utils/replaceSystemCollection';

const Ability = require('../models/abilityModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');

const ABBR_MAX_LENGTH = 6;

interface ParsedAbility extends ParsedNamedItem {
  abbr?: string;
}

const findAbilities = (systemId: Types.ObjectId) =>
  Ability.find({ system: systemId }).sort({ order: 1 });

/**
 * Validates an AbilityListInput body.
 */
const parseAbilities = (body: unknown): ParsedAbility[] => {
  const parseNamed = createNamedItemParser();

  return readListItems(body).map((raw, order) => {
    const item = parseNamed(raw, order);
    const { abbr } = (raw ?? {}) as { abbr?: unknown };

    if (abbr !== undefined && abbr !== null && typeof abbr !== 'string') {
      throw new AppError(`"${item.name}" has an invalid abbreviation`, 400);
    }
    const trimmedAbbr = typeof abbr === 'string' ? abbr.trim() : '';
    if (trimmedAbbr.length > ABBR_MAX_LENGTH) {
      throw new AppError(`"${item.name}": the abbreviation is longer than ${ABBR_MAX_LENGTH} characters`, 400);
    }

    return { ...item, abbr: trimmedAbbr || undefined };
  });
};

// GET /systems/:systemSlug/abilities
exports.getAbilities = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const items = await findAbilities(await findSystemId(req));

    res.status(200).json({
      status: 'success',
      results: items.length,
      data: { items }
    });
  }
);

// PUT /systems/:systemSlug/abilities: saves the whole list
exports.saveAbilities = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const systemId = await findSystemId(req);
    const items = parseAbilities(req.body);

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(() =>
        replaceSystemCollection({
          model: Ability,
          systemId,
          items,
          references: ABILITY_REFERENCES,
          systemField: 'gameplay.abilities',
          // A cleared abbreviation is stored empty and derived on display
          extraFields: (item) => ({ abbr: item.abbr ?? '' }),
          session
        })
      );
    } finally {
      await session.endSession();
    }

    const saved = await findAbilities(systemId);

    res.status(200).json({
      status: 'success',
      results: saved.length,
      data: { items: saved }
    });
  }
);
