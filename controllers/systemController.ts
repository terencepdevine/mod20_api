import { Request, Response, NextFunction } from 'express';
import { ClientSession, Types } from 'mongoose';
import { parseSystemInput } from '../utils/systemInput';
import { atField } from '../utils/fieldErrors';
import { TempKeys } from '../utils/tempKeys';
import { ProficiencyGrantInput } from '@mod20/types';

// Models
const System = require('../models/systemModel');
const Ability = require('../models/abilityModel');
const Skill = require('../models/skillModel');
const Language = require('../models/languageModel');
const Role = require('../models/roleModel');
const Subrole = require('../models/subroleModel');
const Race = require('../models/raceModel');
const Feature = require('../models/featureModel');
const Trait = require('../models/traitModel');
const SystemListItem = require('../models/systemListItemModel');
const Track = require('../models/trackModel');
const Equipment = require('../models/equipmentModel');
const Feat = require('../models/featModel');
const Background = require('../models/backgroundModel');
const PowerSystem = require('../models/powerSystemModel');
const Power = require('../models/powerModel');

// Utils
import { seedSystemLists } from '../utils/seedSystemLists';
import { RECHARGE_LONG_REST, RECHARGE_SHORT_REST } from '../utils/systemListKinds';
import { seedAbilitiesAndSkills } from '../utils/seedAbilitiesAndSkills';
import { seedLanguages } from '../utils/seedLanguages';
import { seedPowerSystems } from '../utils/seedPowerSystems';
import { fitPowerSystemTables } from '../utils/powerSystemInput';
import { parseSystemLanguages } from '../utils/languageInput';
import { replaceSystemCollection } from '../utils/replaceSystemCollection';
import { LANGUAGE_REFERENCES } from '../utils/systemListRefs';
import { deleteSystemMediaRecords, MediaFiles, removeMediaFiles } from '../utils/mediaFiles';
import { inTransaction } from '../utils/transaction';
import { getPluralLabel } from '../utils/systemLabels';
import { fitRoleColumns, renameDistanceUnit } from '../utils/systemGameplay';
import { assertNothingAboveLevel } from '../utils/levelLimits';
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');
import { sendItem, sendDeleted } from '../utils/respond';
import { findList, ListOptions, parseListQuery, sendListResult } from '../utils/listQuery';

// =============================================================================
// UTILITY FUNCTIONS
// =============================================================================

/**
 * Validates a system update's languages and starting languages, and returns
 * what the update's transaction saves. A language left out of the list is
 * removed unless something uses it. When the update also sends starting
 * languages, those replace the stored ones, so a removed language is checked
 * against the new ones instead.
 */
const prepareLanguages = async (
  raw: unknown,
  systemId: Types.ObjectId,
  startingLanguages: ProficiencyGrantInput[] | undefined,
  keys: TempKeys
) => {
  const items = await atField('gameplay.languages', () => parseSystemLanguages(raw, systemId, keys));
  if (startingLanguages) {
    // Kept languages, and new ones (by their key's id)
    const kept = new Set(items.flatMap((item) => [item.id, item.newId]).filter(Boolean));
    const used = startingLanguages.flatMap((grant) => grant.options).filter((id) => !kept.has(id));
    if (used.length) {
      const names = (await Language.find({ _id: { $in: used } }, 'name')).map(
        (language: { name: string }) => `"${language.name}"`
      );
      throw new AppError(`Can't remove languages that are in use. ${names.join(', ')} in the starting languages.`, 400, 'gameplay.languages');
    }
  }
  const references = startingLanguages
    ? LANGUAGE_REFERENCES.filter((reference) => reference.modelName !== 'System')
    : LANGUAGE_REFERENCES;

  return (session: ClientSession): Promise<Types.ObjectId[]> =>
    replaceSystemCollection({
      model: Language,
      systemId,
      items,
      references,
      systemField: 'gameplay.languages',
      optionalFields: (item) => ({ category: item.category }),
      session
    });
};


