import { Schema } from 'mongoose';
import { amountAbilityPaths, scalingAmountSchema } from './scalingAmountSchema';
import { CASTING_RITUALS } from '../../utils/castingInput';

type Doc = Record<string, unknown>;

/**
 * One casting entry as JSON. changePrepared is stored as { recharge?, count }
 * and read as { when, count }: the populated recharge, or "levelUp" without
 * one. The resource table (a subdocument of the power system, so not
 * populatable by id) becomes { id, name, kind }, found among the populated
 * power system's tables, which are then left out.
 */
const toCastingJSON = (_doc: unknown, stored: Doc): Doc => {
  const change = stored.changePrepared as Doc | undefined;
  const ret: Doc = change
    ? { ...stored, changePrepared: { when: change.recharge ?? 'levelUp', count: change.count } }
    : stored;
  const powerSystem = ret.powerSystem as Doc | undefined;
  if (!powerSystem || typeof powerSystem !== 'object' || !Array.isArray(powerSystem.resourceTables)) return ret;
  const { resourceTables, ...summary } = powerSystem;
  const tableId = String(ret.resourceTable);
  const table = (resourceTables as Doc[]).find((entry) => String(entry._id ?? entry.id) === tableId);
  return {
    ...ret,
    powerSystem: { ...summary, id: String(summary._id ?? summary.id) },
    ...(table && { resourceTable: { id: tableId, name: table.name, kind: table.kind } })
  };
};

// How a role or subrole casts with one power system (PowerCasting). Checked
// by parseCasting before saving; populate with castingPopulates.
export const castingSchema = new Schema(
  {
    powerSystem: { type: Schema.Types.ObjectId, ref: 'PowerSystem', required: true },
    ability: { type: Schema.Types.ObjectId, ref: 'Ability', required: true },
    startLevel: { type: Number, required: true, min: 1 },
    // A resource table _id of the power system
    resourceTable: { type: Schema.Types.ObjectId, required: true },
    tierZero: scalingAmountSchema,
    prepared: { type: scalingAmountSchema, required: true },
    changePrepared: {
      type: new Schema(
        {
          // A recharges item; none means on gaining a level
          recharge: { type: Schema.Types.ObjectId, ref: 'SystemListItem' },
          count: { type: Schema.Types.Mixed, required: true }
        },
        { _id: false }
      ),
      required: true
    },
    ritual: { type: String, required: true, enum: CASTING_RITUALS, default: 'none' },
    // gear-categories items usable as a focus
    focus: { type: [{ type: Schema.Types.ObjectId, ref: 'SystemListItem' }], default: [] },
    book: { type: Boolean, default: false },
    description: { type: String, trim: true }
  },
  { _id: false, toJSON: { transform: toCastingJSON }, toObject: { transform: toCastingJSON } }
);

/**
 * Populate options for a list of casting entries at path: the power system's
 * name and words (and its tables, for toCastingJSON), the abilities and the
 * focus categories
 */
export const castingPopulates = (path: string) => [
  {
    path: `${path}.powerSystem`,
    select: 'name slug labels rules resourceTables._id resourceTables.name resourceTables.kind'
  },
  { path: `${path}.ability ${amountAbilityPaths(`${path}.tierZero`, `${path}.prepared`)}`, select: 'name abbr description' },
  { path: `${path}.changePrepared.recharge`, select: 'name slug', options: { skipPopulation: true } },
  { path: `${path}.focus`, select: 'name description' }
];
