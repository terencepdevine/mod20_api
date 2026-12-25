import { Request, Response, NextFunction } from 'express';
import mongoose, { Types } from 'mongoose';
import { findSystemId } from '../utils/systemScope';
import { SKILL_REFERENCES } from '../utils/systemListRefs';
import { createNamedItemParser, ParsedNamedItem, readListItems } from '../utils/namedListInput';
import { replaceSystemCollection } from '../utils/replaceSystemCollection';

const Skill = require('../models/skillModel');
const Ability = require('../models/abilityModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');
import { sendList } from '../utils/respond';
import { findList, ORDERED_LIST, parseListQuery, sendListResult } from '../utils/listQuery';
import { atField } from '../utils/fieldErrors';

interface ParsedSkill extends ParsedNamedItem {
  relatedAbility: string | null;
}

const findSkills = (systemId: Types.ObjectId) =>
  Skill.find({ system: systemId }).sort({ order: 1 });

/**
 * Validates a SkillListInput body. A related ability must be one of the
 * system's abilities.
 */
const parseSkills = async (body: unknown, systemId: Types.ObjectId): Promise<ParsedSkill[]> => {
  const parseNamed = createNamedItemParser();
  const abilityIds = new Set(
    (await Ability.find({ system: systemId }, '_id')).map((ability: { _id: Types.ObjectId }) =>
      ability._id.toString()
    )
  );

  return readListItems(body).map((raw, order) => {
    const item = parseNamed(raw, order);
    const { relatedAbility } = (raw ?? {}) as { relatedAbility?: unknown };

    if (relatedAbility === undefined || relatedAbility === null || relatedAbility === '') {
      return { ...item, relatedAbility: null };
    }
    if (typeof relatedAbility !== 'string' || !abilityIds.has(relatedAbility)) {
      throw new AppError(`"${item.name}": the related ability isn't one of this system's abilities`, 400);
    }
    return { ...item, relatedAbility };
  });
};

// GET /systems/:systemSlug/skills
exports.getSkills = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    // In order, with ?search=, ?sort= (order, name), ?limit= and ?page=
    const list = parseListQuery(req.query as Record<string, unknown>, ORDERED_LIST);
    const result = await findList(Skill, { system: await findSystemId(req) }, list, (where) => Skill.find(where));

    sendListResult(res, result);
  }
);

// PUT /systems/:systemSlug/skills: saves the whole list
exports.saveSkills = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const systemId = await findSystemId(req);
    const items = await atField('items', () => parseSkills(req.body, systemId));

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(() =>
        replaceSystemCollection({
          model: Skill,
          systemId,
          items,
          references: SKILL_REFERENCES,
          systemField: 'gameplay.skills',
          extraFields: (item) => ({ relatedAbility: item.relatedAbility }),
          session
        })
      );
    } finally {
      await session.endSession();
    }

    const saved = await findSkills(systemId);

    sendList(res, saved);
  }
);
