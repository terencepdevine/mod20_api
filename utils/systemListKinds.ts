import { AreaMeasurement, SystemListKind, SystemListLinkField, SystemUnit, TimeUnitKind } from '@mod20/types';

interface SystemListDefault {
  name: string;
  description?: string;
  isDefault?: boolean; // Only in kinds listed in SYSTEM_LIST_KINDS_WITH_DEFAULT
  // Only in kinds with a SYSTEM_LIST_LINKS entry: the name of a default of
  // the linked kind (Lute: Musical Instruments)
  link?: string;
  // Only in time-units: an action type, a reaction or a length of time
  timeKind?: TimeUnitKind;
  // Only in area-shapes: what a power's area of the shape measures, in order
  measurements?: AreaMeasurement[];
  // Only in sizes: the square a creature occupies, in the system's distance
  // unit, and its carrying capacity multiplier
  space?: number;
  carryMultiplier?: number;
}

/**
 * A distance in seeded text, written in the system's distance unit when the
 * system's lists are seeded (renderSeedText): distance(5) is "5 feet" in a
 * system that measures in feet.
 */
const distance = (amount: number) => `{distance:${amount}}`;
const DISTANCE_TOKEN = /\{distance:(\d+(?:\.\d+)?)\}/g;

/** Seeded text with its distances in the given unit ("within 5 feet") */
export const renderSeedText = (text: string, unit: Pick<SystemUnit, 'name' | 'plural'>): string =>
  text.replace(DISTANCE_TOKEN, (_token, amount: string) => `${amount} ${Number(amount) === 1 ? unit.name : unit.plural}`);

export interface SystemListLink {
  field: SystemListLinkField; // Where the item stores the linked id
  kind: SystemListKind; // The list the linked item comes from
}

/**
 * Kinds whose items can link to an item of another list: a tool's group
 * (Lute: Musical Instruments), and the category a weapon or armor
 * proficiency covers (Martial Weapons: every Martial weapon). Each link is
 * optional and stored in its own field.
 */
export const SYSTEM_LIST_LINKS: Partial<Record<SystemListKind, SystemListLink>> = {
  'weapon-proficiencies': { field: 'weaponCategory', kind: 'weapon-categories' },
  'armor-proficiencies': { field: 'armorCategory', kind: 'armor-categories' },
  'tool-proficiencies': { field: 'group', kind: 'tool-groups' }
};

export const SYSTEM_LIST_LINK_FIELDS: readonly SystemListLinkField[] = ['group', 'weaponCategory', 'armorCategory'];

const ARTISANS_TOOLS = "Artisan's Tools";
const GAMING_SETS = 'Gaming Sets';
const MUSICAL_INSTRUMENTS = 'Musical Instruments';
const SIMPLE = 'Simple';
const MARTIAL = 'Martial';
const LIGHT_ARMOR = 'Light Armor';
const MEDIUM_ARMOR = 'Medium Armor';
const HEAVY_ARMOR = 'Heavy Armor';
const SHIELD = 'Shield';
// The seeded recharges, named so a new system's 5e resource tables can point
// at them as they are seeded. Nothing looks them up by name afterwards.
export const RECHARGE_SHORT_REST = 'Short Rest';
export const RECHARGE_LONG_REST = 'Long Rest';

/**
 * Kinds whose list can mark one item as the default. Movement types: the
 * default is shown simply as "Speed" (Walk in 5e). Creature types: the type
 * a new race gets when it names none (Humanoid in 5e).
 */
export const SYSTEM_LIST_KINDS_WITH_DEFAULT: readonly SystemListKind[] = ['movement-types', 'creature-types'];

/**
 * Kinds whose items can give a space (in the system's distance unit,
 * decimals allowed: Tiny is 2.5) and a carrying capacity multiplier. Both
 * optional, above 0.
 */
export const SYSTEM_LIST_KINDS_WITH_SPACE: readonly SystemListKind[] = ['sizes'];
export const SIZE_SPACE_MAX = 1000;
export const CARRY_MULTIPLIER_MAX = 100;

/**
 * Kinds whose items say what they measure (timeKind, required there): time
 * units are action types (Action), reactions (Reaction) or lengths (Minute)
 */
