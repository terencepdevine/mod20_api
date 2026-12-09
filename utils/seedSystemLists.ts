import { ClientSession, Types } from 'mongoose';
import { SystemListKind } from '@mod20/types';
import { SYSTEM_LIST_DEFAULTS, SYSTEM_LIST_KINDS } from './systemListKinds';

const SystemListItem = require('../models/systemListItemModel');

/**
 * Seeds a system's lists with the 5e defaults. Only kinds that have no items yet
 * are seeded, so it never overwrites a system's own lists and is safe to re-run.
 * Returns the kinds that were seeded.
 */
export const seedSystemLists = async (
  systemId: Types.ObjectId,
  session?: ClientSession
): Promise<SystemListKind[]> => {
  const seeded: SystemListKind[] = [];

  for (const kind of SYSTEM_LIST_KINDS) {
    const hasItems = await SystemListItem.exists({ system: systemId, kind }).session(session ?? null);
    if (hasItems) continue;

    await SystemListItem.insertMany(
      SYSTEM_LIST_DEFAULTS[kind].map((item, order) => ({
        ...item,
        order,
        kind,
        system: systemId
      })),
      { session }
    );
    seeded.push(kind);
  }

  return seeded;
};
