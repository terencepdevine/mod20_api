import { ClientSession, Model, Types } from 'mongoose';
import { findItemsInUse, ItemReference } from './systemListRefs';
import { ParsedNamedItem } from './namedListInput';

const System = require('../models/systemModel');
const AppError = require('./appError');

interface ReplaceOptions<TItem extends ParsedNamedItem> {
  model: Model<any>;
  systemId: Types.ObjectId;
  items: TItem[];
  // Fields that point at this collection; removing an item they use is refused
  references: ItemReference[];
  // The system's ordered list of ids, e.g. 'gameplay.abilities'
  systemField: string;
  // Fields to store besides name, description and order
  extraFields?: (item: TItem) => Record<string, unknown>;
  // Optional fields: stored when set, removed when undefined (a language's
  // category)
  optionalFields?: (item: TItem) => Record<string, unknown>;
  session: ClientSession;
}

/**
 * Replaces a system's whole collection (abilities, skills, languages) in one
 * transaction: items with an id are updated, items without one are created,
 * and items left out are deleted unless something still uses them. The
 * system's id list is rewritten in the new order and returned.
 */
export const replaceSystemCollection = async <TItem extends ParsedNamedItem>({
  model,
  systemId,
  items,
  references,
  systemField,
  extraFields = () => ({}),
  optionalFields = () => ({}),
  session
}: ReplaceOptions<TItem>): Promise<Types.ObjectId[]> => {
  const existing: Array<{ _id: Types.ObjectId; name: string }> = await model
    .find({ system: systemId }, '_id name', { skipPopulation: true })
    .session(session);
  const existingIds = new Set(existing.map((doc) => doc._id.toString()));

  const unknown = items.find((item) => item.id && !existingIds.has(item.id));
  if (unknown) throw new AppError(`"${unknown.name}" is not in this list`, 400);

  const keptIds = new Set(items.map((item) => item.id).filter(Boolean));
  const removed = existing.filter((doc) => !keptIds.has(doc._id.toString()));
  if (removed.length) {
    const inUse = await findItemsInUse(references, removed);
    if (inUse.length) {
      throw new AppError(`Can't remove items that are in use. ${inUse.join('. ')}.`, 400);
    }
    await model.deleteMany({ _id: { $in: removed.map((doc) => doc._id) } }, { session });
  }

  const orderedIds: Types.ObjectId[] = [];
  for (const item of items) {
    const { id, newId, name, description, order } = item;
    // A cleared description, like any optional field, is removed rather than
    // stored empty
    const optional = Object.entries({ description, ...optionalFields(item) });
    const set = Object.fromEntries(optional.filter(([, value]) => value !== undefined));
    const fields = { name, order, ...extraFields(item), ...set };

    if (id) {
      const unset = Object.fromEntries(optional.filter(([, value]) => value === undefined).map(([key]) => [key, '']));
      await model.updateOne(
        { _id: id },
        Object.keys(unset).length ? { $set: fields, $unset: unset } : { $set: fields },
        { session, runValidators: true }
      );
      orderedIds.push(new Types.ObjectId(id));
    } else {
      // A new item with a key already has its id: the request may point at it
      const [created] = await model.create([{ ...fields, ...(newId && { _id: newId }), system: systemId }], { session });
      orderedIds.push(created._id);
    }
  }

  await System.updateOne({ _id: systemId }, { $set: { [systemField]: orderedIds } }, { session });
  return orderedIds;
};
