import { Types } from 'mongoose';

const Feature = require('../models/featureModel');
const Feat = require('../models/featModel');
const Background = require('../models/backgroundModel');
const Race = require('../models/raceModel');
const Role = require('../models/roleModel');
const Subrole = require('../models/subroleModel');
const Trait = require('../models/traitModel');
const Power = require('../models/powerModel');
const AppError = require('./appError');
import { findPowerGrantUsers } from './powerGrantRefs';

/**
 * Something in a system that is gained at a level, so it must stay within the
 * system's max level. Each finds its own entries above a max level, named
 * for a message, e.g. 'Fighter: "Action Surge" (level 11)'.
 */
interface LevelUsage {
  label: string; // e.g. "Role features"
  findAbove: (systemId: Types.ObjectId, maxLevel: number) => Promise<string[]>;
}

const nameById = (docs: Array<{ _id: Types.ObjectId; name: string }>) => (id: Types.ObjectId) =>
  docs.find((doc) => doc._id.equals(id))?.name ?? 'Unknown';

const ROLE_FEATURES: LevelUsage = {
  label: 'Role features',
  findAbove: async (systemId, maxLevel) => {
    const features: Array<{ name: string; level: number; entity: Types.ObjectId }> = await Feature.find(
      { system: systemId, entityType: 'Role', level: { $gt: maxLevel } },
      'name level entity'
    ).sort({ level: 1 }).lean();
    if (!features.length) return [];
    const roleName = nameById(
      await Role.find({ _id: { $in: features.map((feature) => feature.entity) } }, 'name', { skipPopulation: true }).lean()
    );
    return features.map((feature) => `${roleName(feature.entity)}: "${feature.name}" (level ${feature.level})`);
  }
};

/**
 * Names the owners of role, subrole, feat and background features for
 * messages: "Fighter" for a role, "Fighter: Champion" for a subrole, "Feat:
 * Grappler" for a feat, "Background: Sage" for a background
 */
const featureOwnerNames = async (features: Array<{ entity: Types.ObjectId; entityType: string }>) => {
  const featName = nameById(
    await Feat.find(
      { _id: { $in: features.filter((f) => f.entityType === 'Feat').map((f) => f.entity) } },
      'name',
      { skipPopulation: true }
    ).lean()
  );
  const backgroundName = nameById(
    await Background.find(
      { _id: { $in: features.filter((f) => f.entityType === 'Background').map((f) => f.entity) } },
      'name',
      { skipPopulation: true }
    ).lean()
  );
  const subroles: Array<{ _id: Types.ObjectId; name: string; role: Types.ObjectId }> = await Subrole.find(
    { _id: { $in: features.filter((f) => f.entityType === 'Subrole').map((f) => f.entity) } },
    'name role',
    { skipPopulation: true }
  ).lean();
  const roleIds = [
    ...features.filter((f) => f.entityType === 'Role').map((f) => f.entity),
    ...subroles.map((subrole) => subrole.role)
  ];
  const roleName = nameById(await Role.find({ _id: { $in: roleIds } }, 'name', { skipPopulation: true }).lean());

  return (feature: { entity: Types.ObjectId; entityType: string }) => {
    if (feature.entityType === 'Role') return roleName(feature.entity);
    if (feature.entityType === 'Feat') return `Feat: ${featName(feature.entity)}`;
    if (feature.entityType === 'Background') return `Background: ${backgroundName(feature.entity)}`;
    const subrole = subroles.find((entry) => entry._id.equals(feature.entity));
    return subrole ? `${roleName(subrole.role)}: ${subrole.name}` : 'Unknown';
  };
};

const SUBROLE_FEATURES: LevelUsage = {
  label: 'Subrole features',
  findAbove: async (systemId, maxLevel) => {
    const features: Array<{ name: string; level: number; entity: Types.ObjectId; entityType: string }> =
      await Feature.find(
        { system: systemId, entityType: 'Subrole', level: { $gt: maxLevel } },
        'name level entity entityType',
        { skipPopulation: true }
      )
        .sort({ level: 1 })
        .lean();
    if (!features.length) return [];
    const ownerName = await featureOwnerNames(features);
    return features.map((feature) => `${ownerName(feature)}, "${feature.name}" (level ${feature.level})`);
  }
};

