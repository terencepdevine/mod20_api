import { Request, Response, NextFunction } from 'express';
import mongoose, { ClientSession, Types } from 'mongoose';
import { SystemListItemInput, SystemListKind } from '@mod20/types';
import { findSystemId } from '../utils/systemScope';
import {
  isSystemListKind,
  SYSTEM_LIST_GROUP_KINDS,
  SYSTEM_LIST_KINDS_WITH_DEFAULT
} from '../utils/systemListKinds';
import { toSlug } from '../utils/slug';
import { findListItemsInUse } from '../utils/systemListRefs';
import { hasRichText } from '../utils/richText';

const SystemListItem = require('../models/systemListItemModel');
const AppError = require('../utils/appError');
const catchAsync = require('../utils/catchAsync');

const NAME_MAX_LENGTH = 40;

interface ParsedItem {
  id?: string;
  name: string;
  slug: string;
  description?: string;
  isDefault: boolean;
  group?: string;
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
 * Validates a SystemListInput body. Order comes from each item's position.
 * Kinds with a default allow isDefault on at most one item. Kinds with groups
 * allow a group id on any item (checked against the system by checkGroups).
 */
const parseItems = (kind: SystemListKind, body: unknown): ParsedItem[] => {
  const items = (body as { items?: unknown })?.items;
  if (!Array.isArray(items)) {
    throw new AppError('Expected a body of { items: [...] }', 400);
  }

  const namesBySlug = new Map<string, string>();
  const ids = new Set<string>();
  const allowsDefault = SYSTEM_LIST_KINDS_WITH_DEFAULT.includes(kind);
  const groupKind = SYSTEM_LIST_GROUP_KINDS[kind];
  let defaultName: string | null = null;

  return items.map((raw: unknown, order: number) => {
    const { id, name, description, isDefault, group } = (raw ?? {}) as Partial<SystemListItemInput>;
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
      if (typeof id !== 'string' || !Types.ObjectId.isValid(id)) {
        throw new AppError(`${position} has an invalid id`, 400);
      }
      if (ids.has(id)) throw new AppError(`${position} appears twice`, 400);
      ids.add(id);
    }

    if (description !== undefined && typeof description !== 'string') {
      throw new AppError(`${position} has an invalid description`, 400);
    }

    if (group !== undefined) {
      if (!groupKind) throw new AppError(`The ${kind} list has no groups`, 400);
      if (typeof group !== 'string' || !Types.ObjectId.isValid(group)) {
        throw new AppError(`${position} has an invalid group`, 400);
      }
    }

    // Descriptions are rich text; an empty editor ("<p></p>") means none
    const hasDescription = hasRichText(description);

    return {
      id,
      name: trimmedName,
      slug,
      description: hasDescription ? description!.trim() : undefined,
      isDefault: isDefault === true,
      group,
      order
    };
  });
};

/**
 * Throws a 400 unless every item's group is in the system's group list for
 * the kind (tool-groups for tools)
 */
const checkGroups = async (systemId: Types.ObjectId, kind: SystemListKind, items: ParsedItem[]) => {
  const groupKind = SYSTEM_LIST_GROUP_KINDS[kind];
  const groupIds = [...new Set(items.map((item) => item.group).filter(Boolean))];
  if (!groupKind || !groupIds.length) return;

  const found = await SystemListItem.countDocuments({ _id: { $in: groupIds }, system: systemId, kind: groupKind });
  if (found !== groupIds.length) {
    throw new AppError(`Groups must be items of this system's ${groupKind}`, 400);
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
  const existing: Array<{ _id: Types.ObjectId; slug: string; name: string }> = await SystemListItem.find(
    { system: systemId, kind },
    '_id slug name'
  ).session(session);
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
  // isDefault only as true, and a group
  for (const item of items) {
    const { id, description, isDefault, group, ...fields } = item;
    const optional = {
      ...(description && { description }),
      ...(isDefault && { isDefault }),
      ...(group && { group })
    };
    const unset = {
      ...(!description && { description: '' }),
      ...(!isDefault && { isDefault: '' }),
      ...(!group && { group: '' })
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
    const kind = getKind(req);
    const systemId = await findSystemId(req);
    const items = await findListItems(systemId, kind);

    res.status(200).json({
      status: 'success',
      results: items.length,
      data: { items }
    });
  }
);

exports.saveSystemList = catchAsync(
  async (req: Request, res: Response, next: NextFunction) => {
    const kind = getKind(req);
    const systemId = await findSystemId(req);
    const items = parseItems(kind, req.body);
    await checkGroups(systemId, kind, items);

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(() => replaceList(systemId, kind, items, session));
    } finally {
      await session.endSession();
    }

    const saved = await findListItems(systemId, kind);

    res.status(200).json({
      status: 'success',
      results: saved.length,
      data: { items: saved }
    });
  }
);
