import { Request, Response, NextFunction } from 'express';
import { Types } from 'mongoose';

// Models
const System = require('../models/systemModel');
const SystemCharacter = require('../models/systemCharacterModel');
const Ability = require('../models/abilityModel');
const Skill = require('../models/skillModel');
const Language = require('../models/languageModel');
const Role = require('../models/roleModel');
const Race = require('../models/raceModel');
const Feature = require('../models/featureModel');
const Trait = require('../models/traitModel');
const SystemListItem = require('../models/systemListItemModel');

// Utils
import { seedSystemLists } from '../utils/seedSystemLists';
import { deleteSystemMedia } from '../utils/mediaFiles';
import { findItemsInUse, SKILL_REFERENCES } from '../utils/systemListRefs';
import { parseSystemLabels } from '../utils/systemLabels';
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');
const factory = require('./handlerFactory');

// =============================================================================
// UTILITY FUNCTIONS
// =============================================================================

/**
 * Creates abilities for a system and returns their IDs
 */
const createSystemAbilities = async (abilities: any[], systemId: string): Promise<{ ids: string[], idMap: Map<string, string> }> => {
  if (!abilities || !Array.isArray(abilities)) return { ids: [], idMap: new Map() };
  
  const abilityIds = [];
  const idMap = new Map<string, string>(); // Maps frontend temp IDs to MongoDB ObjectIds
  
  for (let i = 0; i < abilities.length; i++) {
    const abilityData = abilities[i];
    if (abilityData.name && abilityData.name.trim()) {
      const ability = await Ability.create({
        name: abilityData.name.trim(),
        description: abilityData.description || '',
        abbr: abilityData.abbr || '',
        system: systemId,
        order: abilityData.order !== undefined ? abilityData.order : i
      });
      abilityIds.push(ability._id);
      
      // Map the frontend temp ID to the real MongoDB ObjectId
      if (abilityData.id) {
        idMap.set(abilityData.id, ability._id.toString());
      }
    }
  }
  
  return { ids: abilityIds, idMap };
};

/**
 * Creates skills for a system and returns their IDs
 */
const createSystemSkills = async (skills: any[], systemId: string, abilityIdMap: Map<string, string>): Promise<string[]> => {
  if (!skills || !Array.isArray(skills)) return [];
  
  const skillIds = [];
  
  for (const skillData of skills) {
    if (skillData.name && skillData.name.trim()) {
      // Convert frontend ability ID to MongoDB ObjectId using the mapping
      let relatedAbilityId = null;
      if (skillData.relatedAbility) {
        // Check if it's a temp ID that needs mapping
        const mappedId = abilityIdMap.get(skillData.relatedAbility);
        relatedAbilityId = mappedId || skillData.relatedAbility;
      }
      
      const skill = await Skill.create({
        name: skillData.name.trim(),
        description: skillData.description || '',
        relatedAbility: relatedAbilityId,
        system: systemId
      });
      skillIds.push(skill._id);
    }
  }
  
  return skillIds;
};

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
    Race.deleteMany({ system: systemId }),
    Ability.deleteMany({ system: systemId }),
    Skill.deleteMany({ system: systemId }),
    Language.deleteMany({ system: systemId }),
    Feature.deleteMany({ system: systemId }),
    Trait.deleteMany({ system: systemId }),
    SystemListItem.deleteMany({ system: systemId }),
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
  const abilities = gameplay?.abilities;
  const skills = gameplay?.skills;
  const languages = gameplay?.languages;

  // Display names: only labels that are set are stored
  if (systemData.labels !== undefined) {
    const labels = parseSystemLabels(systemData.labels);
    if (labels) systemData.labels = labels;
    else delete systemData.labels;
  }

  // Ensure nested sections exist with defaults
  if (!systemData.introduction) systemData.introduction = {};
  if (!systemData.gameplay) systemData.gameplay = { mentalSystem: { enabled: false } };
  if (!systemData.guide) systemData.guide = {};

  // Merge gameplay data if provided
  if (gameplay) {
    systemData.gameplay = {
      ...systemData.gameplay,
      ...gameplay,
      abilities: [], // Will be populated below
      skills: [], // Will be populated below
      languages: [] // Will be populated below
    };
  }

  // Create the system first
  const system = await System.create(systemData);

  // Seed the system's lists (creature types, sizes, ...) with 5e defaults
  await seedSystemLists(system._id);

  // Handle abilities creation if provided
  let abilityIdMap = new Map<string, string>();
  if (abilities && Array.isArray(abilities)) {
    const { ids: abilityIds, idMap } = await createSystemAbilities(abilities, system._id);
    abilityIdMap = idMap;
    if (abilityIds.length > 0) {
      if (!system.gameplay) system.gameplay = { mentalSystem: { enabled: false } };
      system.gameplay.abilities = abilityIds;
    }
  }

  // Handle skills creation if provided (must happen after abilities for ID mapping)
  if (skills && Array.isArray(skills)) {
    const skillIds = await createSystemSkills(skills, system._id, abilityIdMap);
    if (skillIds.length > 0) {
      if (!system.gameplay) system.gameplay = { mentalSystem: { enabled: false } };
      system.gameplay.skills = skillIds;
    }
  }

  // Handle languages creation if provided
  if (languages && Array.isArray(languages)) {
    const languageIds = await createSystemLanguages(languages, system._id);
    if (languageIds.length > 0) {
      if (!system.gameplay) system.gameplay = { mentalSystem: { enabled: false } };
      system.gameplay.languages = languageIds;
    }
  }

  // Save if we added abilities, skills, or languages
  if ((abilities && abilities.length > 0) || (skills && skills.length > 0) || (languages && languages.length > 0)) {
    await system.save();
  }

  // Populate abilities, skills, and languages for response
  await system.populate([
    {
      path: 'gameplay.abilities',
      options: { sort: { order: 1 } }
    },
    {
      path: 'gameplay.skills',
      select: 'name description relatedAbility'
    },
    {
      path: 'gameplay.languages',
      options: { sort: { order: 1 } }
    }
  ]);

  res.status(201).json({
    status: 'success',
    data: system
  });
});