const RACE_TRAITS: LevelUsage = {
  label: 'Race traits',
  findAbove: async (systemId, maxLevel) => {
    const races: Array<{ name: string; traits: Array<{ trait: Types.ObjectId; level?: number }> }> = await Race.find(
      { system: systemId, 'traits.level': { $gt: maxLevel } },
      'name traits.trait traits.level',
      { skipPopulation: true }
    ).lean();
    const links = races.flatMap((race) =>
      race.traits.filter((link) => (link.level ?? 0) > maxLevel).map((link) => ({ race: race.name, ...link }))
    );
    if (!links.length) return [];
    const traitName = nameById(await Trait.find({ _id: { $in: links.map((link) => link.trait) } }, 'name').lean());
    return links.map((link) => `${link.race}: "${traitName(link.trait)}" (level ${link.level})`);
  }
};

const RACE_LINEAGE_OPTIONS: LevelUsage = {
  label: 'Race lineage options',
  findAbove: async (systemId, maxLevel) => {
    const races: Array<{
      name: string;
      lineages: Array<{ name: string; options: Array<{ name: string; levels: Array<{ level: number }> }> }>;
    }> = await Race.find(
      { system: systemId, 'lineages.options.levels.level': { $gt: maxLevel } },
      'name lineages',
      { skipPopulation: true }
    ).lean();
    return races.flatMap((race) =>
      race.lineages.flatMap((lineage) =>
        lineage.options.flatMap((option) => {
          const above = option.levels.map((entry) => entry.level).filter((level) => level > maxLevel);
          return above.length
            ? [`${race.name}: ${lineage.name}, "${option.name}" (level ${above.join(', ')})`]
            : [];
        })
      )
    );
  }
};

const ROLE_SUBROLE_LEVELS: LevelUsage = {
  label: 'Role subrole levels',
  findAbove: async (systemId, maxLevel) => {
    const roles: Array<{ name: string; subroleLevel: number }> = await Role.find(
      { system: systemId, subroleLevel: { $gt: maxLevel } },
      'name subroleLevel',
      { skipPopulation: true }
    )
      .sort({ name: 1 })
      .lean();
    return roles.map((role) => `${role.name} (level ${role.subroleLevel})`);
  }
};

/**
 * Casting that starts above maxLevel on roles or subroles of a system:
 * "Wizard (level 1)", "Fighter: Eldritch Knight (level 3)"
 */
const castingStartLevels = (Model: typeof Role, label: string, withRole: boolean): LevelUsage => ({
  label,
  findAbove: async (systemId, maxLevel) => {
    const docs: Array<{ name: string; role?: Types.ObjectId; casting: Array<{ startLevel: number }> }> = await Model.find(
      { system: systemId, 'casting.startLevel': { $gt: maxLevel } },
      'name role casting.startLevel',
      { skipPopulation: true }
    )
      .sort({ name: 1 })
      .lean();
    if (!docs.length) return [];
    const roleName = withRole
      ? nameById(
          await Role.find({ _id: { $in: docs.map((doc) => doc.role) } }, 'name', { skipPopulation: true }).lean()
        )
      : null;
    return docs.map((doc) => {
      const level = Math.max(...doc.casting.map((entry) => entry.startLevel));
      const name = roleName && doc.role ? `${roleName(doc.role)}: ${doc.name}` : doc.name;
      return `${name} (level ${level})`;
    });
  }
});

// Granted powers gained above maxLevel (Domain Spells at level 9)
const POWER_GRANT_LEVELS: LevelUsage = {
  label: 'Granted powers',
  findAbove: (systemId, maxLevel) =>
    findPowerGrantUsers({ 'powers.minLevel': { $gt: maxLevel } }, { system: systemId })
};

// Tier 0 damage and healing that grows at character levels (Fire Bolt: 2d10 at 5)
const POWER_EFFECT_LEVELS: LevelUsage = {
  label: 'Power effects',
  findAbove: async (systemId, maxLevel) => {
    const powers: Array<{ name: string; effects: Array<{ atLevels: Array<{ level: number }> }> }> = await Power.find(
      { system: systemId, 'effects.atLevels.level': { $gt: maxLevel } },
      'name effects.atLevels.level',
      { skipPopulation: true }
    )
      .sort({ name: 1 })
      .lean();
    return powers.map((power) => {
      const level = Math.max(...power.effects.flatMap((effect) => effect.atLevels.map((step) => step.level)));
      return `${power.name} (level ${level})`;
    });
  }
};

const ROLE_CASTING = castingStartLevels(Role, 'Role casting', false);
const SUBROLE_CASTING = castingStartLevels(Subrole, 'Subrole casting', true);

