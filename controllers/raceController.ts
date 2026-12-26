import { Request, Response, NextFunction } from 'express';
import { Types } from 'mongoose';
import { findSystemId, systemSlugFilter } from '../utils/systemScope';
import { DEFENSE_FIELDS, parseRaceInput, StoredRaceWithDefenses } from '../utils/raceInput';

const Race = require('../models/raceModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');
import { sendItem, sendDeleted } from '../utils/respond';
import { findList, firstImageId, ListOptions, parseListQuery, sendListResult } from '../utils/listQuery';

// Race routes are nested under /api/v1/systems/:systemSlug/races

const RACE_LIST: ListOptions = { sortFields: { name: 'name' }, defaultSort: { name: 1 } };

type Named = { _id: Types.ObjectId; name: string };

interface StoredRaceRow {
  _id: Types.ObjectId;
  name: string;
  slug: string;
  creatureType: Named;
  size?: { options: Array<Named & { order: number }> };
  parentRace: (Named & { slug: string; size?: { options: Array<Named & { order: number }> } }) | null;
  images?: Array<{ imageId: string; orderby: number }>;
}

// Sizes smallest to largest (the list's order), as id and name
const sizesOf = (size: StoredRaceRow['size']) =>
  [...(size?.options ?? [])].sort((a, b) => a.order - b.order).map(({ _id, name }) => ({ id: String(_id), name }));

/**
 * GET /races: summaries (RaceListSummary), by name, with ?search=, ?sort=,
 * ?limit= and ?page=. A subrace that states no size shows its parent's.
 */
exports.getAllRaces = catchAsync(
  async (req: Request, res: Response) => {
    const list = parseListQuery(req.query as Record<string, unknown>, RACE_LIST);
    const sizes = { path: 'size.options', select: 'name order', options: { skipPopulation: true } };
    const result = await findList<StoredRaceRow>(Race, { system: await findSystemId(req) }, list, (where) =>
      Race.find(where, 'name slug creatureType size.options parentRace images', { skipPopulation: true })
        .populate({ path: 'creatureType', select: 'name', options: { skipPopulation: true } })
        .populate(sizes)
        .populate({ path: 'parentRace', select: 'name slug size.options', options: { skipPopulation: true }, populate: sizes })
        .lean()
    );
    const records = result.records.map((race) => {
      const own = sizesOf(race.size);
      return {
        id: String(race._id),
        name: race.name,
        slug: race.slug,
        creatureType: race.creatureType,
        sizes: own.length || !race.parentRace ? own : sizesOf(race.parentRace.size),
        parentRace: race.parentRace && { id: String(race.parentRace._id), name: race.parentRace.name, slug: race.parentRace.slug },
        imageId: firstImageId(race.images)
      };
    });

    sendListResult(res, { ...result, records });
  }
);

exports.getRace = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const race = await Race.findOne(await systemSlugFilter(req));
    if (!race) return next(new AppError('No Race found with that Slug', 404));

    sendItem(res, race);
  }
);

exports.createRace = catchAsync(
  async (req: Request, res: Response) => {
    // The system always comes from the URL, never the request body
    const systemId = await findSystemId(req);
    const { data } = await parseRaceInput(req.body, systemId, null);

    const newRace = await Race.create({ ...data, system: systemId });

    // Re-fetch so the response is the populated RaceType shape
    const populatedRace = await Race.findById(newRace._id);

    sendItem(res, populatedRace, 201);
  }
);

exports.updateRace = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const systemId = await findSystemId(req);
    const current: StoredRaceWithDefenses | null = await Race.findOne(
      { slug: req.params.sectionSlug, system: systemId },
      ['name creatureType parentRace hiddenParentTraits traits', ...DEFENSE_FIELDS].join(' '),
      { skipPopulation: true }
    );
    if (!current) return next(new AppError('No Race found with that slug', 404));

    const { data } = await parseRaceInput(req.body, systemId, current);
    const race = await Race.findOneAndUpdate(
      { _id: current._id },
      { ...data, updatedAt: new Date() },
      { returnDocument: 'after', runValidators: true }
    );

    // Subraces can only hide traits the parent still has
    if (data.traits !== undefined) {
      const traitIds = (data.traits as Array<{ trait: string }>).map((link) => link.trait);
      await Race.updateMany(
        { parentRace: current._id },
        { $pull: { hiddenParentTraits: { $nin: traitIds } } }
      );
    }

    sendItem(res, race);
  }
);

exports.deleteRace = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const filter = await systemSlugFilter(req);
    const existing = await Race.findOne(filter, 'name', { skipPopulation: true });
    if (!existing) return next(new AppError('No Race found with that slug', 404));

    // A race with subraces can't be deleted until they're deleted or moved
    const subraces = await Race.find({ parentRace: existing._id }, 'name', { skipPopulation: true });
    if (subraces.length) {
      return next(new AppError(
        `"${existing.name}" still has subraces (${subraces.map((subrace: { name: string }) => subrace.name).join(', ')}). Delete them or give them another parent first.`,
        400
      ));
    }

    await Race.findOneAndDelete({ _id: existing._id });

    sendDeleted(res);
  }
);
