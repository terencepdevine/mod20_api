import { Request, Response, NextFunction } from 'express';
import mongoose, { ClientSession, Types } from 'mongoose';
import { SystemListItemInput, SystemListKind, SystemListLinkField, TimeUnitKind } from '@mod20/types';
import { findSystemId } from '../utils/systemScope';
import {
  isSystemListKind,
  SYSTEM_LIST_KINDS,
  SYSTEM_LIST_KINDS_WITH_DEFAULT,
  SYSTEM_LIST_KINDS_WITH_TIME_KIND,
  SYSTEM_LIST_LINK_FIELDS,
  SYSTEM_LIST_LINKS,
  TIME_UNIT_KINDS
} from '../utils/systemListKinds';
import { toSlug } from '../utils/slug';
import { findListItemsInUse } from '../utils/systemListRefs';
import { parseRichText } from '../utils/richText';

const SystemListItem = require('../models/systemListItemModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');
import { sendItem, sendList } from '../utils/respond';
import { findList, ORDERED_LIST, parseListQuery, sendListResult } from '../utils/listQuery';
import { isHexId } from '../utils/objectId';

const NAME_MAX_LENGTH = 40;

interface ParsedItem {
  id?: string;
  name: string;
  slug: string;
  description?: string;
  isDefault: boolean;
  link?: string; // The linked item's id, stored in the kind's SYSTEM_LIST_LINKS field
  timeKind?: TimeUnitKind; // time-units only
  order: number;
}

const getKind = (req: Request): SystemListKind => {
  const { kind } = req.params;
  if (!isSystemListKind(kind)) throw new AppError(`Unknown list kind: ${kind}`, 404);
  return kind;
};

const findListItems = (systemId: Types.ObjectId, kind: SystemListKind) =>
  SystemListItem.find({ system: systemId, kind }).sort({ order: 1 });

/**
 * GET /systems/:systemSlug/lists?kinds=sizes,conditions: each kind's items
 * in order, keyed by kind (SystemListsByKind). Without kinds, every kind.
 * An unknown kind is a 400.
 */
exports.getSystemLists = catchAsync(async (req: Request, res: Response) => {
  const { kinds } = req.query;
  if (kinds !== undefined && typeof kinds !== 'string') throw new AppError('kinds must be sent once, comma-separated', 400);
  const asked = kinds === undefined ? [...SYSTEM_LIST_KINDS] : [...new Set(kinds.split(',').map((kind) => kind.trim()))];
  const unknown = asked.filter((kind) => !isSystemListKind(kind));
  if (unknown.length) {
    throw new AppError(`Unknown list kind${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}. Kinds are ${SYSTEM_LIST_KINDS.join(', ')}`, 400);
  }

  const items: Array<{ kind: SystemListKind }> = await SystemListItem.find({
    system: await findSystemId(req),
    kind: { $in: asked }
  }).sort({ order: 1 });
  const byKind = Object.fromEntries(asked.map((kind) => [kind, items.filter((item) => item.kind === kind)]));

  sendItem(res, byKind);
});

/**
 * Validates a SystemListInput body. Order comes from each item's position.
 * Kinds with a default allow isDefault on at most one item. Kinds with a link
 * (SYSTEM_LIST_LINKS) allow an id in the link's field on any item, such as a
 * tool's group (checked against the system by checkLinks); other link fields
 * are refused. Time units say what they measure (timeKind: action,
 * reaction or length); other kinds have none.
 */