// Everything that belongs to a system (feat and background features are among
// the system's features)
const SYSTEM_DATA_MODELS = [
  Role,
  Subrole,
  Race,
  Ability,
  Skill,
  Language,
  Feature,
  Trait,
  SystemListItem,
  Track,
  Equipment,
  Feat,
  Background,
  PowerSystem,
  Power
];

/**
 * Deletes a system and everything that belongs to it in the session's
 * transaction, and returns its media files to remove once that's saved
 */
const deleteSystemData = async (systemId: Types.ObjectId, session: ClientSession): Promise<MediaFiles> => {
  for (const Model of SYSTEM_DATA_MODELS) await Model.deleteMany({ system: systemId }, { session });
  const files = await deleteSystemMediaRecords(systemId, session);
  await System.deleteOne({ _id: systemId }, { session });
  return files;
};

// =============================================================================
// SYSTEM CRUD OPERATIONS
// =============================================================================

const SYSTEM_LIST: ListOptions = {
  sortFields: { name: 'name', createdAt: 'createdAt', updatedAt: 'updatedAt' },
  defaultSort: { name: 1 }
};

interface StoredSystemRow {
  _id: Types.ObjectId;
  name: string;
  slug: string;
  introduction?: { excerpt?: string; thumbnailImageId?: string };
}

/**
 * GET /systems: summaries (SystemListSummary), by name, with ?search=,
 * ?sort=, ?limit= and ?page=
 */
exports.getAllSystems = catchAsync(async (req: Request, res: Response) => {
  const list = parseListQuery(req.query as Record<string, unknown>, SYSTEM_LIST);
  const result = await findList<StoredSystemRow>(System, {}, list, (where) =>
    System.find(where, 'name slug introduction.excerpt introduction.thumbnailImageId', { skipPopulation: true }).lean()
  );
  const records = result.records.map((system) => ({
    id: String(system._id),
    name: system.name,
    slug: system.slug,
    excerpt: system.introduction?.excerpt,
    thumbnailImageId: system.introduction?.thumbnailImageId
  }));

  sendListResult(res, { ...result, records });
});

exports.getSystem = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const system = await System.findOne({ slug: req.params.systemSlug });
  
  if (!system) {
    return next(new AppError('No System found with that Slug', 404));
  }

  sendItem(res, system);
});

exports.createSystem = catchAsync(async (req: Request, res: Response) => {
  // The id is made here: a new system has no media library yet, so it can't
  // point at images (any image id fails the check)
  const systemId = new Types.ObjectId();
  const { set, gameplay } = await parseSystemInput(req.body, systemId, null);

  // The system and everything seeded for it are saved together, so a failure
  // can't leave a half-filled system
  await inTransaction(async (session) => {
    await new System({
      _id: systemId,
      ...set,
      introduction: set.introduction ?? {},
      guide: {},
      // Gameplay settings with their defaults (5e coins, feet and pounds, ...).
      // The hit point ability, abilities, skills, languages and starting
      // languages are seeded below; abilities and skills are edited through
      // their own endpoints, languages through a system update.
      gameplay: { ...gameplay, hitPointAbility: null, abilities: [], skills: [], languages: [], startingLanguages: [] }
    }).save({ session });

    // Seed the system's lists (creature types, sizes, recharges, ...) with 5e defaults
    const lists = await seedSystemLists(systemId, session);

    // Seed the 5e abilities and skills (edited at /systems/:slug/abilities and /skills)
    await seedAbilitiesAndSkills(systemId, session);

    // Seed the 2024 languages in their categories (after the lists) and the
    // starting languages
    await seedLanguages(systemId, session);

    // Seed the 5e Spellcasting power system, its tables fitted to the max level
    // and restored by the recharges just seeded
    const recharges = lists.ids.recharges!;
    await seedPowerSystems(
      systemId,
      gameplay.maxLevel,
      { longRest: recharges.get(RECHARGE_LONG_REST)!, shortRest: recharges.get(RECHARGE_SHORT_REST)! },
      session
    );
  });

  // Read it back: seeding wrote abilities, skills and languages straight to the database,
  // and the find hook populates everything the response needs
  const created = await System.findById(systemId);

  sendItem(res, created, 201);
});