exports.updateSystem = catchAsync(async (req: Request, res: Response, next: NextFunction) => {
  const { gameplay, introduction, guide, ...systemUpdates } = req.body;
  const abilities = gameplay?.abilities;
  const skills = gameplay?.skills;
  const languages = gameplay?.languages;

  // Find the existing system
  const existingSystem = await System.findOne({ slug: req.params.systemSlug });
  if (!existingSystem) {
    return next(new AppError('No System found with that Slug', 404));
  }

  // Skills left out of the update are deleted, unless a race or role uses them
  if (Array.isArray(skills)) {
    const keptIds = skills
      .map((skill: { id?: unknown }) => skill?.id?.toString())
      .filter((id: string | undefined): id is string => !!id && Types.ObjectId.isValid(id));
    const removed = await Skill.find(
      { system: existingSystem._id, _id: { $nin: keptIds } },
      'name',
      { skipPopulation: true }
    );
    const inUse = await findItemsInUse(SKILL_REFERENCES, removed);
    if (inUse.length) {
      return next(new AppError(`Can't remove skills that are in use. ${inUse.join('. ')}.`, 400));
    }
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

  // Handle mental system updates
  if (gameplay?.mentalSystem) {
    systemUpdates.gameplay.mentalSystem = {
      ...existingSystem.gameplay?.mentalSystem,
      ...gameplay.mentalSystem
    };
  }

  // Handle guide updates
  if (guide) {
    systemUpdates.guide = {
      ...existingSystem.guide,
      ...guide
    };
  }

  // Handle abilities update if provided
  let abilityIdMap = new Map<string, string>();

  // First, build a map of ALL existing abilities for the system (for skill references)
  const allExistingAbilities = await Ability.find({ system: existingSystem._id });
  allExistingAbilities.forEach((ability: any) => {
    abilityIdMap.set(ability._id.toString(), ability._id.toString());
  });

  if (abilities && Array.isArray(abilities)) {
    const abilityIds = [];

    // Get current abilities for comparison
    const currentAbilities = await Ability.find({ system: existingSystem._id });
    const currentAbilityIds = currentAbilities.map((ability: any) => ability._id.toString());

    // Process each ability in the submitted list
    for (let i = 0; i < abilities.length; i++) {
      const abilityData = abilities[i];

      if (abilityData.id && currentAbilityIds.includes(abilityData.id.toString())) {
        // Update existing ability (name, description, abbr, order) but preserve ObjectId
        await Ability.findByIdAndUpdate(abilityData.id, {
          name: abilityData.name?.trim(),
          order: abilityData.order !== undefined ? abilityData.order : i,
          description: abilityData.description || '',
          abbr: abilityData.abbr || ''
        });
        abilityIds.push(abilityData.id);
        // For existing abilities, the frontend ID should already be the real ObjectId
        abilityIdMap.set(abilityData.id, abilityData.id);
      } else if (abilityData.name && abilityData.name.trim()) {
        // Create new ability (for abilities without id or with invalid id)
        const newAbility = await Ability.create({
          name: abilityData.name.trim(),
          description: abilityData.description || '',
          abbr: abilityData.abbr || '',
          system: existingSystem._id,
          order: abilityData.order !== undefined ? abilityData.order : i
        });
        abilityIds.push(newAbility._id);
        // Map frontend temp ID to real ObjectId for new abilities
        if (abilityData.id) {
          abilityIdMap.set(abilityData.id, newAbility._id.toString());
        }
      }
    }

    // Find abilities that were removed
    const newAbilityIds = abilityIds.map((id: any) => id.toString());
    const abilitiesToDelete = currentAbilityIds.filter((id: string) => !newAbilityIds.includes(id));

    if (abilitiesToDelete.length > 0) {
      // Clean up references in roles before deleting abilities
      await Role.updateMany(
        { primaryAbility: { $in: abilitiesToDelete } },
        { $set: { primaryAbility: null } }
      );
      await Role.updateMany(
        { savingThrows: { $in: abilitiesToDelete } },
        { $pullAll: { savingThrows: abilitiesToDelete } }
      );

      // Delete the abilities
      await Ability.deleteMany({ _id: { $in: abilitiesToDelete } });
    }

    // Update the system's gameplay.abilities array
    systemUpdates.gameplay.abilities = abilityIds;
  }

  // Handle skills update if provided
  if (skills && Array.isArray(skills)) {
    const skillIds = [];

    // Get current skills for comparison
    const currentSkills = await Skill.find({ system: existingSystem._id });
    const currentSkillIds = currentSkills.map((skill: any) => skill._id.toString());

    // Process each skill in the submitted list
    for (const skillData of skills) {
      // Convert frontend ability ID to MongoDB ObjectId using the mapping
      let relatedAbilityId = null;
      if (skillData.relatedAbility) {
        const mappedId = abilityIdMap.get(skillData.relatedAbility);
        relatedAbilityId = mappedId || skillData.relatedAbility;
      }

      if (skillData.id && currentSkillIds.includes(skillData.id.toString())) {
        // Update existing skill
        await Skill.findByIdAndUpdate(skillData.id, {
          name: skillData.name?.trim(),
          description: skillData.description || '',
          relatedAbility: relatedAbilityId
        });
        skillIds.push(skillData.id); // This should already be a valid ObjectId string from existing skills
      } else if (skillData.name && skillData.name.trim()) {
        // Create new skill
        const newSkill = await Skill.create({
          name: skillData.name.trim(),
          description: skillData.description || '',
          relatedAbility: relatedAbilityId,
          system: existingSystem._id
        });
        skillIds.push(newSkill._id);
      }
    }

    // Find skills that were removed
    const newSkillIds = skillIds.map((id: any) => id.toString());
    const skillsToDelete = currentSkillIds.filter((id: string) => !newSkillIds.includes(id));

    if (skillsToDelete.length > 0) {
      // Delete the removed skills
      await Skill.deleteMany({ _id: { $in: skillsToDelete } });
    }

    // Update the system's gameplay.skills array
    systemUpdates.gameplay.skills = skillIds;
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

  // Update the system
  const system = await System.findOneAndUpdate(
    { slug: req.params.systemSlug },
    systemUpdates,
    {
      new: true,
      runValidators: true
    }
  ).populate([
    {
      path: 'gameplay.abilities',
      options: { sort: { order: 1 } }
    },
    {
      path: 'gameplay.skills',
      select: 'name description relatedAbility'
    },
    {
      path: 'gameplay.languages',
      options: { sort: { order: 1 } }
    }
  ]);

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
    'name character slug id'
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

  const navigation = [
    {
      name: 'Introduction',
      slug: '',
      children: []
    },
    {
      name: 'Roles',
      slug: 'roles',
      children: system.character.roles.map((role: any) => ({
        name: role.name,
        slug: role.slug
      }))
    },
    {
      name: 'Races',
      slug: 'races',
      children: racesWithVariants
    },
    {
      name: 'Backgrounds',
      slug: 'backgrounds',
      children: []
    },
    {
      name: 'Equipment',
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