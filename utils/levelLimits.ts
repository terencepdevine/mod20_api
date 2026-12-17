import { Types } from 'mongoose';

const Feature = require('../models/featureModel');
const Race = require('../models/raceModel');
const Role = require('../models/roleModel');
const Trait = require('../models/traitModel');
const AppError = require('./appError');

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

const ROLE_FEATURE_CHOICE_OPTIONS: LevelUsage = {
  label: 'Role feature choice options',
  findAbove: async (systemId, maxLevel) => {
    const features: Array<{
      name: string;
      entity: Types.ObjectId;
      choices: Array<{ name: string; options: Array<{ name: string; minLevel?: number }> }>;
    }> = await Feature.find(
      { system: systemId, entityType: 'Role', 'choices.options.minLevel': { $gt: maxLevel } },
      'name entity choices.name choices.options.name choices.options.minLevel',
      { skipPopulation: true }
    ).lean();
    if (!features.length) return [];
    const roleName = nameById(
      await Role.find({ _id: { $in: features.map((feature) => feature.entity) } }, 'name', { skipPopulation: true }).lean()
    );
    return features.flatMap((feature) =>
      feature.choices.flatMap((choice) =>
        choice.options
          .filter((option) => (option.minLevel ?? 0) > maxLevel)
          .map(
            (option) =>
              `${roleName(feature.entity)}: ${feature.name}, ${choice.name}, "${option.name}" (level ${option.minLevel})`
          )
      )
    );
  }
};

/**
 * Everything gained at a level. Add new level-gated data here (class table
 * columns, subrole levels, ...) so lowering a max level checks it too.
 */
const LEVEL_USAGES: LevelUsage[] = [ROLE_FEATURES, ROLE_FEATURE_CHOICE_OPTIONS, RACE_TRAITS, RACE_LINEAGE_OPTIONS];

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