exports.updateSystem = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  // The existing system, unpopulated: its gameplay id lists are kept as they
  // are (abilities and skills are saved through their own endpoints)
  const existingSystem = await System.findOne(
    { slug: req.params.systemSlug },
    null,
    { skipPopulation: true }
  );
  if (!existingSystem) {
    return next(new AppError('No System found with that Slug', 404));
  }

  // Only the SystemInput fields; the gameplay settings merged over the stored
  // ones (the proficiency bonus follows a max level change unless one is sent)
  const changes = await parseSystemInput(req.body, existingSystem._id, {
    introduction: existingSystem.introduction?.toObject(),
    gameplay: existingSystem.gameplay ?? {}
  });
  const gameplaySettings = changes.gameplay;
  // Lowering the max level is refused while anything sits above it
  if (gameplaySettings.maxLevel < (existingSystem.gameplay?.maxLevel ?? gameplaySettings.maxLevel)) {
    await assertNothingAboveLevel(existingSystem._id, gameplaySettings.maxLevel);
  }

  // The whole language list, when sent: saved in the transaction below
  const saveLanguages =
    changes.languages !== undefined
      ? await prepareLanguages(changes.languages, existingSystem._id, gameplaySettings.startingLanguages, changes.languageKeys ?? new Map())
      : null;

  const gameplayUpdate: Record<string, unknown> = { ...existingSystem.gameplay?.toObject(), ...gameplaySettings };
  const systemUpdates = {
    ...changes.set,
    gameplay: gameplayUpdate,
    updatedAt: new Date(),
    ...(changes.unsetLabels && { $unset: { labels: '' } })
  };

  // Update the system. A max level change also fits every role's class table
  // columns to it, in the same transaction.
  const maxLevelChanged = gameplaySettings.maxLevel !== existingSystem.gameplay?.maxLevel;
  // A new distance unit abbreviation is rewritten into distance columns too
  const oldDistanceUnit = existingSystem.gameplay?.units?.distance?.abbreviation;
  const newDistanceUnit = gameplaySettings.units.distance.abbreviation;
  const system = await inTransaction(async (session) => {
    if (saveLanguages) gameplayUpdate.languages = await saveLanguages(session);
    const updated = await System.findOneAndUpdate(
      { _id: existingSystem._id },
      systemUpdates,
      { returnDocument: 'after', runValidators: true, session }
    );
    if (maxLevelChanged) {
      await fitRoleColumns(existingSystem._id, gameplaySettings.maxLevel, session);
      await fitPowerSystemTables(existingSystem._id, gameplaySettings.maxLevel, session);
    }
    if (oldDistanceUnit && oldDistanceUnit !== newDistanceUnit) {
      await renameDistanceUnit(existingSystem._id, oldDistanceUnit, newDistanceUnit, session);
    }
    return updated;
  });

  sendItem(res, system);
});

exports.deleteSystem = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const { systemSlug } = req.params;
  
  // Find the system by slug (only its own fields are needed)
  const system = await System.findOne({ slug: systemSlug }, null, { skipPopulation: true });
  if (!system) {
    return next(new AppError('No System found with that slug', 404));
  }

  // Its data, then the system itself, all or nothing; the files go once
  // that's saved. Failures reach the global error handler with their real cause.
  const files = await inTransaction((session) => deleteSystemData(system._id, session));
  await removeMediaFiles(files);

  sendDeleted(res);
});

// =============================================================================
// SYSTEM NAVIGATION
// =============================================================================

