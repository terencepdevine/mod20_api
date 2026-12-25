import { Request, Response, NextFunction } from 'express';
import { findSystemId, systemSlugFilter } from '../utils/systemScope';
import { DEFENSE_FIELDS, parseRaceInput, StoredRaceWithDefenses } from '../utils/raceInput';

const Race = require('../models/raceModel');
const System = require('../models/systemModel');
const SystemCharacter = require('../models/systemCharacterModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');
import { sendItem, sendList, sendDeleted } from '../utils/respond';

// Race routes are nested under /api/v1/systems/:systemSlug/races

exports.getAllRaces = catchAsync(
  async (req: Request, res: Response) => {
    const races = await Race.find({ system: await findSystemId(req) }).sort('name');

    sendList(res, races);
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

    // Add the race to the SystemCharacter's races array
    const system = await System.findById(systemId, null, { skipPopulation: true });
    if (system && system.character) {
      await SystemCharacter.findByIdAndUpdate(system.character, { $addToSet: { races: newRace._id } });
    }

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
      { new: true, runValidators: true }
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

    const race = await Race.findOneAndDelete({ _id: existing._id });

    // Remove the race from the SystemCharacter's races array
    const system = await System.findById(race.system, null, { skipPopulation: true });
    if (system && system.character) {
      await SystemCharacter.findByIdAndUpdate(
        system.character,
        { $pull: { races: race._id } }
      );
    }

    sendDeleted(res);
  }
);
