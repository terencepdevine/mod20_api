import mongoose, { Schema } from 'mongoose';
import { SystemType } from '@mod20/types/src/SystemType';
import {
  DEFAULT_MAX_LEVEL,
  DEFAULT_MULTICLASSING,
  defaultProficiencyBonus,
  isMulticlassScore,
  isProficiencyBonusValue,
  MULTICLASS_SCORE_MAX,
  MULTICLASS_SCORE_MIN,
  MAX_LEVEL_MAX,
  MAX_LEVEL_MIN,
  PROFICIENCY_BONUS_MAX,
  PROFICIENCY_BONUS_MIN
} from '../utils/systemGameplay';
import {
  ABBREVIATION_MAX_LENGTH,
  CURRENCY_NAME_MAX_LENGTH,
  DEFAULT_UNITS,
  MAX_CURRENCIES,
  UNIT_NAME_MAX_LENGTH
} from '../utils/currencyUnits';
import { addProficiencyGrants } from './schemas/proficiencyGrantSchema';
const setSlug = require('../utils/setSlug');
const AppError = require('../utils/appError');

// Mongoose document type extends SystemType but with Date instead of string for timestamps
interface SystemDocument extends Omit<SystemType, 'createdAt' | 'updatedAt'> {
  createdAt: Date;
  updatedAt: Date;
}

// SystemIntroduction subdocument schema
const systemIntroductionSchema = new Schema({
  excerpt: String,
  introduction: String,
  featuredImageId: String,
  thumbnailImageId: String
}, { _id: false });

// A coin (SystemCurrency). Keeps its _id, sent as `id`: prices point at it.
// Checked by parseCurrencies.
const systemCurrencySchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: CURRENCY_NAME_MAX_LENGTH },
  abbreviation: { type: String, required: true, trim: true, maxlength: ABBREVIATION_MAX_LENGTH },
  value: {
    type: Number,
    required: true,
    min: [1, 'A currency value must be at least 1'],
    validate: { validator: Number.isInteger, message: 'A currency value must be a whole number' }
  }
}, { toJSON: { virtuals: true }, toObject: { virtuals: true } });

// A unit of measurement (SystemUnit), checked by parseUnits
const systemUnitSchema = (fallback: { name: string; abbreviation: string }) =>
  new Schema({
    name: { type: String, required: true, trim: true, default: fallback.name, maxlength: UNIT_NAME_MAX_LENGTH },
    abbreviation: {
      type: String,
      required: true,
      trim: true,
      default: fallback.abbreviation,
      maxlength: ABBREVIATION_MAX_LENGTH
    }
  }, { _id: false });

// SystemGameplay subdocument schema
const systemGameplaySchema = new Schema({
  maxLevel: {
    type: Number,
    default: DEFAULT_MAX_LEVEL,
    min: [MAX_LEVEL_MIN, `Max level must be at least ${MAX_LEVEL_MIN}`],
    max: [MAX_LEVEL_MAX, `Max level must be ${MAX_LEVEL_MAX} or less`]
  },
  // One bonus per level (length maxLevel, checked below); the 5e progression by default
  proficiencyBonus: {
    type: [Number],
    default: function (this: { maxLevel?: number }) {
      return defaultProficiencyBonus(this.maxLevel);
    },
    validate: {
      validator: (values: number[]) => values.every(isProficiencyBonusValue),
      message: `Proficiency bonuses must be whole numbers from ${PROFICIENCY_BONUS_MIN} to ${PROFICIENCY_BONUS_MAX}`
    }
  },
  // The ability whose modifier adds to hit points (seeded to Constitution)
  hitPointAbility: {
    type: Schema.Types.ObjectId,
    ref: 'Ability',
    default: null
  },
  // Multiclassing rules (SystemMulticlassing), checked by parseGameplaySettings
  multiclassing: {
    type: new Schema({
      enabled: { type: Boolean, default: DEFAULT_MULTICLASSING.enabled },
      minimumScore: {
        type: Number,
        default: DEFAULT_MULTICLASSING.minimumScore,
        validate: {
          validator: isMulticlassScore,
          message: `The multiclassing minimum score must be a whole number from ${MULTICLASS_SCORE_MIN} to ${MULTICLASS_SCORE_MAX}`
        }
      }
    }, { _id: false }),
    default: () => ({})
  },
  // Coins, from the smallest (SystemCurrency); parseGameplaySettings sets the
  // 5e coins on a new system
  currencies: {
    type: [systemCurrencySchema],
    default: [],
    validate: {
      validator: (currencies: unknown[]) => currencies.length <= MAX_CURRENCIES,
      message: `A system can have at most ${MAX_CURRENCIES} currencies`
    }
  },
  // The currency prices are shown in by default: one of currencies
  displayCurrency: {
    type: Schema.Types.ObjectId,
    default: null
  },
  units: {
    type: new Schema({
      distance: { type: systemUnitSchema(DEFAULT_UNITS.distance), default: () => ({}) },
      weight: { type: systemUnitSchema(DEFAULT_UNITS.weight), default: () => ({}) }
    }, { _id: false }),
    default: () => ({})
  },
  abilities: [{
    type: Schema.Types.ObjectId,
    ref: 'Ability'
  }],
  skills: [{
    type: Schema.Types.ObjectId,
    ref: 'Skill'
  }],
  languages: [{
    type: Schema.Types.ObjectId,
    ref: 'Language'
  }]
}, { _id: false });