// Choice options of role, subrole, feat and background features
const FEATURE_CHOICE_OPTIONS: LevelUsage = {
  label: 'Feature choice options',
  findAbove: async (systemId, maxLevel) => {
    const features: Array<{
      name: string;
      entity: Types.ObjectId;
      entityType: string;
      choices: Array<{ name: string; options: Array<{ name: string; minLevel?: number }> }>;
    }> = await Feature.find(
      {
        system: systemId,
        entityType: { $in: ['Role', 'Subrole', 'Feat', 'Background'] },
        'choices.options.minLevel': { $gt: maxLevel }
      },
      'name entity entityType choices.name choices.options.name choices.options.minLevel',
      { skipPopulation: true }
    ).lean();
    if (!features.length) return [];
    const ownerName = await featureOwnerNames(features);
    return features.flatMap((feature) =>
      feature.choices.flatMap((choice) =>
        choice.options
          .filter((option) => (option.minLevel ?? 0) > maxLevel)
          .map(
            (option) =>
              `${ownerName(feature)}: ${feature.name}, ${choice.name}, "${option.name}" (level ${option.minLevel})`
          )
      )
    );
  }
};

// Choice options of race traits
const RACE_TRAIT_CHOICE_OPTIONS: LevelUsage = {
  label: 'Race trait choice options',
  findAbove: async (systemId, maxLevel) => {
    const races: Array<{
      name: string;
      traits: Array<{ trait: Types.ObjectId; choices?: Array<{ name: string; options: Array<{ name: string; minLevel?: number }> }> }>;
    }> = await Race.find(
      { system: systemId, 'traits.choices.options.minLevel': { $gt: maxLevel } },
      'name traits.trait traits.choices.name traits.choices.options.name traits.choices.options.minLevel',
      { skipPopulation: true }
    ).lean();
    if (!races.length) return [];
    const traitName = nameById(
      await Trait.find({ _id: { $in: races.flatMap((race) => race.traits.map((link) => link.trait)) } }, 'name').lean()
    );
    return races.flatMap((race) =>
      race.traits.flatMap((link) =>
        (link.choices ?? []).flatMap((choice) =>
          choice.options
            .filter((option) => (option.minLevel ?? 0) > maxLevel)
            .map((option) => `${race.name}: ${traitName(link.trait)}, ${choice.name}, "${option.name}" (level ${option.minLevel})`)
        )
      )
    );
  }
};

// Feats that need a minimum level ("Level 4+")
const FEAT_PREREQUISITE_LEVELS: LevelUsage = {
  label: 'Feat prerequisites',
  findAbove: async (systemId, maxLevel) => {
    const feats: Array<{ name: string; prerequisites: { minLevel: number } }> = await Feat.find(
      { system: systemId, 'prerequisites.minLevel': { $gt: maxLevel } },
      'name prerequisites.minLevel',
      { skipPopulation: true }
    )
      .sort({ name: 1 })
      .lean();
    return feats.map((feat) => `${feat.name} (level ${feat.prerequisites.minLevel})`);
  }
};

/**
 * Everything gained at a level. Add new level-gated data here (class table
 * columns, subrole levels, ...) so lowering a max level checks it too.
 */
const LEVEL_USAGES: LevelUsage[] = [
  ROLE_SUBROLE_LEVELS,
  ROLE_CASTING,
  SUBROLE_CASTING,
  POWER_GRANT_LEVELS,
  POWER_EFFECT_LEVELS,
  ROLE_FEATURES,
  SUBROLE_FEATURES,
  FEATURE_CHOICE_OPTIONS,
  RACE_TRAIT_CHOICE_OPTIONS,
  FEAT_PREREQUISITE_LEVELS,
  RACE_TRAITS,
  RACE_LINEAGE_OPTIONS
];

/**
 * Throws a 400 listing everything in the system above maxLevel, by kind:
 * 'Can't lower the max level to 10. Above it: Role features: Fighter:
 * "Action Surge" (level 11). Race traits: ...'
 */
export const assertNothingAboveLevel = async (systemId: Types.ObjectId, maxLevel: number): Promise<void> => {
  const found = await Promise.all(
    LEVEL_USAGES.map(async ({ label, findAbove }) => ({ label, entries: await findAbove(systemId, maxLevel) }))
  );
  const blocking = found.filter(({ entries }) => entries.length);
  if (!blocking.length) return;

  throw new AppError(
    `Can't lower the max level to ${maxLevel}. Lower or remove these first. ${blocking
      .map(({ label, entries }) => `${label}: ${entries.join('; ')}.`)
      .join(' ')}`,
    400
  );
};
