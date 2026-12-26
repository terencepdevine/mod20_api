import { Types } from 'mongoose';
import {
  PowerCastingChange,
  PowerCastingInput,
  PowerCastingRitual,
  PowerSystemLabels,
  PowerSystemRules
} from '@mod20/types';
import { parseScalingAmount, AmountColumn } from './scalingAmount';
import { assertRecharge } from './featureInput';
import { parseRichText } from './richText';
import { isHexId } from './objectId';
import { FieldErrors } from './fieldErrors';

const AppError = require('./appError');

/**
 * A casting entry as stored: changePrepared keeps the recharges item as
 * recharge, or none for "levelUp" (castingSchema reads it back as when)
 */
export type StoredCastingEntry = Omit<PowerCastingInput, 'changePrepared'> & {
  changePrepared: { recharge?: string; count: PowerCastingChange<string>['count'] };
};
export const CASTING_RITUALS: readonly PowerCastingRitual[] = ['none', 'prepared', 'book'];
export const CASTING_CHANGE_COUNT_MAX = 999;

export interface ParseCastingOptions {
  systemId: Types.ObjectId;
  // The owning role's class table columns: column amounts can count them
  columns: AmountColumn[];
  // Prefixes messages: "Role", "Subrole"
  label: string;
  maxLevel: number; // The system's: startLevel is at most this
  minLevel?: number; // A subrole's: its role's subroleLevel
}

interface PowerSystemRulesDoc {
  _id: Types.ObjectId;
  name: string;
  labels: PowerSystemLabels;
  rules: PowerSystemRules;
  resourceTables: Array<{ _id: Types.ObjectId; name: string }>;
}

type Fields = Record<string, unknown>;

const isId = (value: unknown): value is string => typeof value === 'string' && isHexId(value);

const asObject = (raw: unknown, label: string): Fields => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new AppError(`${label} must be an object`, 400);
  return raw as Fields;
};

/**
 * Validates a role's or subrole's casting (PowerCastingInput[]) and returns
 * it ready to store. Each entry uses a different power system of the game
 * system, with:
 * - ability: one of the system's abilities
 * - startLevel: a whole number from minLevel (1, or a subrole's level) to maxLevel
 * - resourceTable: one of that power system's tables
 * - tierZero: an amount (see parseScalingAmount), only when the power system
 *   has a tier 0; prepared: an amount
 * - changePrepared: { when: one of the system's recharges or "levelUp", count: "any" or 1 to 999 }
 * - ritual: "none", or "prepared" / "book" when the power system has rituals
 *   ("book" also needs books)
 * - focus: distinct gear-categories items, only when it has focuses
 * - book: true only when it has books
 * - description: rich text
 */
