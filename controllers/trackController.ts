import { Request, Response, NextFunction } from 'express';
import mongoose, { Types } from 'mongoose';
import { findSystemId } from '../utils/systemScope';
import { parseRichText } from '../utils/richText';

const Track = require('../models/trackModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');
import { sendItem, sendDeleted } from '../utils/respond';
import { findList, ORDERED_LIST, parseListQuery, sendListResult } from '../utils/listQuery';

// Track fields a request may set; slug comes from the name, system from the URL
const TRACK_FIELDS = ['name', 'description', 'min', 'max', 'start', 'direction', 'thresholds', 'order'] as const;

/**
 * A rich text description, cleaned; null or an empty editor ("<p></p>") is
 * stored as no description
 */
const richTextOrUndefined = (value: unknown, label: string): string | undefined =>
  value === null ? undefined : parseRichText(value, label);

/**
 * Maps a request's thresholds (TrackThresholdInput) to stored subdocuments.
 * A threshold's `id` keeps that threshold; it must be one of the track's own
 * (none for a new track). Field values are checked by the model.
 */
const toThresholds = (raw: unknown, existingIds: Set<string>): unknown => {
  if (!Array.isArray(raw)) throw new AppError('Thresholds must be a list', 400);

  return raw.map((threshold, index) => {
    const { id, name, from, to, description, roll, conditions } = (threshold ?? {}) as Record<string, unknown>;
    if (id !== undefined && !(typeof id === 'string' && existingIds.has(id))) {
      throw new AppError(`Threshold ${index + 1} is not one of this track's thresholds`, 400);
    }
    if (conditions !== undefined && !Array.isArray(conditions)) {
      throw new AppError(`The conditions of threshold ${index + 1} must be a list`, 400);
    }

    return {
      ...(id !== undefined && { _id: new Types.ObjectId(id as string) }),
      name,
      from,
      to,
      description: richTextOrUndefined(description, `Threshold ${index + 1} description`),
      roll: typeof roll === 'string' && !roll.trim() ? undefined : roll,
      conditions: conditions ?? []
    };
  });
};

/**
 * The track fields present in a request body, ready to set on a document.
 */
const pickTrackFields = (body: unknown, existingThresholdIds: Set<string>): Record<string, unknown> => {
  const input = (body ?? {}) as Record<string, unknown>;
  const fields: Record<string, unknown> = {};

  for (const field of TRACK_FIELDS) {
    if (!(field in input)) continue;
    const value = input[field];
    if (field === 'description') fields.description = richTextOrUndefined(value, 'description');
    else if (field === 'thresholds') fields.thresholds = toThresholds(value, existingThresholdIds);
    else fields[field] = value;
  }

  return fields;
};

/**
 * Saves a track, reporting the model's field validation (missing name, a value
 * that isn't a whole number, an unknown direction) as a 400. The validate
 * hook's own errors are AppErrors already.
 */
const saveTrack = async (track: mongoose.Document): Promise<void> => {
  try {
    await track.save();
  } catch (error) {
    if (error instanceof mongoose.Error.ValidationError) {
      // Keys are full paths, e.g. 'thresholds.0.conditions.1'
      const messages = Object.entries(error.errors).map(([path, fieldError]) =>
        fieldError instanceof mongoose.Error.CastError ? `${path} has an invalid value` : fieldError.message
      );
      throw new AppError(messages.join('. '), 400);
    }
    throw error;
  }
};

const findTrackBySlug = async (req: Request, options: { skipPopulation?: boolean } = {}) => {
  const track = await Track.findOne(
    { system: await findSystemId(req), slug: req.params.trackSlug },
    null,
    options
  );
  if (!track) throw new AppError('No track found with that slug', 404);
  return track;
};

// GET /systems/:systemSlug/tracks
exports.getTracks = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    // In order, with ?search=, ?sort= (order, name), ?limit= and ?page=
    const list = parseListQuery(req.query as Record<string, unknown>, ORDERED_LIST);
    const result = await findList(Track, { system: await findSystemId(req) }, list, (where) => Track.find(where));

    sendListResult(res, result);
  }
);

// GET /systems/:systemSlug/tracks/:trackSlug
exports.getTrack = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const track = await findTrackBySlug(req);

    sendItem(res, track);
  }
);

// POST /systems/:systemSlug/tracks: a new track goes last unless the body sets its order
exports.createTrack = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const systemId = await findSystemId(req);
    const last = await Track.findOne({ system: systemId }, 'order', { skipPopulation: true }).sort({ order: -1 });

    const track = new Track({
      order: last ? last.order + 1 : 0,
      ...pickTrackFields(req.body, new Set()),
      system: systemId
    });
    await saveTrack(track);

    sendItem(res, await Track.findById(track._id), 201);
  }
);

// PATCH /systems/:systemSlug/tracks/:trackSlug: sent thresholds replace the track's list
exports.updateTrack = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    // Unpopulated, so threshold conditions are ids when saved back
    const track = await findTrackBySlug(req, { skipPopulation: true });
    const thresholdIds = new Set<string>(track.thresholds.map((threshold: { _id: Types.ObjectId }) => threshold._id.toString()));

    track.set(pickTrackFields(req.body, thresholdIds));
    await saveTrack(track);

    sendItem(res, await Track.findById(track._id));
  }
);

// DELETE /systems/:systemSlug/tracks/:trackSlug
exports.deleteTrack = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const track = await findTrackBySlug(req, { skipPopulation: true });
    await track.deleteOne();

    sendDeleted(res);
  }
);