exports.getSystemNavigation = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const system = await System.findOne(
    { slug: req.params.systemSlug },
    'name slug labels backgroundImageId introduction.thumbnailImageId',
    { skipPopulation: true }
  );

  if (!system) {
    return next(new AppError('No System found with that Slug', 404));
  }

  // Roles and races, by name
  const [roles, races]: [
    Array<{ _id: Types.ObjectId; name: string; slug: string }>,
    Array<{ _id: Types.ObjectId; name: string; slug: string; parentRace: Types.ObjectId | null }>
  ] = await Promise.all([
    Role.find({ system: system._id }, 'name slug', { skipPopulation: true }).sort({ name: 1 }).lean(),
    Race.find({ system: system._id }, 'name slug parentRace', { skipPopulation: true }).sort({ name: 1 }).lean()
  ]);

  // Base races, each with its subraces under it
  const racesWithVariants = races
    .filter((race) => !race.parentRace)
    .map((parentRace) => {
      const variants = races
        .filter((variant) => variant.parentRace?.equals(parentRace._id))
        .map((variant) => ({ name: variant.name, slug: variant.slug }));
      return {
        name: parentRace.name,
        slug: parentRace.slug,
        children: variants.length > 0 ? variants : undefined
      };
    });

  // Each role lists its subroles, by name
  const subroles: Array<{ name: string; slug: string; role: Types.ObjectId }> = await Subrole.find(
    { system: system._id },
    'name slug role',
    { skipPopulation: true }
  )
    .sort({ name: 1 })
    .lean();

  // Backgrounds, by name
  const backgrounds: Array<{ name: string; slug: string }> = await Background.find(
    { system: system._id },
    'name slug',
    { skipPopulation: true }
  )
    .sort({ name: 1 })
    .lean();

  // Power systems, in display order, each its own section named by its
  // powers ("Spells", "Programs") and leading to their index
  const powerSystems: Array<{ slug: string; labels: { power: { plural: string } } }> = await PowerSystem.find(
    { system: system._id },
    'slug labels.power'
  )
    .sort({ order: 1, name: 1 })
    .lean();

  const navigation = [
    {
      name: 'Introduction',
      slug: '',
      children: []
    },
    {
      name: getPluralLabel(system.labels, 'role'),
      slug: 'roles',
      children: roles.map((role) => {
        const children = subroles
          .filter((subrole) => subrole.role.equals(role._id))
          .map((subrole) => ({ name: subrole.name, slug: subrole.slug }));
        return {
          name: role.name,
          slug: role.slug,
          children: children.length > 0 ? children : undefined
        };
      })
    },
    {
      name: getPluralLabel(system.labels, 'race'),
      slug: 'races',
      children: racesWithVariants
    },
    {
      name: getPluralLabel(system.labels, 'background'),
      slug: 'backgrounds',
      children: backgrounds.map((background) => ({ name: background.name, slug: background.slug }))
    },
    {
      name: getPluralLabel(system.labels, 'equipment'),
      slug: 'equipment',
      children: []
    },
    {
      name: getPluralLabel(system.labels, 'feat'),
      slug: 'feats',
      children: []
    },
    ...powerSystems.map((powerSystem) => ({
      name: powerSystem.labels.power.plural,
      slug: `powers/${powerSystem.slug}`,
      children: []
    }))
  ];

  // With the images the page header shows (their details are added on the way out)
  sendItem(res, {
    system: system.name,
    systemSlug: system.slug,
    systemId: system.id,
    ...(system.backgroundImageId && { backgroundImageId: system.backgroundImageId }),
    ...(system.introduction?.thumbnailImageId && { thumbnailImageId: system.introduction.thumbnailImageId }),
    navigation
  });
});

exports.getSystemIntroduction = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const system = await System.findOne({ slug: req.params.systemSlug });

  if (!system) {
    return next(new AppError('No System found with that Slug', 404));
  }

  sendItem(res, system);
});