const parseItems = (kind: SystemListKind, body: unknown): ParsedItem[] => {
  const items = (body as { items?: unknown })?.items;
  if (!Array.isArray(items)) {
    throw new AppError('Expected a body of { items: [...] }', 400);
  }

  const namesBySlug = new Map<string, string>();
  const ids = new Set<string>();
  const allowsDefault = SYSTEM_LIST_KINDS_WITH_DEFAULT.includes(kind);
  const linkField = SYSTEM_LIST_LINKS[kind]?.field;
  const hasTimeKind = SYSTEM_LIST_KINDS_WITH_TIME_KIND.includes(kind);
  let defaultName: string | null = null;

  return items.map((raw: unknown, order: number) => {
    const input = (raw ?? {}) as Partial<SystemListItemInput>;
    const { id, name, description, isDefault } = input;
    const position = `Item ${order + 1}`;

    if (isDefault !== undefined && typeof isDefault !== 'boolean') {
      throw new AppError(`${position}: isDefault must be true or false`, 400);
    }
    if (isDefault) {
      if (!allowsDefault) throw new AppError(`The ${kind} list has no default item`, 400);
      if (defaultName) throw new AppError(`Only one item can be the default ("${defaultName}" already is)`, 400);
      defaultName = typeof name === 'string' ? name.trim() : position;
    }

    if (typeof name !== 'string' || !name.trim()) {
      throw new AppError(`${position} needs a name`, 400);
    }
    const trimmedName = name.trim();
    if (trimmedName.length > NAME_MAX_LENGTH) {
      throw new AppError(`"${trimmedName}" is longer than ${NAME_MAX_LENGTH} characters`, 400);
    }

    const slug = toSlug(trimmedName);
    if (!slug) {
      throw new AppError(`"${trimmedName}" needs at least one letter or number`, 400);
    }
    const clash = namesBySlug.get(slug);
    if (clash) {
      throw new AppError(`"${trimmedName}" and "${clash}" are the same name`, 400);
    }
    namesBySlug.set(slug, trimmedName);

    if (id !== undefined) {
      if (typeof id !== 'string' || !isHexId(id)) {
        throw new AppError(`${position} has an invalid id`, 400);
      }
      if (ids.has(id)) throw new AppError(`${position} appears twice`, 400);
      ids.add(id);
    }

    const otherLink = SYSTEM_LIST_LINK_FIELDS.find((field) => field !== linkField && input[field] !== undefined);
    if (otherLink) throw new AppError(`The ${kind} list has no ${otherLink}`, 400);
    const link = linkField && input[linkField];
    if (link !== undefined && (typeof link !== 'string' || !isHexId(link))) {
      throw new AppError(`${position} has an invalid ${linkField}`, 400);
    }

    const { timeKind } = input;
    if (hasTimeKind && !TIME_UNIT_KINDS.includes(timeKind as TimeUnitKind)) {
      throw new AppError(`"${trimmedName}": timeKind must be action, reaction or length`, 400);
    }
    if (!hasTimeKind && timeKind !== undefined) throw new AppError(`The ${kind} list has no timeKind`, 400);

    // Rich text; an empty editor ("<p></p>") means none
    const cleanDescription = parseRichText(description, `${position} description`);

    return {
      id,
      name: trimmedName,
      slug,
      description: cleanDescription,
      isDefault: isDefault === true,
      link: link || undefined,
      ...(hasTimeKind && { timeKind: timeKind as TimeUnitKind }),
      order
    };
  });
};

/**
 * Throws a 400 unless every item's link is in the system's linked list for
 * the kind (tool-groups for tools, weapon-categories for weapons, ...)
 */
const checkLinks = async (systemId: Types.ObjectId, kind: SystemListKind, items: ParsedItem[]) => {
  const link = SYSTEM_LIST_LINKS[kind];
  const linkIds = [...new Set(items.map((item) => item.link).filter(Boolean))];
  if (!link || !linkIds.length) return;

  const found = await SystemListItem.countDocuments({ _id: { $in: linkIds }, system: systemId, kind: link.kind });
  if (found !== linkIds.length) {
    throw new AppError(`Each ${link.field} must be an item of this system's ${link.kind}`, 400);
  }
};

/**
 * Replaces a system's list inside one transaction: removed items are deleted,
 * existing items are renamed/reordered and new items are created.
 */
