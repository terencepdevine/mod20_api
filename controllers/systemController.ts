import { Request, Response, NextFunction } from 'express';
import mongoose, { ClientSession, Types } from 'mongoose';
import { ProficiencyGrantInput } from '@mod20/types';

// Models
const System = require('../models/systemModel');
const SystemCharacter = require('../models/systemCharacterModel');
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
import { seedAbilitiesAndSkills } from '../utils/seedAbilitiesAndSkills';
import { seedLanguages } from '../utils/seedLanguages';
import { seedPowerSystems } from '../utils/seedPowerSystems';
import { fitPowerSystemTables } from '../utils/powerSystemInput';
import { parseSystemLanguages } from '../utils/languageInput';
import { replaceSystemCollection } from '../utils/replaceSystemCollection';
import { LANGUAGE_REFERENCES } from '../utils/systemListRefs';
import { deleteSystemMedia } from '../utils/mediaFiles';
import { getPluralLabel, parseSystemLabels } from '../utils/systemLabels';
import { fitRoleColumns, parseGameplaySettings, renameDistanceUnit } from '../utils/systemGameplay';
import { assertNothingAboveLevel } from '../utils/levelLimits';
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');
const factory = require('./handlerFactory');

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
  startingLanguages: ProficiencyGrantInput[] | undefined
) => {
  const items = await parseSystemLanguages(raw, systemId);
  if (startingLanguages) {
    const kept = new Set(items.map((item) => item.id).filter(Boolean));
    const used = startingLanguages.flatMap((grant) => grant.options).filter((id) => !kept.has(id));
    if (used.length) {
      const names = (await Language.find({ _id: { $in: used } }, 'name')).map(
        (language: { name: string }) => `"${language.name}"`
      );
      throw new AppError(`Can't remove languages that are in use. ${names.join(', ')} in the starting languages.`, 400);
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


/**
 * Cascade delete all system-related data
 */
const cascadeDeleteSystemData = async (systemId: string, characterId?: string): Promise<void> => {
  // Delete all system-related data in parallel for better performance
  await Promise.all([
    Role.deleteMany({ system: systemId }),
    Subrole.deleteMany({ system: systemId }),
    Race.deleteMany({ system: systemId }),
    Ability.deleteMany({ system: systemId }),
    Skill.deleteMany({ system: systemId }),
    Language.deleteMany({ system: systemId }),
    Feature.deleteMany({ system: systemId }),
    Trait.deleteMany({ system: systemId }),
    SystemListItem.deleteMany({ system: systemId }),
    Track.deleteMany({ system: systemId }),
    Equipment.deleteMany({ system: systemId }),
    // Feat and background features go with the system's features above
    Feat.deleteMany({ system: systemId }),
    Background.deleteMany({ system: systemId }),
    PowerSystem.deleteMany({ system: systemId }),
    Power.deleteMany({ system: systemId }),
    // Image and Pdf records plus their files on disk
    deleteSystemMedia(systemId),
    characterId ? SystemCharacter.deleteOne({ _id: characterId }) : Promise.resolve()
  ]);
};

// =============================================================================
// SYSTEM CRUD OPERATIONS
// =============================================================================

exports.getAllSystems = factory.getAll(System);

exports.getSystem = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const system = await System.findOne({ slug: req.params.systemSlug });
  
  if (!system) {
    return next(new AppError('No System found with that Slug', 404));
  }

  res.status(200).json({
    status: 'success',
    data: system
  });
});

exports.createSystem = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const { gameplay, ...systemData } = req.body;

  // Display names: only labels that are set are stored
  if (systemData.labels !== undefined) {
    const labels = parseSystemLabels(systemData.labels);
    if (labels) systemData.labels = labels;
    else delete systemData.labels;
  }

  // Ensure nested sections exist with defaults
  if (!systemData.introduction) systemData.introduction = {};
  if (!systemData.gameplay) systemData.gameplay = {};
  if (!systemData.guide) systemData.guide = {};

  // Max level and proficiency bonus; the hit point ability is seeded below
  const gameplaySettings = await parseGameplaySettings(gameplay, {});

  // Gameplay settings (with their defaults: 5e coins, feet and pounds, ...)
  // over anything else sent
  systemData.gameplay = {
    ...systemData.gameplay,
    ...gameplay,
    ...gameplaySettings,
    hitPointAbility: null, // seeded with the abilities
    // Abilities, skills, languages and starting languages are seeded below.
    // Abilities and skills are edited through their own endpoints,
    // languages through a system update.
    abilities: [],
    skills: [],
    languages: [],
    startingLanguages: []
  };

  // Create the system first
  const system = await System.create(systemData);

  // Seed the system's lists (creature types, sizes, ...) with 5e defaults
  await seedSystemLists(system._id);

  // Seed the 5e abilities and skills (edited at /systems/:slug/abilities and /skills)
  await seedAbilitiesAndSkills(system._id);

  // Seed the 2024 languages in their categories (after the lists) and the
  // starting languages
  await seedLanguages(system._id);

  // Seed the 5e Spellcasting power system, its tables fitted to the max level
  await seedPowerSystems(system._id, gameplaySettings.maxLevel);

  // Read it back: seeding wrote abilities, skills and languages straight to the database,
  // and the find hook populates everything the response needs
  const created = await System.findById(system._id);

  res.status(201).json({
    status: 'success',
    data: created
  });
});

