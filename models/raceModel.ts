import mongoose, { Schema, Types } from 'mongoose';
import { ProficiencyGrant, RaceFields, RaceLineageLevel, RaceSenseLink, RaceTraitLink } from '@mod20/types';
import { featureChoicePopulates, featureChoiceSchema } from './schemas/featureChoiceSchema';
import { featureUsesPopulates, featureUsesSchema } from './schemas/featureUsesSchema';
import { featGrantPopulates, featGrantSchema } from './schemas/featGrantSchema';
import { powerGrantPopulates, powerGrantSchema } from './schemas/powerGrantSchema';
import { StoredPowerGrant } from '../utils/powerGrants';
import { addProficiencyGrants } from './schemas/proficiencyGrantSchema';
import { findMovementProblem } from '../utils/raceMovement';

const setSlug = require('../utils/setSlug');

// One way the race moves (RaceMovementType in @mod20/types). Keeps its _id,
// sent as `id`. The race controller checks the types come from the system.
const raceMovementSchema = new Schema(
  {
    movementType: {
      type: Schema.Types.ObjectId,
      ref: 'SystemListItem',
      required: [true, 'A movement needs a movement type']
    },
    speed: {
      type: Number,
      min: [0, 'A speed must be 0 feet or more'],
      validate: { validator: Number.isInteger, message: 'A speed must be a whole number of feet' }
    },
    // Movement type id of another entry with a speed
    equalTo: {
      type: Schema.Types.ObjectId
    },
    note: {
      type: String,
      trim: true,
      maxlength: [200, 'A movement note must have 200 characters or fewer']
    },
    order: {
      type: Number,
      required: true
    }
  },
  {
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// A sense on this race: the shared sense plus this race's range and note
// (RaceSenseLink in @mod20/types)
const raceSenseSchema = new Schema(
  {
    sense: {
      type: Schema.Types.ObjectId,
      ref: 'SystemListItem',
      required: true
    },
    range: {
      type: Number,
      required: [true, 'A sense needs a range'],
      min: [1, 'A sense range must be at least 1 foot'],
      validate: {
        validator: Number.isInteger,
        message: 'A sense range must be a whole number of feet'
      }
    },
    note: {
      type: String,
      trim: true,
      maxlength: [200, 'A sense note must have 200 characters or fewer']
    }
  },
  { _id: false }
);

// A damage type or condition on this race (one of its defenses), with the
// race's own note. refKey is the field holding the system list item id.
const raceDefenseSchema = (refKey: 'damageType' | 'condition') =>
  new Schema(
    {
      [refKey]: {
        type: Schema.Types.ObjectId,
        ref: 'SystemListItem',
        required: true
      },
      note: {
        type: String,
        trim: true,
        maxlength: [200, 'A defense note must have 200 characters or fewer']
      }
    },
    { _id: false }
  );

// Defense lists, in display order (checked by the race controller)
const raceDefenseField = (refKey: 'damageType' | 'condition') => ({
  type: [raceDefenseSchema(refKey)],
  default: []
});

// The mechanics of one trait on this race (RaceTraitLink in @mod20/types)
const raceTraitSchema = new Schema(
  {
    trait: {
      type: Schema.Types.ObjectId,
      ref: 'Trait',
      required: true
    },
    level: {
      type: Number,
      min: [1, 'A trait level must be at least 1'],
      validate: {
        validator: Number.isInteger,
        message: 'A trait level must be a whole number'
      }
    },
    // A feature's uses (FeatureUses): amounts can't count a column (a race
    // has no class table)
    uses: { type: featureUsesSchema, default: undefined },
    // Choices with a feature's shape (Breath Weapon's damage type)
    choices: { type: [featureChoiceSchema], default: [] }
  },
  { _id: false }
);
// Proficiencies the trait grants on this race (Skillful: one skill of your choice)
addProficiencyGrants(raceTraitSchema, 'proficiencies');
// Feats the trait grants on this race (Human: Versatile), checked by parseFeatGrants
raceTraitSchema.add({ featGrants: { type: [featGrantSchema], default: [] } });
// Powers the trait grants on this race (PowerGrant), checked by parsePowerGrants
raceTraitSchema.add({ powerGrants: { type: [powerGrantSchema], default: [] } });

// A titled lore section (RaceLoreSectionType in @mod20/types). Keeps its _id,
// sent as `id`, so a section stays the same section across edits.
const MAX_LORE_SECTIONS = 20;
const raceLoreSectionSchema = new Schema(
  {
    title: {
      type: String,
      required: [true, 'A lore section needs a title'],
      trim: true,
      minlength: [1, 'A lore section needs a title'],
      maxlength: [80, 'A lore section title must have 80 characters or fewer']
    },
    body: {
      type: String,
      trim: true,
      default: ''
    },
    order: {
      type: Number,
      required: true
    }
  },
  {
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// In-page lineage choices (RaceLineageType in @mod20/types). Lineages and
// options keep their _id, sent as `id`, so a character can record its pick.
// The race controller checks names, option counts and levels.
const virtualIds = { toJSON: { virtuals: true }, toObject: { virtuals: true } };
const raceLineageOptionSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, trim: true, maxlength: 500 },
    // The option's mechanics (RaceLineageOption): its senses and movement
    // replace the race's own of the same type
    resistances: { type: [raceDefenseSchema('damageType')], default: [] },
    senses: { type: [raceSenseSchema], default: [] },
    movement: { type: [raceMovementSchema], default: [] },
    levels: {
      type: [
        new Schema(
          {
            level: { type: Number, required: true, min: 1 },
            text: { type: String, required: true, trim: true, maxlength: 1000 },
            // The powers the level grants, when they are real powers (Drow:
            // Faerie Fire at 3)
            powerGrants: { type: [powerGrantSchema], default: [] }
          },
          { _id: false }
        )
      ],
      default: []
    }
  },
  virtualIds
);
addProficiencyGrants(raceLineageOptionSchema, 'proficiencies');
const raceLineageSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 80 },
    description: { type: String, trim: true },
    // The abilities the player picks the lineage's spellcasting ability from
    castingAbilities: { type: [{ type: Schema.Types.ObjectId, ref: 'Ability' }], default: [] },
    options: { type: [raceLineageOptionSchema], default: [] }
  },
  virtualIds
);

