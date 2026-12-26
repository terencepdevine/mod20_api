import { Types } from 'mongoose';
import { PowerGrantCasting, PowerGrantFilter, PowerGrantInput } from '@mod20/types';
import { parseScalingAmount, AmountColumn } from './scalingAmount';
import { parseFeatureUses } from './featureInput';
import { isHexId } from './objectId';

const AppError = require('./appError');

export const MAX_POWER_GRANTS = 5;
export const MAX_GRANTED_POWERS = 20;

export interface ParsePowerGrantsOptions {
  systemId: Types.ObjectId;
  // The owning role's class table columns: column amounts can count them
  // (none for feats, backgrounds and races)
  columns: AmountColumn[];
  label: string; // Prefixes messages: 'Feature "Domain Spells"', "Trait 2"
  maxLevel: number; // The system's: minLevel is at most this
  // A race lineage's casting abilities: when set, a grant's casting ability
  // is "choice" (one of them, the player picks) or one of them
  castingAbilities?: string[];
}

/**
 * A grant as stored. casting.ability is an ability id; "choice" (the player
 * picks) is stored as abilityChoice, since a stored ability must be an id to
 * populate. Responses read it back as ability: "choice".
 */
type StoredCasting = Omit<PowerGrantCasting<string, string>, 'ability'> & { ability?: string; abilityChoice?: true };
// Distributes over fixed and choice grants
type WithStoredCasting<T> = T extends unknown ? Omit<T, 'casting'> & { casting?: StoredCasting } : never;
export type StoredPowerGrant = WithStoredCasting<PowerGrantInput>;

type Fields = Record<string, unknown>;

interface PowerSystemRules {
  _id: Types.ObjectId;
  name: string;
  maxTier: number;
  labels: { tierZero?: string };
  rules: { ritual: { enabled: boolean } };
  categories: Array<{ _id: Types.ObjectId }>;
}

const asObject = (raw: unknown, label: string): Fields => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new AppError(`${label} must be an object`, 400);
  return raw as Fields;
};

const idList = (value: unknown, label: string): string[] => {
  if (!Array.isArray(value) || !value.every(isHexId) || new Set(value).size !== value.length) {
    throw new AppError(`${label} must be a list of distinct ids`, 400);
  }
  return value;
};

const parseCasting = async (raw: unknown, { systemId, columns, castingAbilities = [] }: ParsePowerGrantsOptions, label: string) => {
  const input = asObject(raw, `${label}: casting`);
  const withoutResource = input.withoutResource ?? false;
  if (typeof withoutResource !== 'boolean') throw new AppError(`${label}: casting.withoutResource must be true or false`, 400);
  const casting: StoredCasting = { withoutResource };
  if (input.uses !== undefined && input.uses !== null) casting.uses = await parseFeatureUses(input.uses, { systemId, columns });
  if (input.ability !== undefined && input.ability !== null) {
    if (input.ability === 'choice') {
      casting.abilityChoice = true;
    } else {
      const Ability = require('../models/abilityModel');
      if (!isHexId(input.ability) || !(await Ability.exists({ _id: input.ability, system: systemId }))) {
        throw new AppError(`${label}: casting.ability must be one of this system's abilities, or "choice"`, 400);
      }
      if (castingAbilities.length && !castingAbilities.includes(input.ability)) {
        throw new AppError(`${label}: casting.ability must be "choice" or one of the lineage's casting abilities`, 400);
      }
      casting.ability = input.ability;
    }
  }
  return casting;
};

/**
 * Validates power grants (PowerGrantInput[]) and returns them ready to store:
 * at most 5, each of one of the game system's power systems.
 * - fixed: 1 to 20 distinct powers of that power system, each with an
 *   optional minLevel from 1 to maxLevel
 * - choice: a count (see parseScalingAmount) and a filter: roles and
 *   subroles of the system, the power system's categories, tiers from 0 to
 *   its maxTier (0 only with a tier 0), ritual only when it has rituals
 * - alwaysPrepared, and an optional casting: uses (see parseFeatureUses),
 *   withoutResource, and an ability or "choice"
 */
