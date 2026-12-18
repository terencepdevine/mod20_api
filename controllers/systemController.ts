import { Request, Response, NextFunction } from 'express';
import mongoose, { Types } from 'mongoose';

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

// Utils
import { seedSystemLists } from '../utils/seedSystemLists';
import { seedAbilitiesAndSkills } from '../utils/seedAbilitiesAndSkills';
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
 * Creates languages for a system and returns their IDs
 */
const createSystemLanguages = async (languages: any[], systemId: string): Promise<string[]> => {
  if (!languages || !Array.isArray(languages)) return [];

  const languageIds = [];

  for (let i = 0; i < languages.length; i++) {
    const languageData = languages[i];
    if (languageData.name && languageData.name.trim()) {
      const language = await Language.create({
        name: languageData.name.trim(),
        description: languageData.description || '',
        system: systemId,
        order: languageData.order !== undefined ? languageData.order : i
      });
      languageIds.push(language._id);
    }
  }

  return languageIds;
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
  const languages = gameplay?.languages;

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
    // Abilities and skills are seeded below and edited through their own
    // endpoints; languages are created below
    abilities: [],
    skills: [],
    languages: []
  };

  // Create the system first
  const system = await System.create(systemData);

  // Seed the system's lists (creature types, sizes, ...) with 5e defaults
  await seedSystemLists(system._id);

  // Seed the 5e abilities and skills (edited at /systems/:slug/abilities and /skills)
  await seedAbilitiesAndSkills(system._id);

  // Handle languages creation if provided
  if (languages && Array.isArray(languages)) {
    const languageIds = await createSystemLanguages(languages, system._id);
    if (languageIds.length > 0) {
      if (!system.gameplay) system.gameplay = {};
      system.gameplay.languages = languageIds;
    }
  }

  // Save if we added languages
  if (languages && languages.length > 0) {
    await system.save();
  }

  // Read it back: seeding wrote abilities and skills straight to the database,
  // and the find hook populates everything the response needs
  const created = await System.findById(system._id);

  res.status(201).json({
    status: 'success',
    data: created
  });
});

exports.updateSystem = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const { gameplay, introduction, guide, ...systemUpdates } = req.body;
  const languages = gameplay?.languages;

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

  // Handle languages update if provided
  if (languages && Array.isArray(languages)) {
    const languageIds = [];

    // Get current languages for comparison
    const currentLanguages = await Language.find({ system: existingSystem._id });
    const currentLanguageIds = currentLanguages.map((language: any) => language._id.toString());

    // Process each language in the submitted list
    for (let i = 0; i < languages.length; i++) {
      const languageData = languages[i];
      if (languageData.id && currentLanguageIds.includes(languageData.id.toString())) {
        // Update existing language
        await Language.findByIdAndUpdate(languageData.id, {
          name: languageData.name?.trim(),
          description: languageData.description || '',
          order: languageData.order !== undefined ? languageData.order : i
        });
        languageIds.push(languageData.id);
      } else if (languageData.name && languageData.name.trim()) {
        // Create new language
        const newLanguage = await Language.create({
          name: languageData.name.trim(),
          description: languageData.description || '',
          system: existingSystem._id,
          order: languageData.order !== undefined ? languageData.order : i
        });
        languageIds.push(newLanguage._id);
      }
    }

    // Find languages that were removed
    const newLanguageIds = languageIds.map((id: any) => id.toString());
    const languagesToDelete = currentLanguageIds.filter((id: string) => !newLanguageIds.includes(id));

    if (languagesToDelete.length > 0) {
      // Delete the removed languages (races hold languages as lore text, not references)
      await Language.deleteMany({ _id: { $in: languagesToDelete } });
    }

    // Update the system's gameplay.languages array
    systemUpdates.gameplay.languages = languageIds;
  }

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
      system = await System.findOneAndUpdate(
        { slug: req.params.systemSlug },
        systemUpdates,
        { new: true, runValidators: true, session }
      );
      if (maxLevelChanged) {
        await fitRoleColumns(existingSystem._id, gameplaySettings.maxLevel, session);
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
      name: 'Backgrounds',
      slug: 'backgrounds',
      children: []
    },
    {
      name: getPluralLabel(system.labels, 'equipment'),
      slug: 'equipment',
      children: []
    }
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