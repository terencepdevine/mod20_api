import { ClientSession, Types } from 'mongoose';
import { fiveEPowerSystem, SeededRecharges } from './powerSystemDefaults';
import { toSlug } from './slug';

const PowerSystem = require('../models/powerSystemModel');

/**
 * Gives a game system the 5e Spellcasting power system (2024 rules), rows
 * fitted to its maxLevel and restored by the recharges it was just seeded
 * with. Systems that already have a power system are left alone. Returns
 * whether one was created.
 */
export const seedPowerSystems = async (
  systemId: Types.ObjectId,
  maxLevel: number,
  recharges: SeededRecharges,
  session?: ClientSession
): Promise<boolean> => {
  if (await PowerSystem.exists({ system: systemId }).session(session ?? null)) return false;
  const powerSystem = fiveEPowerSystem(maxLevel, recharges);
  await PowerSystem.create([{ ...powerSystem, slug: toSlug(powerSystem.name), system: systemId }], { session });
  return true;
};