// Stored shape: shared scalar fields plus ObjectId references.
// Clients send RaceInput (ids) and receive RaceType (populated).
interface RaceDocument extends RaceFields {
  slug: string;
  system: Types.ObjectId;
  creatureType: Types.ObjectId; // SystemListItem of kind 'creature-types'
  size: { options: Types.ObjectId[]; description?: string }; // SystemListItems of kind 'sizes'
  traits: Array<
    RaceTraitLink & {
      trait: Types.ObjectId;
      proficiencies: ProficiencyGrant<Types.ObjectId>[];
      featGrants: Array<{ type: 'fixed' | 'choice'; feats?: Types.ObjectId[]; categories?: Types.ObjectId[] }>;
      powerGrants: StoredPowerGrant[];
    }
  >;
  senses: Array<RaceSenseLink & { sense: Types.ObjectId }>; // SystemListItems of kind 'sense-types'
  // SystemListItems of kind 'movement-types'
  movement: Array<{
    _id: Types.ObjectId;
    movementType: Types.ObjectId;
    speed?: number;
    equalTo?: Types.ObjectId;
    note?: string;
    order: number;
  }>;
  // SystemListItems of kind 'damage-types'
  resistances: Array<{ damageType: Types.ObjectId; note?: string }>;
  immunities: Array<{ damageType: Types.ObjectId; note?: string }>;
  vulnerabilities: Array<{ damageType: Types.ObjectId; note?: string }>;
  // SystemListItems of kind 'conditions'
  conditionAdvantages: Array<{ condition: Types.ObjectId; note?: string }>;
  conditionImmunities: Array<{ condition: Types.ObjectId; note?: string }>;
  lore: Array<{ _id: Types.ObjectId; title: string; body: string; order: number }>;
  lineages: Array<{
    _id: Types.ObjectId;
    name: string;
    description?: string;
    options: Array<{ _id: Types.ObjectId; name: string; description?: string; levels: RaceLineageLevel[] }>;
  }>;
  // Subraces (one level deep; checked by the race controller)
  parentRace: Types.ObjectId | null;
  hiddenParentTraits: Types.ObjectId[]; // Ids of the parent's traits this subrace doesn't show
  createdAt: Date;
  updatedAt: Date;
}