const replaceList = async (
  systemId: Types.ObjectId,
  kind: SystemListKind,
  items: ParsedItem[],
  session: ClientSession
) => {
  const existing: Array<{ _id: Types.ObjectId; slug: string; name: string; timeKind?: TimeUnitKind }> =
    await SystemListItem.find({ system: systemId, kind }, '_id slug name timeKind').session(session);
  const existingSlugs = new Map(existing.map((doc) => [doc._id.toString(), doc.slug]));

  const unknown = items.find((item) => item.id && !existingSlugs.has(item.id));
  if (unknown) throw new AppError(`"${unknown.name}" is not in this list`, 400);

  const keptIds = new Set(items.map((item) => item.id).filter(Boolean));
  const removed = existing.filter((doc) => !keptIds.has(doc._id.toString()));
  if (removed.length) {
    // Items other entities still point at can't be removed
    const inUse = await findListItemsInUse(kind, removed);
    if (inUse.length) {
      throw new AppError(`Can't remove items that are in use. ${inUse.join('. ')}.`, 400);
    }
    await SystemListItem.deleteMany({ _id: { $in: removed.map((doc) => doc._id) } }, { session });
  }

  // What a time unit measures can't change while something uses it (a
  // duration needs a length)
  const retyped = existing.filter((doc) =>
    items.some((item) => item.id === doc._id.toString() && item.timeKind !== doc.timeKind)
  );
  if (retyped.length) {
    const inUse = await findListItemsInUse(kind, retyped);
    if (inUse.length) {
      throw new AppError(`Can't change what a time unit measures while it is in use. ${inUse.join('. ')}.`, 400);
    }
  }

  // Renamed items first take their own id as a temporary slug, so names can be
  // swapped or shuffled without tripping the unique (system, kind, slug) index.
  const renamedIds = items
    .filter((item) => item.id && existingSlugs.get(item.id) !== item.slug)
    .map((item) => new Types.ObjectId(item.id));
  if (renamedIds.length) {
    await SystemListItem.updateMany(
      { _id: { $in: renamedIds } },
      [{ $set: { slug: { $toString: '$_id' } } }],
      { session, timestamps: false }
    );
  }

  // Optional fields are stored only when set: a description with text,
  // isDefault only as true, and the kind's link
  const linkField: SystemListLinkField | undefined = SYSTEM_LIST_LINKS[kind]?.field;
  for (const item of items) {
    const { id, description, isDefault, link, timeKind, ...fields } = item;
    const optional = {
      ...(description && { description }),
      ...(isDefault && { isDefault }),
      ...(linkField && link && { [linkField]: link }),
      ...(timeKind && { timeKind })
    };
    const unset = {
      ...(!description && { description: '' }),
      ...(!isDefault && { isDefault: '' }),
      ...(linkField && !link && { [linkField]: '' }),
      ...(!timeKind && { timeKind: '' })
    };
    if (id) {
      await SystemListItem.updateOne(
        { _id: id },
        {
          $set: { ...fields, ...optional },
          ...(Object.keys(unset).length && { $unset: unset })
        },
        { session, runValidators: true }
      );
    } else {
      await SystemListItem.create([{ ...fields, ...optional, kind, system: systemId }], { session });
    }
  }
};

exports.getSystemList = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    // In order, with ?search=, ?sort= (order, name), ?limit= and ?page=
    const kind = getKind(req);
    const list = parseListQuery(req.query as Record<string, unknown>, ORDERED_LIST);
    const result = await findList(SystemListItem, { system: await findSystemId(req), kind }, list, (where) =>
      SystemListItem.find(where)
    );

    sendListResult(res, result);
  }
);

exports.saveSystemList = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const kind = getKind(req);
    const systemId = await findSystemId(req);
    const items = parseItems(kind, req.body);
    await checkLinks(systemId, kind, items);

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(() => replaceList(systemId, kind, items, session));
    } finally {
      await session.endSession();
    }

    const saved = await findListItems(systemId, kind);

    sendList(res, saved);
  }
);
