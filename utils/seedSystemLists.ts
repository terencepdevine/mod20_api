import { ClientSession, Types } from 'mongoose';
import { SystemListKind, SystemUnits } from '@mod20/types';
import { renderSeedText, SYSTEM_LIST_DEFAULTS, SYSTEM_LIST_LINKS, SYSTEM_LIST_KINDS } from './systemListKinds';
import { toSlug } from './slug';

const System = require('../models/systemModel');
const SystemListItem = require('../models/systemListItemModel');

/**
 * Seeds a system's lists with the 5e defaults. Only kinds that have no items yet
 * are seeded, so it never overwrites a system's own lists and is safe to re-run.
 * Linked kinds are seeded first (SYSTEM_LIST_KINDS order), so defaults with a
 * link (SYSTEM_LIST_LINKS: a tool's group, a weapon's category) point at the
 * system's item of the same name; a default whose linked item the system
 * doesn't have is seeded without the link. Distances in the seeded text are
 * written in the system's distance unit ("within 5 feet"). Returns the kinds
 * that were seeded.
 */
export const seedSystemLists = async (
  systemId: Types.ObjectId,
  session?: ClientSession
): Promise<SystemListKind[]> => {
  const seeded: SystemListKind[] = [];
  const system: { gameplay: { units: SystemUnits } } = await System.findById(systemId, 'gameplay.units', { skipPopulation: true })
    .session(session ?? null)
    .lean();

  for (const kind of SYSTEM_LIST_KINDS) {
    const hasItems = await SystemListItem.exists({ system: systemId, kind }).session(session ?? null);
    if (hasItems) continue;

    const link = SYSTEM_LIST_LINKS[kind];
    const linked: Array<{ _id: Types.ObjectId; slug: string }> = link
      ? await SystemListItem.find({ system: systemId, kind: link.kind }, '_id slug').session(session ?? null)
      : [];
    const linkedIds = new Map(linked.map((item) => [item.slug, item._id]));

    await SystemListItem.insertMany(
      SYSTEM_LIST_DEFAULTS[kind].map(({ link: linkName, description, ...item }, order) => {
        const linkedId = link && linkName && linkedIds.get(toSlug(linkName));
        return {
          ...item,
          ...(description && { description: renderSeedText(description, system.gameplay.units.distance) }),
          ...(link && linkedId && { [link.field]: linkedId }),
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