const raceSchema = new Schema<RaceDocument>(
  {
    name: {
      type: String,
      required: [true, 'A Race must have a name'],
      trim: true,
      minlength: 2,
      maxlength: 40
    },
    slug: {
      type: String,
      required: [true, 'A Race must have a slug'],
      lowercase: true
    },
    introduction: {
      type: String,
      trim: true
    },
    system: {
      type: Schema.Types.ObjectId,
      ref: 'System',
      required: true
    },
    // From the system's creature-types list (checked by the race controller)
    creatureType: {
      type: Schema.Types.ObjectId,
      ref: 'SystemListItem',
      required: [true, 'A Race must have a creature type']
    },
    // Titled rich-text lore sections in order (RaceLoreSectionType)
    lore: {
      type: [raceLoreSectionSchema],
      default: [],
      validate: {
        validator: (sections: unknown[]) => sections.length <= MAX_LORE_SECTIONS,
        message: `A race can have at most ${MAX_LORE_SECTIONS} lore sections`
      }
    },
    // In-page lineage choices in display order (checked by the race controller)
    lineages: {
      type: [raceLineageSchema],
      default: []
    },
    // Choices from the system's sizes list (checked by the race controller)
    size: {
      options: {
        type: [{ type: Schema.Types.ObjectId, ref: 'SystemListItem' }],
        default: []
      },
      description: {
        type: String,
        trim: true
      }
    },
    // Movements in order, with types from the system's movement-types list
    movement: {
      type: [raceMovementSchema],
      default: [],
      validate: {
        validator: (entries: Array<{ movementType: unknown; speed?: number; equalTo?: unknown }>) => {
          const problem = findMovementProblem(entries);
          if (problem) throw new Error(problem);
          return true;
        }
      }
    },
    images: {
      type: [
        {
          imageId: {
            type: String,
            required: true
          },
          orderby: {
            type: Number,
            required: true
          }
        }
      ],
      default: [],
      validate: {
        validator: function(
          images: Array<{ imageId: string; orderby: number }>
        ) {
          return images.length <= 9;
        },
        message: 'A race cannot have more than 9 images'
      }
    },
    backgroundImageId: String,
    characterSheets: {
      type: [
        {
          name: {
            type: String,
            required: true
          },
          fileId: {
            type: String,
            required: true
          },
          orderby: {
            type: Number,
            required: true,
            default: 0
          }
        }
      ],
      default: []
    },
    // Senses in display order (checked by the race controller)
    senses: {
      type: [raceSenseSchema],
      default: []
    },
    // Damage and condition defenses (RaceDamageDefenseType /
    // RaceConditionDefenseType in @mod20/types). The race controller checks
    // the items come from the system's lists, each in one list of its group.
    resistances: raceDefenseField('damageType'),
    immunities: raceDefenseField('damageType'),
    vulnerabilities: raceDefenseField('damageType'),
    conditionAdvantages: raceDefenseField('condition'),
    conditionImmunities: raceDefenseField('condition'),
    // Trait links in display order. The race controller checks the traits
    // belong to the race's system and the level is within its max level.
    traits: {
      type: [raceTraitSchema],
      default: []
    },
    features_description: {
      type: String,
      trim: true
    },
    parentRace: {
      type: Schema.Types.ObjectId,
      ref: 'Race',
      default: null
    },
    hiddenParentTraits: {
      type: [{ type: Schema.Types.ObjectId, ref: 'Trait' }],
      default: []
    },
    createdAt: {
      type: Date,
      default: Date.now
    },
    updatedAt: {
      type: Date,
      default: Date.now
    }
  },
  {
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// Add compound unique index for name + system and slug + system
raceSchema.index({ name: 1, system: 1 }, { unique: true });
raceSchema.index({ slug: 1, system: 1 }, { unique: true });
// A system's races by name (lists, search, navigation)
raceSchema.index({ system: 1, name: 1 });

raceSchema.pre('validate', setSlug);
raceSchema.pre('findOneAndUpdate', setSlug);

// A race's subraces (races whose parentRace is this race)
raceSchema.virtual('subraces', {
  ref: 'Race',
  localField: '_id',
  foreignField: 'parentRace'
});

// Populated shape must match RaceType in @mod20/types
raceSchema.pre(/^find/, function(this: any, next: () => void) {
  if (this.options.skipPopulation) return next();

  // Parent and subraces are summaries (RaceSummaryType). skipPopulation stops
  // their own queries populating in turn (a parent's subraces' parent, ...).
  const summaryOptions = { sort: { name: 1 }, skipPopulation: true };

  this.populate({
    path: 'creatureType',
    select: '-__v'
  }).populate({
    // Size choices follow the list's own order (smallest to largest)
    path: 'size.options',
    select: '-__v',
    options: { sort: { order: 1 } }
  }).populate({
    path: 'senses.sense',
    select: '-__v'
  }).populate({
    path: 'movement.movementType',
    select: '-__v'
  }).populate({
    path: [
      'resistances.damageType',
      'immunities.damageType',
      'vulnerabilities.damageType',
      'conditionAdvantages.condition',
      'conditionImmunities.condition'
    ].join(' '),
    select: '-__v'
  }).populate({
    path: 'traits.trait',
    select: '-__v'
  }).populate({
    // Skills or list items, by each grant's category (ProficiencyOptionType)
    // and tool groups (ProficiencyOptionType)
    path: 'traits.proficiencies.options traits.proficiencies.group',
    select: 'name description',
    options: { skipPopulation: true }
  })
    .populate(featGrantPopulates('traits.featGrants'))
    .populate(powerGrantPopulates('traits.powerGrants'))
    .populate(featureUsesPopulates('traits.uses'))
    .populate(featureChoicePopulates('traits.choices'))
    .populate(powerGrantPopulates('lineages.options.levels.powerGrants'))
    // Lineage options' mechanics and the lineage's casting abilities
    // Stored in the system's order (parseRaceLineages)
    .populate({ path: 'lineages.castingAbilities', select: 'name abbr description order' })
    .populate({
      path: 'lineages.options.resistances.damageType lineages.options.senses.sense lineages.options.movement.movementType',
      select: '-__v'
    })
    .populate({
      path: 'lineages.options.proficiencies.options lineages.options.proficiencies.group',
      select: 'name description',
      options: { skipPopulation: true }
    })
    .populate({ path: 'parentRace', select: 'name slug', options: summaryOptions })
    // parentRace is selected so the virtual can match subraces to this race
    .populate({ path: 'subraces', select: 'name slug parentRace', options: summaryOptions });
  next();
});

const Race = mongoose.model<RaceDocument>('Race', raceSchema);

module.exports = Race;