export const SYSTEM_LIST_KINDS_WITH_TIME_KIND: readonly SystemListKind[] = ['time-units'];
export const TIME_UNIT_KINDS: readonly TimeUnitKind[] = ['action', 'reaction', 'length'];

/**
 * Kinds whose items list the measurements an area of them has (measurements,
 * required there): a Sphere has a radius, a Cylinder a radius and a height
 */
export const SYSTEM_LIST_KINDS_WITH_MEASUREMENTS: readonly SystemListKind[] = ['area-shapes'];
export const AREA_MEASUREMENTS: readonly AreaMeasurement[] = ['radius', 'diameter', 'length', 'width', 'height', 'size', 'distance'];
export const AREA_MEASUREMENTS_MAX = 3;

/**
 * 5e defaults every new system is seeded with. Keyed by every SystemListKind,
 * so the compiler flags a kind added to @mod20/types without defaults here.
 */
export const SYSTEM_LIST_DEFAULTS: Record<SystemListKind, SystemListDefault[]> = {
  'creature-types': [
    { name: 'Aberration' },
    { name: 'Beast' },
    { name: 'Celestial' },
    { name: 'Construct' },
    { name: 'Dragon' },
    { name: 'Elemental' },
    { name: 'Fey' },
    { name: 'Fiend' },
    { name: 'Giant' },
    { name: 'Humanoid', isDefault: true },
    { name: 'Monstrosity' },
    { name: 'Ooze' },
    { name: 'Plant' },
    { name: 'Undead' }
  ],
  // The space and carrying capacity multiplier of each size (2024)
  sizes: [
    { name: 'Tiny', description: '<p>Four Tiny creatures fit in one square.</p>', space: 2.5, carryMultiplier: 0.5 },
    { name: 'Small', description: '<p>Fills one square.</p>', space: 5, carryMultiplier: 1 },
    { name: 'Medium', description: '<p>Fills one square.</p>', space: 5, carryMultiplier: 1 },
    { name: 'Large', description: '<p>Fills 2 by 2 squares.</p>', space: 10, carryMultiplier: 2 },
    { name: 'Huge', description: '<p>Fills 3 by 3 squares.</p>', space: 15, carryMultiplier: 4 },
    { name: 'Gargantuan', description: '<p>Fills 4 by 4 squares.</p>', space: 20, carryMultiplier: 8 }
  ],
  'movement-types': [
    { name: 'Walk', isDefault: true },
    { name: 'Burrow' },
    { name: 'Climb' },
    { name: 'Fly' },
    { name: 'Swim' }
  ],
  // Rules text is shared by every race with the sense; races add a range
  'sense-types': [
    {
      name: 'Blindsight',
      description:
        '<p>Within its range, you can perceive your surroundings without relying on sight. You can see things that are invisible or hidden in darkness, but not through total cover.</p>'
    },
    {
      name: 'Darkvision',
      description:
        '<p>Within its range, you can see in dim light as if it were bright light, and in darkness as if it were dim light. You can\'t make out colors in darkness, only shades of gray.</p>'
    },
    {
      name: 'Tremorsense',
      description:
        '<p>Within its range, you can detect and pinpoint the location of creatures and moving objects that are in contact with the same surface as you, such as the ground or a wall, as long as you are touching it too.</p>'
    },
    {
      name: 'Truesight',
      description:
        '<p>Within its range, you can see in normal and magical darkness, see invisible creatures and objects, see through visual illusions, and perceive the true form of shapechangers and creatures transformed by magic.</p>'
    }
  ],
  'damage-types': [
    { name: 'Acid' },
    { name: 'Bludgeoning' },
    { name: 'Cold' },
    { name: 'Fire' },
    { name: 'Force' },
    { name: 'Lightning' },
    { name: 'Necrotic' },
    { name: 'Piercing' },
    { name: 'Poison' },
    { name: 'Psychic' },
    { name: 'Radiant' },
    { name: 'Slashing' },
    { name: 'Thunder' }
  ],
  // Rules text is shared by everything that grants advantage against or
  // immunity to the condition
  // immunity to the condition. Follows the 2024 rules glossary (SRD 5.2).
  conditions: [
    {
      name: 'Blinded',
      description:
        "<p>You can't see, and you automatically fail any ability check that requires sight. Attack rolls against you have Advantage, and your attack rolls have Disadvantage.</p>"
    },
    {
      name: 'Charmed',
      description:
        "<p>You can't attack the charmer or target them with damaging abilities or magical effects, and the charmer has Advantage on any ability check to interact with you socially.</p>"
    },
    {
      name: 'Deafened',
      description: "<p>You can't hear, and you automatically fail any ability check that requires hearing.</p>"
    },
    {
      name: 'Exhaustion',
      description: `<p>Exhaustion has levels 1 to 6, and each time you gain it, it rises by 1. Each level gives -2 on your D20 Tests and -${distance(5)} of Speed. Finishing a Long Rest removes one level, and you die at level 6.</p>`
    },
    {
      name: 'Frightened',
      description:
        "<p>While the source of your fear is within line of sight, you have Disadvantage on ability checks and attack rolls. You can't willingly move closer to it.</p>"
    },
    {
      name: 'Grappled',
      description:
        "<p>Your Speed is 0 and can't increase, and you have Disadvantage on attack rolls against anyone but the grappler. The grappler can drag or carry you when it moves. The condition ends if the grappler is Incapacitated or you leave the grapple's range.</p>"
    },
    {
      name: 'Incapacitated',
      description:
        "<p>You can't take any action, Bonus Action or Reaction, your Concentration ends, and you can't speak. You have Disadvantage on Initiative rolls.</p>"
    },
    {
      name: 'Invisible',
      description:
        "<p>You have Advantage on Initiative rolls, and effects that need to see you don't affect you unless their creator can see you. Attack rolls against you have Disadvantage, and your attack rolls have Advantage, except against a creature that can see you. What you wear or carry is hidden too.</p>"
    },
    {
      name: 'Paralyzed',
      description: `<p>You have the Incapacitated condition, and your Speed is 0 and can't increase. You automatically fail Strength and Dexterity saving throws, attack rolls against you have Advantage, and any hit from within ${distance(5)} is a Critical Hit.</p>`
    },
    {
      name: 'Petrified',
      description:
        "<p>You and the nonmagical objects you wear and carry turn into an inanimate substance such as stone. You have the Incapacitated condition, and your Speed is 0 and can't increase. Attack rolls against you have Advantage, and you automatically fail Strength and Dexterity saving throws. You have Resistance to all damage and Immunity to the Poisoned condition.</p>"
    },
    {
      name: 'Poisoned',
      description: '<p>You have Disadvantage on attack rolls and ability checks.</p>'
    },
    {
      name: 'Prone',
      description: `<p>You can only crawl, or spend half your Speed to stand up and end the condition. Your attack rolls have Disadvantage. Attack rolls against you have Advantage from within ${distance(5)}, and Disadvantage from farther away.</p>`
    },
    {
      name: 'Restrained',
      description:
        "<p>Your Speed is 0 and can't increase. Attack rolls against you have Advantage, your attack rolls have Disadvantage, and you have Disadvantage on Dexterity saving throws.</p>"
    },
    {
      name: 'Stunned',
      description:
        '<p>You have the Incapacitated condition. You automatically fail Strength and Dexterity saving throws, and attack rolls against you have Advantage.</p>'
    },
    {
      name: 'Unconscious',
      description: `<p>You have the Incapacitated and Prone conditions, and you drop whatever you're holding; you stay Prone when the condition ends. Your Speed is 0, you're unaware of your surroundings, and you automatically fail Strength and Dexterity saving throws. Attack rolls against you have Advantage, and any hit from within ${distance(5)} is a Critical Hit.</p>`
    }
  ],
  // Every weapon is in one category. Seeded before weapon-proficiencies,
  // whose defaults link to them.
  'weapon-categories': [{ name: SIMPLE }, { name: MARTIAL }],
  // Rules text is shared by every weapon with the property; weapons add
  // details such as a range or versatile damage
  'weapon-properties': [
    {
      name: 'Ammunition',
      description:
        '<p>You can make a ranged attack with the weapon only if you have ammunition to fire from it, and each attack expends one piece. Drawing the ammunition is part of the attack. After a fight, you can spend 1 minute to recover half the ammunition you used (round down).</p>'
    },
    {
      name: 'Finesse',
      description:
        '<p>When you attack with the weapon, use your choice of your Strength or Dexterity modifier for the attack and damage rolls. You must use the same modifier for both rolls.</p>'
    },
    {
      name: 'Heavy',
      description:
        '<p>You have disadvantage on attack rolls with the weapon if it\'s a melee weapon and your Strength score is lower than 13, or a ranged weapon and your Dexterity score is lower than 13.</p>'
    },
    {
      name: 'Light',
      description:
        '<p>When you take the Attack action and attack with the weapon, you can make one extra attack as a bonus action later on the same turn, with a different Light weapon. You don\'t add your ability modifier to the extra attack\'s damage unless it\'s negative.</p>'
    },
    {
      name: 'Loading',
      description:
        '<p>You can fire only one piece of ammunition from the weapon when you use an action, bonus action or reaction to fire it, however many attacks you can normally make.</p>'
    },
    {
      name: 'Range',
      description:
        '<p>The weapon has a normal range and a long range. Attacks against a target beyond the normal range have disadvantage, and you can\'t attack a target beyond the long range.</p>'
    },
    {
      name: 'Reach',
      description:
        `<p>The weapon adds ${distance(5)} to your reach when you attack with it, including for opportunity attacks.</p>`
    },
    {
      name: 'Thrown',
      description:
        '<p>You can throw the weapon to make a ranged attack, drawing it as part of the attack. A thrown melee weapon uses the same ability modifier as a melee attack with it.</p>'
    },
    {
      name: 'Two-Handed',
      description: '<p>The weapon requires two hands when you attack with it.</p>'
    },
    {
      name: 'Versatile',
      description:
        '<p>The weapon can be used with one or two hands. Used with two hands for a melee attack, it deals the damage shown with the property.</p>'
    }
  ],
  // Weapon masteries, usable by characters with a feature that unlocks them
  'mastery-properties': [
    {
      name: 'Cleave',
      description:
        `<p>If you hit a creature with a melee attack roll using the weapon, you can make a melee attack roll with it against a second creature within ${distance(5)} of the first and within your reach. On a hit, the second creature takes the weapon's damage, without your ability modifier unless it's negative. You can do this only once per turn.</p>`
    },
    {
      name: 'Graze',
      description:
        '<p>If your attack roll with the weapon misses a creature, you can deal damage to it equal to the ability modifier you used for the attack roll. The damage is the weapon\'s damage type, and only increasing the modifier increases it.</p>'
    },
    {
      name: 'Nick',
      description:
        '<p>When you make the extra attack of the Light property, you can make it as part of the Attack action instead of as a bonus action. You can make this extra attack only once per turn.</p>'
    },
    {
      name: 'Push',
      description:
        `<p>If you hit a creature with the weapon, you can push it up to ${distance(10)} straight away from you if it is Large or smaller.</p>`
    },
    {
      name: 'Sap',
      description:
        '<p>If you hit a creature with the weapon, it has disadvantage on its next attack roll before the start of your next turn.</p>'
    },
    {
      name: 'Slow',
      description:
        `<p>If you hit a creature with the weapon and deal damage to it, you can reduce its speed by ${distance(10)} until the start of your next turn. Several hits with Slow weapons don't reduce it by more than ${distance(10)}.</p>`
    },
    {
      name: 'Topple',
      description:
        '<p>If you hit a creature with the weapon, you can force it to make a Constitution saving throw (DC 8 plus the ability modifier used for the attack roll and your proficiency bonus). On a failure, it has the Prone condition.</p>'
    },
    {
      name: 'Vex',
      description:
        '<p>If you hit a creature with the weapon and deal damage to it, you have advantage on your next attack roll against that creature before the end of your next turn.</p>'
    }
  ],
  // What proficiency grants pick from (skills are the system's own skills).
  // Systems can add specific items too, such as a Longsword. Category
  // proficiencies cover every weapon or armor of their category.
  'weapon-proficiencies': [
    { name: 'Simple Weapons', link: SIMPLE },
    { name: 'Martial Weapons', link: MARTIAL }
  ],
  // Seeded before armor-proficiencies, whose defaults link to them
  'armor-categories': [
    {
      name: LIGHT_ARMOR,
      description:
        '<p>You add your Dexterity modifier to your Armor Class. Takes 1 minute to don and 1 minute to doff.</p>'
    },
    {
      name: MEDIUM_ARMOR,
      description:
        '<p>You add your Dexterity modifier, to a maximum of +2, to your Armor Class. Takes 5 minutes to don and 1 minute to doff.</p>'
    },
    {
      name: HEAVY_ARMOR,
      description:
        '<p>You don\'t add your Dexterity modifier to your Armor Class. Some heavy armor reduces your speed unless your Strength is high enough. Takes 10 minutes to don and 5 minutes to doff.</p>'
    },
    {
      name: SHIELD,
      description:
        '<p>Wielded in one hand, a shield adds its bonus to your Armor Class. You can wield only one at a time. Takes an action to don or doff.</p>'
    }
  ],
  'armor-proficiencies': [
    { name: 'Light Armor', link: LIGHT_ARMOR },
    { name: 'Medium Armor', link: MEDIUM_ARMOR },
    { name: 'Heavy Armor', link: HEAVY_ARMOR },
    { name: 'Shields', link: SHIELD }
  ],
  // Groups tool choices can offer: "Choose 3 Musical Instruments". Seeded
  // before tool-proficiencies, whose defaults name them.
  'tool-groups': [{ name: ARTISANS_TOOLS }, { name: GAMING_SETS }, { name: MUSICAL_INSTRUMENTS }],
  'tool-proficiencies': [
    { name: "Alchemist's Supplies", link: ARTISANS_TOOLS },
    { name: "Brewer's Supplies", link: ARTISANS_TOOLS },
    { name: "Calligrapher's Supplies", link: ARTISANS_TOOLS },
    { name: "Carpenter's Tools", link: ARTISANS_TOOLS },
    { name: "Cartographer's Tools", link: ARTISANS_TOOLS },
    { name: "Cobbler's Tools", link: ARTISANS_TOOLS },
    { name: "Cook's Utensils", link: ARTISANS_TOOLS },
    { name: "Glassblower's Tools", link: ARTISANS_TOOLS },
    { name: "Jeweler's Tools", link: ARTISANS_TOOLS },
    { name: "Leatherworker's Tools", link: ARTISANS_TOOLS },
    { name: "Mason's Tools", link: ARTISANS_TOOLS },
    { name: "Painter's Supplies", link: ARTISANS_TOOLS },
    { name: "Potter's Tools", link: ARTISANS_TOOLS },
    { name: "Smith's Tools", link: ARTISANS_TOOLS },
    { name: "Tinker's Tools", link: ARTISANS_TOOLS },
    { name: "Weaver's Tools", link: ARTISANS_TOOLS },
    { name: "Woodcarver's Tools", link: ARTISANS_TOOLS },
    { name: 'Disguise Kit' },
    { name: 'Forgery Kit' },
    { name: 'Herbalism Kit' },
    { name: "Navigator's Tools" },
    { name: "Poisoner's Kit" },
    { name: "Thieves' Tools" },
    { name: 'Vehicles (Land)' },
    { name: 'Vehicles (Water)' },
    { name: 'Dice Set', link: GAMING_SETS },
    { name: 'Dragonchess Set', link: GAMING_SETS },
    { name: 'Playing Cards', link: GAMING_SETS },
    { name: 'Three-Dragon Ante Set', link: GAMING_SETS },
    { name: 'Bagpipes', link: MUSICAL_INSTRUMENTS },
    { name: 'Drum', link: MUSICAL_INSTRUMENTS },
    { name: 'Dulcimer', link: MUSICAL_INSTRUMENTS },
    { name: 'Flute', link: MUSICAL_INSTRUMENTS },
    { name: 'Horn', link: MUSICAL_INSTRUMENTS },
    { name: 'Lute', link: MUSICAL_INSTRUMENTS },
    { name: 'Lyre', link: MUSICAL_INSTRUMENTS },
    { name: 'Pan Flute', link: MUSICAL_INSTRUMENTS },
    { name: 'Shawm', link: MUSICAL_INSTRUMENTS },
    { name: 'Viol', link: MUSICAL_INSTRUMENTS }
  ],
  // Kinds of adventuring gear
  'gear-categories': [
    { name: 'Adventuring Gear' },
    {
      name: 'Ammunition',
      description:
        '<p>Fired by weapons with the Ammunition property, which name the type they need. Ammunition is usually kept in a container such as a quiver.</p>'
    },
    {
      name: 'Arcane Focus',
      description:
        '<p>An item such as an orb, crystal, rod or wand. A Sorcerer, Warlock or Wizard can use it as a spellcasting focus.</p>'
    },
    {
      name: 'Druidic Focus',
      description:
        '<p>An item such as a sprig of mistletoe, wooden staff or yew wand. A Druid or Ranger can use it as a spellcasting focus.</p>'
    },
    {
      name: 'Holy Symbol',
      description:
        '<p>An amulet, emblem or reliquary representing a god or pantheon. A Cleric or Paladin can use it as a spellcasting focus while holding it or wearing it visibly.</p>'
    },
    { name: 'Container' },
    { name: 'Equipment Pack' }
  ],
  // When a character can take a feat of each category (2024)
  'feat-categories': [
    {
      name: 'Origin',
      description: "<p>Origin feats are gained from a character's background at level 1.</p>"
    },
    {
      name: 'General',
      description:
        '<p>General feats can be taken from level 4, in place of an Ability Score Improvement.</p>'
    },
    {
      name: 'Fighting Style',
      description: '<p>Fighting Style feats can be taken by characters with the Fighting Style feature.</p>'
    },
    {
      name: 'Epic Boon',
      description: '<p>Epic Boon feats can be taken from level 19, in place of an Ability Score Improvement.</p>'
    }
  ],
  // How common a language is (2024). Language choices can offer a category:
  // "Choose 2 Standard languages". Seeded before the system's languages.
  'language-categories': [
    {
      name: 'Standard',
      description: '<p>Standard languages are widely spoken. A character can learn them at creation.</p>'
    },
    {
      name: 'Rare',
      description: '<p>Rare languages are secret, ancient or spoken by otherworldly beings.</p>'
    }
  ],
  // What a power's casting time and duration are measured in (2024)
  'time-units': [
    { name: 'Action', timeKind: 'action' },
    { name: 'Bonus Action', timeKind: 'action' },
    { name: 'Reaction', timeKind: 'reaction' },
    { name: 'Round', timeKind: 'length' },
    { name: 'Minute', timeKind: 'length' },
    { name: 'Hour', timeKind: 'length' },
    { name: 'Day', timeKind: 'length' }
  ],
  // The shapes of a power's area of effect (2024), with what each measures
  'area-shapes': [
    {
      name: 'Cone',
      description: "<p>Extends from a point in a direction; its width at any point equals that point's distance from the origin.</p>",
      measurements: ['length']
    },
    { name: 'Cube', description: '<p>Its origin lies on one face; its size is the length of each side.</p>', measurements: ['size'] },
    {
      name: 'Cylinder',
      description: '<p>Its origin is the center of a circle at the top or bottom; it has a radius and a height.</p>',
      measurements: ['radius', 'height']
    },
    {
      name: 'Emanation',
      description: '<p>Extends from a creature or object in every direction and moves with it.</p>',
      measurements: ['distance']
    },
    {
      name: 'Line',
      description: '<p>Extends from its origin in a straight path; it has a length and a width.</p>',
      measurements: ['length', 'width']
    },
    { name: 'Sphere', description: '<p>Extends outward from its origin point; it has a radius.</p>', measurements: ['radius'] }
  ],
  // What restores uses: of features and traits, granted powers and resource
  // tables, and when casters change their prepared powers (2024). Systems can
  // rename these and add their own ("Dawn", "Scene").
  recharges: [
    {
      name: RECHARGE_SHORT_REST,
      description:
        '<p>A 1-hour period of downtime, doing nothing more strenuous than reading, talking, eating or standing watch. When it ends, you can spend Hit Point Dice to regain Hit Points.</p>'
    },
    {
      name: RECHARGE_LONG_REST,
      description:
        '<p>At least 8 hours of downtime: at least 6 hours of sleep and no more than 2 hours of light activity. When it ends, you regain all lost Hit Points and spent Hit Point Dice, and your Exhaustion level decreases by 1. You must wait 16 hours before starting another.</p>'
    }
  ]
};

export const SYSTEM_LIST_KINDS = Object.keys(SYSTEM_LIST_DEFAULTS) as SystemListKind[];

export const isSystemListKind = (value: unknown): value is SystemListKind =>
  typeof value === 'string' &&
  (SYSTEM_LIST_KINDS as readonly string[]).includes(value);
