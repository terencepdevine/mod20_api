import mongoose, { Schema, Model, Types } from 'mongoose';
import { EquipmentKind, WeaponKind } from '@mod20/types';
import {
  EQUIPMENT_KINDS,
  EQUIPMENT_NAME_MAX_LENGTH,
  EQUIPMENT_NAME_MIN_LENGTH,
  WEAPON_KINDS
} from '../utils/equipmentInput';
import { MAX_GALLERY_IMAGES } from '../utils/mediaInput';
const setSlug = require('../utils/setSlug');

// Stored shape. Clients send EquipmentInput (ids) and receive EquipmentType
// (populated). Every field is checked by parseEquipmentInput; the schema
// keeps the shape.
interface EquipmentDocument {
  name: string;
  slug: string;
  type: EquipmentKind;
  description?: string;
  cost?: { amount: number; currency: Types.ObjectId };
  weight?: number;
  images: Array<{ imageId: string; orderby: number }>;
  system: Types.ObjectId;
  weapon?: {
    category: Types.ObjectId;
    kind: WeaponKind;
    damage: { dice: string; damageType: Types.ObjectId };
    properties: Array<{
      property: Types.ObjectId;
      range?: { normal: number; long: number };
      versatileDice?: string;
      ammunition?: Types.ObjectId;
    }>;
    mastery?: Types.ObjectId;
  };
  armor?: {
    category: Types.ObjectId;
    armorClass: { base: number; ability?: { ability: Types.ObjectId; max?: number }; isBonus: boolean };
    requirement?: { ability: Types.ObjectId; score: number };
    disadvantageSkill?: Types.ObjectId;
  };
  tool?: {
    proficiency: Types.ObjectId;
    ability: Types.ObjectId;
    utilize: Array<{ text: string; dc?: number }>;
    craft: Types.ObjectId[];
  };
  gear?: { category: Types.ObjectId };
  pack?: { contents: Array<{ item: Types.ObjectId; quantity: number }> };
  createdAt: Date;
  updatedAt: Date;
}

const listItemRef = { type: Schema.Types.ObjectId, ref: 'SystemListItem' };
const equipmentRef = { type: Schema.Types.ObjectId, ref: 'Equipment' };
const noId = { _id: false };

const weaponSchema = new Schema(
  {
    category: { ...listItemRef, required: true },
    kind: { type: String, required: true, enum: WEAPON_KINDS },
    damage: {
      type: new Schema({ dice: { type: String, required: true }, damageType: { ...listItemRef, required: true } }, noId),
      required: true
    },
    properties: {
      type: [
        new Schema(
          {
            property: { ...listItemRef, required: true },
            range: new Schema({ normal: Number, long: Number }, noId),
            versatileDice: String,
            ammunition: equipmentRef
          },
          noId
        )
      ],
      default: []
    },
    mastery: listItemRef
  },
  noId
);

const armorSchema = new Schema(
  {
    category: { ...listItemRef, required: true },
    armorClass: {
      type: new Schema(
        {
          base: { type: Number, required: true },
          // The ability whose modifier adds, up to max (5e: Dexterity)
          ability: new Schema(
            { ability: { type: Schema.Types.ObjectId, ref: 'Ability', required: true }, max: Number },
            noId
          ),
          isBonus: { type: Boolean, required: true }
        },
        noId
      ),
      required: true
    },
    // An ability score its wearer needs (5e Plate: Strength 15)
    requirement: new Schema(
      { ability: { type: Schema.Types.ObjectId, ref: 'Ability', required: true }, score: { type: Number, required: true } },
      noId
    ),
    // A skill its wearer has Disadvantage on (5e: Stealth)
    disadvantageSkill: { type: Schema.Types.ObjectId, ref: 'Skill' }
  },
  noId
);

const toolSchema = new Schema(
  {
    proficiency: { ...listItemRef, required: true },
    ability: { type: Schema.Types.ObjectId, ref: 'Ability', required: true },
    utilize: { type: [new Schema({ text: { type: String, required: true }, dc: Number }, noId)], default: [] },
    craft: { type: [equipmentRef], default: [] }
  },
  noId
);

const gearSchema = new Schema({ category: { ...listItemRef, required: true } }, noId);

const packSchema = new Schema(
  {
    contents: {
      type: [new Schema({ item: { ...equipmentRef, required: true }, quantity: { type: Number, required: true } }, noId)],
      default: []
    }
  },
  noId
);

const equipmentSchema = new Schema<EquipmentDocument>(
  {
    name: {
      type: String,
      required: [true, 'An item must have a name'],
      trim: true,
      minlength: [EQUIPMENT_NAME_MIN_LENGTH, `An item name must have at least ${EQUIPMENT_NAME_MIN_LENGTH} characters`],
      maxlength: [EQUIPMENT_NAME_MAX_LENGTH, `An item name must have ${EQUIPMENT_NAME_MAX_LENGTH} characters or fewer`]
    },
    slug: {
      type: String,
      required: [true, 'An item must have a slug'],
      lowercase: true
    },
    // Chosen on create; its details live in the field of the same name
    type: {
      type: String,
      required: true,
      immutable: true,
      enum: { values: EQUIPMENT_KINDS, message: 'Unknown equipment type: {VALUE}' }
    },
    // Rich text HTML
    description: {
      type: String,
      trim: true
    },
    // A Price: whole amount of one of the system's currencies
    cost: new Schema(
      {
        amount: { type: Number, required: true },
        currency: { type: Schema.Types.ObjectId, required: true }
      },
      noId
    ),
    // In the system's weight unit
    weight: Number,
    images: {
      type: [
        new Schema({ imageId: { type: String, required: true }, orderby: { type: Number, required: true } }, noId)
      ],
      default: [],
      validate: {
        validator: (images: unknown[]) => images.length <= MAX_GALLERY_IMAGES,
        message: `An item cannot have more than ${MAX_GALLERY_IMAGES} images`
      }
    },
    system: {
      type: Schema.Types.ObjectId,
      ref: 'System',
      required: true,
      immutable: true
    },
    weapon: weaponSchema,
    armor: armorSchema,
    tool: toolSchema,
    gear: gearSchema,
    pack: packSchema
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true }
  }
);

// Slugs are unique within a system: every lookup is by { slug, system }
equipmentSchema.index({ slug: 1, system: 1 }, { unique: true });
// Lists: by name, or one type's by name
equipmentSchema.index({ system: 1, type: 1, name: 1 });
equipmentSchema.index({ system: 1, name: 1 });

equipmentSchema.pre('validate', setSlug);
equipmentSchema.pre('findOneAndUpdate', setSlug);

// Populated shape must match EquipmentType in @mod20/types: list items and
// abilities in full, other items as summaries (EquipmentSummary)
equipmentSchema.pre(/^find/, function(this: any, next: () => void) {
  if (this.options.skipPopulation) return next();

  this.populate({
    path: 'weapon.category weapon.damage.damageType weapon.properties.property weapon.mastery armor.category tool.proficiency gear.category',
    select: 'name description'
  })
    .populate({ path: 'tool.ability armor.armorClass.ability.ability armor.requirement.ability', select: 'name abbr description' })
    .populate({ path: 'armor.disadvantageSkill', select: 'name description', options: { skipPopulation: true } })
    .populate({
      path: 'weapon.properties.ammunition tool.craft pack.contents.item',
      select: 'name slug type',
      options: { skipPopulation: true }
    });
  next();
});

const Equipment: Model<EquipmentDocument> = mongoose.model<EquipmentDocument>('Equipment', equipmentSchema);

module.exports = Equipment;
