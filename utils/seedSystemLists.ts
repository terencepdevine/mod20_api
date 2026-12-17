import { ClientSession, Types } from 'mongoose';
import { SystemListKind } from '@mod20/types';
import { SYSTEM_LIST_DEFAULTS, SYSTEM_LIST_GROUP_KINDS, SYSTEM_LIST_KINDS } from './systemListKinds';
import { toSlug } from './slug';

const SystemListItem = require('../models/systemListItemModel');

/**
 * Seeds a system's lists with the 5e defaults. Only kinds that have no items yet
 * are seeded, so it never overwrites a system's own lists and is safe to re-run.
 * Group kinds are seeded first (SYSTEM_LIST_KINDS order), so grouped defaults
 * link to the system's group of the same name; a default whose group the
 * system doesn't have is seeded without one. Returns the kinds that were seeded.
 */
export const seedSystemLists = async (
  systemId: Types.ObjectId,
  session?: ClientSession
): Promise<SystemListKind[]> => {
  const seeded: SystemListKind[] = [];

  for (const kind of SYSTEM_LIST_KINDS) {
    const hasItems = await SystemListItem.exists({ system: systemId, kind }).session(session ?? null);
    if (hasItems) continue;

    const groupKind = SYSTEM_LIST_GROUP_KINDS[kind];
    const groups: Array<{ _id: Types.ObjectId; slug: string }> = groupKind
      ? await SystemListItem.find({ system: systemId, kind: groupKind }, '_id slug').session(session ?? null)
      : [];
    const groupIds = new Map(groups.map((group) => [group.slug, group._id]));

    await SystemListItem.insertMany(
      SYSTEM_LIST_DEFAULTS[kind].map(({ group, ...item }, order) => {
        const groupId = group && groupIds.get(toSlug(group));
        return {
          ...item,
          ...(groupId && { group: groupId }),
          order,
          kind,
          system: systemId
        };
      }),
      { session }
    );
    seeded.push(kind);
  }

  return seeded;
};
