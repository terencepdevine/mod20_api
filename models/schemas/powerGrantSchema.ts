import { Schema } from 'mongoose';
import { scalingAmountSchema } from './scalingAmountSchema';
import { RECHARGES } from '../../utils/featureInput';

type Doc = Record<string, unknown>;
const noId = { _id: false };

/**
 * A grant as JSON: the filter's categories (subdocuments of the power
 * system, not populatable by id) become { id, name }, found among the
 * populated power system's, which then leaves them out of its summary; a
 * stored abilityChoice reads as ability: "choice".
 */
const toPowerGrantJSON = (_doc: unknown, ret: Doc): Doc => {
  const powerSystem = ret.powerSystem as Doc | undefined;
  const casting = ret.casting as Doc | undefined;
  const result: Doc = { ...ret };

  if (casting?.abilityChoice) {
    const { abilityChoice: _choice, ...rest } = casting;
    result.casting = { ...rest, ability: 'choice' };
  }
  if (powerSystem && typeof powerSystem === 'object' && Array.isArray(powerSystem.categories)) {
    const { categories, ...summary } = powerSystem as Doc & { categories: Doc[] };
    const idOf = (item: Doc) => String(item._id ?? item.id);
    result.powerSystem = { ...summary, id: idOf(summary) };
    const filter = ret.filter as Doc | undefined;
    if (filter && Array.isArray(filter.categories)) {
      result.filter = {
        ...filter,
        categories: (filter.categories as unknown[]).flatMap((id) => {
          const category = categories.find((item) => idOf(item) === String(id));
          return category ? [{ id: idOf(category), name: category.name }] : [];
        })
      };
    }
  }
  return result;
};

const toJSON = { toJSON: { transform: toPowerGrantJSON }, toObject: { transform: toPowerGrantJSON } };

// How granted powers are cast outside the character's casting (PowerGrantCasting)
const powerGrantCastingSchema = new Schema(
  {
    uses: new Schema(
      {
        amount: { type: scalingAmountSchema, required: true },
        recharge: { type: String, required: true, enum: RECHARGES },
        shortRestRegain: scalingAmountSchema
      },
      noId
    ),
    withoutResource: { type: Boolean, default: false },
    ability: { type: Schema.Types.ObjectId, ref: 'Ability' },
    // The player picks the ability (read back as ability: "choice")
    abilityChoice: Boolean
  },
  noId
);

// Powers a feature, race trait or lineage level grants (PowerGrant), checked
// by parsePowerGrants; populate with powerGrantPopulates
export const powerGrantSchema = new Schema(
  {
    type: { type: String, required: true, enum: ['fixed', 'choice'] },
    powerSystem: { type: Schema.Types.ObjectId, ref: 'PowerSystem', required: true },
    // fixed
    powers: {
      type: [new Schema({ power: { type: Schema.Types.ObjectId, ref: 'Power', required: true }, minLevel: Number }, noId)],
      default: undefined
    },
    // choice
    count: scalingAmountSchema,
    filter: new Schema(
      {
        roles: { type: [{ type: Schema.Types.ObjectId, ref: 'Role' }], default: undefined },
        subroles: { type: [{ type: Schema.Types.ObjectId, ref: 'Subrole' }], default: undefined },
        categories: { type: [Schema.Types.ObjectId], default: undefined }, // The power system's
        tiers: { type: [Number], default: undefined },
        ritual: Boolean
      },
      noId
    ),
    alwaysPrepared: { type: Boolean, default: false },
    casting: powerGrantCastingSchema
  },
  { ...noId, ...toJSON }
);

/**
 * Populate options for a list of grants at path: the power system's name
 * and words (and its categories, for toPowerGrantJSON), the powers, the
 * filter's roles and subroles, and the abilities of counts and casting
 */
export const powerGrantPopulates = (path: string) => [
  { path: `${path}.powerSystem`, select: 'name slug labels rules categories' },
  { path: `${path}.powers.power`, select: 'name slug tier', options: { skipPopulation: true } },
  { path: `${path}.filter.roles`, select: 'name slug', options: { skipPopulation: true } },
  {
    path: `${path}.filter.subroles`,
    select: 'name slug role',
    options: { skipPopulation: true },
    populate: { path: 'role', select: 'name slug', options: { skipPopulation: true } }
  },
  {
    path: `${path}.count.ability ${path}.casting.ability ${path}.casting.uses.amount.ability ${path}.casting.uses.shortRestRegain.ability`,
    select: 'name abbr description'
  }
];