// The languages every character knows: language grants only, checked by
// parseStartingLanguages. A new system gets the 2024 default (seedLanguages).
addProficiencyGrants(systemGameplaySchema, 'startingLanguages');

// On save; updates are fitted to maxLevel by parseGameplaySettings
systemGameplaySchema.pre('validate', function (this: { maxLevel: number; proficiencyBonus: number[] }) {
  if (this.proficiencyBonus.length !== this.maxLevel) {
    throw new AppError(`proficiencyBonus must have one value per level (${this.maxLevel})`, 400);
  }
});

// What a system calls one kind of entity (SystemEntityLabel)
const entityLabelSchema = new Schema({
  singular: { type: String, trim: true, maxlength: [30, 'A label must have 30 characters or fewer'] },
  plural: { type: String, trim: true, maxlength: [30, 'A label must have 30 characters or fewer'] }
}, { _id: false });

// SystemGuide subdocument schema (placeholder for future content)
const systemGuideSchema = new Schema({
  // TODO: Add GM-facing content fields
}, { _id: false });

const systemSchema = new Schema<SystemDocument>(
  {
    name: {
      type: String,
      required: [true, 'A System must have a name'],
      unique: true,
      trim: true,
      minlength: 4,
      maxlength: 40
    },
    slug: {
      type: String
    },
    backgroundImageId: {
      type: String,
      required: false
    },
    // Display names (SystemLabels). Only labels the system sets are stored;
    // the client falls back to its defaults. Normalised by parseSystemLabels.
    labels: {
      type: new Schema(
        {
          race: { type: entityLabelSchema },
          role: { type: entityLabelSchema },
          subrole: { type: entityLabelSchema },
          equipment: { type: entityLabelSchema },
          feat: { type: entityLabelSchema },
          background: { type: entityLabelSchema }
        },
        { _id: false }
      )
    },

    // Required nested sections
    introduction: {
      type: systemIntroductionSchema,
      default: () => ({})
    },
    character: {
      type: Schema.Types.ObjectId,
      ref: 'SystemCharacter',
      required: false // Will be created in pre-save hook
    },
    gameplay: {
      type: systemGameplaySchema,
      default: () => ({})
    },
    guide: {
      type: systemGuideSchema,
      default: () => ({})
    },

    // Required timestamps
    createdAt: {
      type: Date,
      required: true,
      default: Date.now
    },
    updatedAt: {
      type: Date,
      required: true,
      default: Date.now
    }
  },
  {
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

systemSchema.pre('validate', setSlug);
systemSchema.pre('findOneAndUpdate', setSlug);

// A new system gets its SystemCharacter (isNew is Mongoose's flag for an unsaved document)
systemSchema.pre('save', async function(this: mongoose.HydratedDocument<SystemDocument>, next: () => void) {
  if (this.isNew && !this.character) {
    try {
      const SystemCharacter = mongoose.model('SystemCharacter');
      const newSystemCharacter = await SystemCharacter.create({
        name: `${this.name} System Character`
      });
      this.character = newSystemCharacter._id;
    } catch (err) {
      throw err;
    }
  }
  next();
});

systemSchema.pre(/^find/, function(this: any, next: () => void) {
  if (this.options.skipPopulation) return next();

  this.populate({
    path: 'character',
    select: '-__v'
  }).populate({
    path: 'gameplay.abilities',
    select: 'name description abbr system order',
    options: { sort: { order: 1 } }
  }).populate({
    path: 'gameplay.skills',
    select: 'name description relatedAbility system order',
    options: { sort: { order: 1 } }
  }).populate({
    path: 'gameplay.hitPointAbility',
    select: 'name description abbr system order'
  }).populate({
    path: 'gameplay.languages',
    select: 'name description order category',
    options: { sort: { order: 1 } }
  }).populate({
    path: 'gameplay.startingLanguages.options gameplay.startingLanguages.group',
    select: 'name description'
  });
  next();
});

const System = mongoose.model<SystemDocument>(
  'System',
  systemSchema
);

module.exports = System;