export const parseCasting = async (
  raw: unknown,
  { systemId, columns, label, maxLevel, minLevel = 1 }: ParseCastingOptions
): Promise<StoredCastingEntry[]> => {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new AppError(`${label}: casting must be a list`, 400);
  if (!raw.length) return [];

  const PowerSystem = require('../models/powerSystemModel');
  const Ability = require('../models/abilityModel');
  const SystemListItem = require('../models/systemListItemModel');
  const powerSystems: PowerSystemRulesDoc[] = await PowerSystem.find(
    { system: systemId },
    'name labels rules resourceTables._id resourceTables.name'
  ).lean();
  const seen = new Set<string>();

  // Every entry's problems, each at its path ("1.prepared")
  const problems = new FieldErrors();
  const casting: StoredCastingEntry[] = [];
  for (const [index, entry] of raw.entries()) {
    const parsed = await problems.check(String(index), async (): Promise<StoredCastingEntry> => {
      const input = asObject(entry, `${label}: casting ${index + 1}`);
      const powerSystem = powerSystems.find((doc) => isId(input.powerSystem) && doc._id.equals(input.powerSystem));
      if (!powerSystem) {
        throw new AppError(`${label}: casting ${index + 1}: powerSystem must be one of this system's power systems`, 400, 'powerSystem');
      }
      const at = `${label}: ${powerSystem.name}`;
      if (seen.has(powerSystem._id.toString())) throw new AppError(`${at} is listed twice`, 400, 'powerSystem');
      seen.add(powerSystem._id.toString());
      const { rules, labels } = powerSystem;

      // The entry's fields, each checked on its own
      const fields = new FieldErrors();
      await fields.check('ability', async () => {
        if (!isId(input.ability) || !(await Ability.exists({ _id: input.ability, system: systemId }))) {
          throw new AppError(`${at}: ability must be one of this system's abilities`, 400);
        }
      });
      const startLevel = input.startLevel;
      await fields.check('startLevel', () => {
        if (!Number.isInteger(startLevel) || (startLevel as number) < minLevel || (startLevel as number) > maxLevel) {
          throw new AppError(`${at}: startLevel must be a whole number from ${minLevel} to ${maxLevel}`, 400);
        }
      });
      await fields.check('resourceTable', () => {
        if (!isId(input.resourceTable) || !powerSystem.resourceTables.some((table) => table._id.equals(input.resourceTable as string))) {
          throw new AppError(`${at}: resourceTable must be one of ${powerSystem.name}'s resource tables`, 400);
        }
      });

      const tierZero = await fields.check('tierZero', async () => {
        if (input.tierZero === undefined || input.tierZero === null) return undefined;
        if (!labels.tierZero) throw new AppError(`${at}: ${powerSystem.name} has no tier 0`, 400);
        return parseScalingAmount(input.tierZero, { systemId, columns, label: `${at}: ${labels.tierZero}` });
      });
      const prepared = await fields.check('prepared', () =>
        parseScalingAmount(input.prepared, { systemId, columns, label: `${at}: ${labels.prepared}` })
      );

      const changePrepared = await fields.check('changePrepared', async (): Promise<StoredCastingEntry['changePrepared']> => {
        const change = asObject(input.changePrepared, `${at}: changePrepared`);
        const recharge =
          change.when === 'levelUp'
            ? undefined
            : await assertRecharge(systemId, change.when, 'when').catch(() => {
                throw new AppError(`${at}: changePrepared.when must be one of this system's recharges or levelUp`, 400, 'when');
              });
        const count = change.count;
        if (count !== 'any' && (!Number.isInteger(count) || (count as number) < 1 || (count as number) > CASTING_CHANGE_COUNT_MAX)) {
          throw new AppError(`${at}: changePrepared.count must be "any" or a whole number from 1 to ${CASTING_CHANGE_COUNT_MAX}`, 400, 'count');
        }
        return { ...(recharge && { recharge }), count: count as PowerCastingChange<string>['count'] };
      });

      const ritual = (input.ritual ?? 'none') as PowerCastingRitual;
      await fields.check('ritual', () => {
        if (!CASTING_RITUALS.includes(ritual)) throw new AppError(`${at}: ritual must be none, prepared or book`, 400);
        if (ritual !== 'none' && !rules.ritual.enabled) {
          throw new AppError(`${at}: ${powerSystem.name} has no ${rules.ritual.label.toLowerCase()}s`, 400);
        }
        if (ritual === 'book' && !rules.book.enabled) throw new AppError(`${at}: ${powerSystem.name} has no ${labels.book}`, 400);
      });

      const focus = input.focus ?? [];
      await fields.check('focus', async () => {
        if (!Array.isArray(focus) || !focus.every(isId) || new Set(focus).size !== focus.length) {
          throw new AppError(`${at}: focus must be a list of distinct gear category ids`, 400);
        }
        if (!focus.length) return;
        if (!rules.focus.enabled) throw new AppError(`${at}: ${powerSystem.name} has no ${labels.focus}`, 400);
        const found = await SystemListItem.countDocuments({ _id: { $in: focus }, system: systemId, kind: 'gear-categories' });
        if (found !== focus.length) throw new AppError(`${at}: focus must be this system's gear categories`, 400);
      });

      const book = input.book ?? false;
      await fields.check('book', () => {
        if (typeof book !== 'boolean') throw new AppError(`${at}: book must be true or false`, 400);
        if (book && !rules.book.enabled) throw new AppError(`${at}: ${powerSystem.name} has no ${labels.book}`, 400);
      });

      // Rich text; null clears it
      const description = await fields.check('description', () =>
        input.description === null ? '' : (parseRichText(input.description, `${at}: description`) ?? '')
      );
      fields.throwIfAny();

      return {
        powerSystem: powerSystem._id.toString(),
        ability: input.ability as string,
        startLevel: startLevel as number,
        resourceTable: input.resourceTable as string,
        ...(tierZero && { tierZero }),
        prepared: prepared as PowerCastingInput['prepared'],
        changePrepared: changePrepared as StoredCastingEntry['changePrepared'],
        ritual,
        focus: focus as string[],
        book: book as boolean,
        ...(description && { description })
      };
    });
    if (parsed) casting.push(parsed);
  }
  problems.throwIfAny();
  return casting;
};

/**
 * Throws a 400 when a subrole casts with a power system its role already
 * uses (it can only add other power systems: Eldritch Knight on Fighter).
 * shared lists, for messages, the names of the subroles or roles that clash.
 */
export const assertNoSharedPowerSystems = async (
  casting: Array<{ powerSystem: string | Types.ObjectId }>,
  others: Array<{ name: string; casting?: Array<{ powerSystem: Types.ObjectId }> }>,
  message: (powerSystemName: string, names: string[]) => string
): Promise<void> => {
  const PowerSystem = require('../models/powerSystemModel');
  for (const entry of casting) {
    const id = entry.powerSystem.toString();
    const names = others
      .filter((other) => (other.casting ?? []).some((otherEntry) => otherEntry.powerSystem.toString() === id))
      .map((other) => other.name);
    if (names.length) {
      const powerSystem = await PowerSystem.findById(id, 'name').lean();
      throw new AppError(message(powerSystem?.name ?? 'A power system', names), 400);
    }
  }
};

/**
 * Throws a 400 naming the roles and subroles that rely on a power system
 * rule or label being turned off: rituals, books, focuses or tier 0
 */
export const assertCastingRulesHold = async (
  powerSystemId: Types.ObjectId,
  rules: PowerSystemRules,
  labels: PowerSystemLabels
): Promise<void> => {
  const Role = require('../models/roleModel');
  const Subrole = require('../models/subroleModel');
  const checks: Array<{ off: boolean; what: string; match: Record<string, unknown> }> = [
    { off: !rules.ritual.enabled, what: `${rules.ritual.label.toLowerCase()}s`, match: { ritual: { $ne: 'none' } } },
    { off: !rules.book.enabled, what: labels.book, match: { $or: [{ ritual: 'book' }, { book: true }] } },
    { off: !rules.focus.enabled, what: labels.focus, match: { 'focus.0': { $exists: true } } },
    { off: !labels.tierZero, what: 'tier 0', match: { tierZero: { $exists: true } } }
  ];
  for (const { off, what, match } of checks) {
    if (!off) continue;
    const filter = { casting: { $elemMatch: { powerSystem: powerSystemId, ...match } } };
    const [roles, subroles] = await Promise.all([
      Role.find(filter, 'name', { skipPopulation: true }).lean(),
      Subrole.find(filter, 'name', { skipPopulation: true }).lean()
    ]);
    const names = [...roles, ...subroles].map((doc: { name: string }) => doc.name);
    if (names.length) throw new AppError(`Can't turn off ${what} while these cast with it: ${names.join(', ')}`, 400);
  }
};