export const parsePowerGrants = async (raw: unknown, options: ParsePowerGrantsOptions): Promise<StoredPowerGrant[]> => {
  const { systemId, label, maxLevel } = options;
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new AppError(`${label}: powerGrants must be a list`, 400);
  if (raw.length > MAX_POWER_GRANTS) throw new AppError(`${label}: at most ${MAX_POWER_GRANTS} power grants`, 400);
  if (!raw.length) return [];

  const PowerSystem = require('../models/powerSystemModel');
  const Power = require('../models/powerModel');
  const powerSystems: PowerSystemRules[] = await PowerSystem.find(
    { system: systemId },
    'name maxTier labels.tierZero rules.ritual categories._id'
  ).lean();

  const grants: StoredPowerGrant[] = [];
  for (const [index, entry] of raw.entries()) {
    const at = `${label}: power grant ${index + 1}`;
    const input = asObject(entry, at);
    const powerSystem = powerSystems.find((doc) => isHexId(input.powerSystem) && doc._id.equals(input.powerSystem));
    if (!powerSystem) throw new AppError(`${at}: powerSystem must be one of this system's power systems`, 400);
    const alwaysPrepared = input.alwaysPrepared ?? false;
    if (typeof alwaysPrepared !== 'boolean') throw new AppError(`${at}: alwaysPrepared must be true or false`, 400);
    const casting = input.casting !== undefined && input.casting !== null ? await parseCasting(input.casting, options, at) : undefined;
    const shared = { powerSystem: powerSystem._id.toString(), alwaysPrepared, ...(casting && { casting }) };

    if (input.type === 'fixed') {
      if (!Array.isArray(input.powers) || input.powers.length < 1 || input.powers.length > MAX_GRANTED_POWERS) {
        throw new AppError(`${at}: give 1 to ${MAX_GRANTED_POWERS} powers`, 400);
      }
      const powers = input.powers.map((rawPower: unknown, powerIndex: number) => {
        const power = asObject(rawPower, `${at}, power ${powerIndex + 1}`);
        if (!isHexId(power.power)) throw new AppError(`${at}, power ${powerIndex + 1}: power must be a power id`, 400);
        const minLevel = power.minLevel;
        if (minLevel !== undefined && minLevel !== null) {
          if (!Number.isInteger(minLevel) || (minLevel as number) < 1 || (minLevel as number) > maxLevel) {
            throw new AppError(`${at}, power ${powerIndex + 1}: minLevel must be a whole number from 1 to ${maxLevel}`, 400);
          }
          return { power: power.power, minLevel: minLevel as number };
        }
        return { power: power.power };
      });
      const ids = powers.map((power) => power.power);
      if (new Set(ids).size !== ids.length) throw new AppError(`${at}: a power is listed twice`, 400);
      const found = await Power.countDocuments({ _id: { $in: ids }, system: systemId, powerSystem: powerSystem._id });
      if (found !== ids.length) throw new AppError(`${at}: powers must be ${powerSystem.name}'s powers`, 400);
      grants.push({ type: 'fixed', ...shared, powers });
      continue;
    }

    if (input.type !== 'choice') throw new AppError(`${at}: type must be "fixed" or "choice"`, 400);
    const count = await parseScalingAmount(input.count, { ...options, label: `${at}: count` });
    const rawFilter = input.filter === undefined || input.filter === null ? {} : asObject(input.filter, `${at}: filter`);
    const filter: PowerGrantFilter<string, string, string> = {};

    if (rawFilter.roles !== undefined) {
      const ids = idList(rawFilter.roles, `${at}: filter.roles`);
      const Role = require('../models/roleModel');
      if ((await Role.countDocuments({ _id: { $in: ids }, system: systemId })) !== ids.length) {
        throw new AppError(`${at}: filter.roles must be this system's roles`, 400);
      }
      if (ids.length) filter.roles = ids;
    }
    if (rawFilter.subroles !== undefined) {
      const ids = idList(rawFilter.subroles, `${at}: filter.subroles`);
      const Subrole = require('../models/subroleModel');
      if ((await Subrole.countDocuments({ _id: { $in: ids }, system: systemId })) !== ids.length) {
        throw new AppError(`${at}: filter.subroles must be this system's subroles`, 400);
      }
      if (ids.length) filter.subroles = ids;
    }
    if (rawFilter.categories !== undefined) {
      const ids = idList(rawFilter.categories, `${at}: filter.categories`);
      if (!ids.every((id) => powerSystem.categories.some((category) => category._id.equals(id)))) {
        throw new AppError(`${at}: filter.categories must be ${powerSystem.name}'s categories`, 400);
      }
      if (ids.length) filter.categories = ids;
    }
    if (rawFilter.tiers !== undefined) {
      const tiers = rawFilter.tiers;
      if (
        !Array.isArray(tiers) ||
        !tiers.every((tier) => Number.isInteger(tier) && tier >= 0 && tier <= powerSystem.maxTier) ||
        new Set(tiers).size !== tiers.length
      ) {
        throw new AppError(`${at}: filter.tiers must be distinct tiers from 0 to ${powerSystem.maxTier}`, 400);
      }
      if (tiers.includes(0) && !powerSystem.labels.tierZero) throw new AppError(`${at}: ${powerSystem.name} has no tier 0`, 400);
      if (tiers.length) filter.tiers = [...tiers].sort((a, b) => a - b);
    }
    if (rawFilter.ritual !== undefined && rawFilter.ritual !== null) {
      if (typeof rawFilter.ritual !== 'boolean') throw new AppError(`${at}: filter.ritual must be true or false`, 400);
      if (rawFilter.ritual && !powerSystem.rules.ritual.enabled) throw new AppError(`${at}: ${powerSystem.name} has no rituals`, 400);
      if (rawFilter.ritual) filter.ritual = true;
    }
    grants.push({ type: 'choice', ...shared, count, filter });
  }
  return grants;
};