exports.updateSystem = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const { gameplay, introduction, guide, ...systemUpdates } = req.body;

  // Find the existing system, unpopulated: its gameplay id lists are kept as
  // they are (abilities and skills are saved through their own endpoints)
  const existingSystem = await System.findOne(
    { slug: req.params.systemSlug },
    null,
    { skipPopulation: true }
  );
  if (!existingSystem) {
    return next(new AppError('No System found with that Slug', 404));
  }

  // Handle introduction updates (merge with existing)
  if (introduction) {
    systemUpdates.introduction = {
      ...existingSystem.introduction?.toObject(),
      ...introduction
    };
  }

  // Handle gameplay updates (will be built up below)
  if (!systemUpdates.gameplay) systemUpdates.gameplay = {};

  // Preserve existing gameplay fields if not being updated
  if (existingSystem.gameplay) {
    systemUpdates.gameplay = {
      ...existingSystem.gameplay.toObject(),
      ...systemUpdates.gameplay
    };
  }

  // Max level, proficiency bonus and hit point ability. The bonus follows a
  // max level change unless one is sent.
  const gameplaySettings = await parseGameplaySettings(gameplay, existingSystem.gameplay ?? {}, existingSystem._id);
  // Lowering the max level is refused while anything sits above it
  if (gameplaySettings.maxLevel < (existingSystem.gameplay?.maxLevel ?? gameplaySettings.maxLevel)) {
    await assertNothingAboveLevel(existingSystem._id, gameplaySettings.maxLevel);
  }
  Object.assign(systemUpdates.gameplay, gameplaySettings);

  // Handle guide updates
  if (guide) {
    systemUpdates.guide = {
      ...existingSystem.guide,
      ...guide
    };
  }

  // The whole language list, when sent: saved in the transaction below
  const saveLanguages =
    gameplay?.languages !== undefined
      ? await prepareLanguages(gameplay.languages, existingSystem._id, gameplaySettings.startingLanguages)
      : null;

  // Display names replace the stored ones; none set removes them
  if (systemUpdates.labels !== undefined) {
    const labels = parseSystemLabels(systemUpdates.labels);
    if (labels) {
      systemUpdates.labels = labels;
    } else {
      delete systemUpdates.labels;
      systemUpdates.$unset = { labels: '' };
    }
  }

  // Manually set updatedAt timestamp
  systemUpdates.updatedAt = new Date();

  // Update the system. A max level change also fits every role's class table
  // columns to it, in the same transaction.
  const maxLevelChanged = gameplaySettings.maxLevel !== existingSystem.gameplay?.maxLevel;
  // A new distance unit abbreviation is rewritten into distance columns too
  const oldDistanceUnit = existingSystem.gameplay?.units?.distance?.abbreviation;
  const newDistanceUnit = gameplaySettings.units.distance.abbreviation;
  let system;
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      if (saveLanguages) systemUpdates.gameplay.languages = await saveLanguages(session);
      system = await System.findOneAndUpdate(
        { slug: req.params.systemSlug },
        systemUpdates,
        { new: true, runValidators: true, session }
      );
      if (maxLevelChanged) {
        await fitRoleColumns(existingSystem._id, gameplaySettings.maxLevel, session);
        await fitPowerSystemTables(existingSystem._id, gameplaySettings.maxLevel, session);
      }
      if (oldDistanceUnit && oldDistanceUnit !== newDistanceUnit) {
        await renameDistanceUnit(existingSystem._id, oldDistanceUnit, newDistanceUnit, session);
      }
    });
  } finally {
    await session.endSession();
  }

  res.status(200).json({
    status: 'success',
    data: system
  });
});

exports.deleteSystem = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const { systemSlug } = req.params;
  
  // Find the system by slug (only its own fields are needed)
  const system = await System.findOne({ slug: systemSlug }, null, { skipPopulation: true });
  if (!system) {
    return next(new AppError('No System found with that slug', 404));
  }

  // Cascade delete all related data, then the system itself.
  // Failures reach the global error handler with their real cause.
  await cascadeDeleteSystemData(system._id, system.character);
  await System.deleteOne({ _id: system._id });

  res.status(204).json({
    status: 'success',
    data: null
  });
});

// =============================================================================
// SYSTEM NAVIGATION AND CHARACTER DATA
// =============================================================================

exports.getSystemNavigation = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const system = await System.findOne({ slug: req.params.systemSlug }).select(
    'name character slug id labels'
  );

  if (!system) {
    return next(new AppError('No System found with that Slug', 404));
  }

  // Organize races into hierarchical structure (parent races with variant children)
  const parentRaces = system.character.races.filter((race: any) => !race.parentRace);
  const variantRaces = system.character.races.filter((race: any) => race.parentRace);

  const racesWithVariants = parentRaces.map((parentRace: any) => {
    const variants = variantRaces
      .filter((variant: any) => {
        // Handle both populated objects and string IDs
        const parentRaceId = variant.parentRace?._id?.toString() || variant.parentRace?.toString();
        return parentRaceId === parentRace._id.toString();
      })
      .map((variant: any) => ({
        name: variant.name,
        slug: variant.slug
      }));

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
      children: system.character.roles.map((role: any) => {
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

  res.status(200).json({
    status: 'success',
    data: {
      system: system.name,
      systemSlug: system.slug,
      systemId: system.id,
      navigation
    }
  });
});

exports.getSystemCharacter = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const system = await System.findById(req.params.systemId).select(
    'name id character'
  );

  if (!system) {
    return next(new AppError('No System found with that ID', 404));
  }

  res.status(200).json({
    status: 'success',
    data: {
      breadcrumbs: {
        system: {
          name: system.name,
          id: system.id
        }
      },
      character: system.character
    }
  });
});

exports.getSystemIntroduction = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const system = await System.findOne({ slug: req.params.systemSlug });

  if (!system) {
    return next(new AppError('No System found with that Slug', 404));
  }

  res.status(200).json({
    status: 'success',
    data: system
  });
});