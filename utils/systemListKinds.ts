import { SystemListKind } from '@mod20/types';

interface SystemListDefault {
  name: string;
  description?: string;
  isDefault?: boolean; // Only in kinds listed in SYSTEM_LIST_KINDS_WITH_DEFAULT
  group?: string; // tool-proficiencies only: the name of a tool-groups default
}

/**
 * Kinds whose items can belong to a group, and the kind of the groups.
 * Tools: Lute is in Musical Instruments.
 */
export const SYSTEM_LIST_GROUP_KINDS: Partial<Record<SystemListKind, SystemListKind>> = {
  'tool-proficiencies': 'tool-groups'
};

const ARTISANS_TOOLS = "Artisan's Tools";
const GAMING_SETS = 'Gaming Sets';
const MUSICAL_INSTRUMENTS = 'Musical Instruments';

/**
 * Kinds whose list can mark one item as the default. Movement types: the
 * default is shown simply as "Speed" (Walk in 5e).
 */
export const SYSTEM_LIST_KINDS_WITH_DEFAULT: readonly SystemListKind[] = ['movement-types'];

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
    { name: 'Humanoid' },
    { name: 'Monstrosity' },
    { name: 'Ooze' },
    { name: 'Plant' },
    { name: 'Undead' }
  ],
  sizes: [
    { name: 'Tiny', description: '<p>Occupies a 2½ by 2½ foot space.</p>' },
    { name: 'Small', description: '<p>Occupies a 5 by 5 foot space.</p>' },
    { name: 'Medium', description: '<p>Occupies a 5 by 5 foot space.</p>' },
    { name: 'Large', description: '<p>Occupies a 10 by 10 foot space.</p>' },
    { name: 'Huge', description: '<p>Occupies a 15 by 15 foot space.</p>' },
    { name: 'Gargantuan', description: '<p>Occupies a 20 by 20 foot space or larger.</p>' }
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
  conditions: [
    {
      name: 'Blinded',
      description:
        '<p>You can\'t see, and automatically fail any ability check that requires sight. Attack rolls against you have advantage, and your attack rolls have disadvantage.</p>'
    },
    {
      name: 'Charmed',
      description:
        '<p>You can\'t attack the one who charmed you or target them with harmful abilities or magic, and they have advantage on ability checks to interact with you socially.</p>'
    },
    {
      name: 'Deafened',
      description: '<p>You can\'t hear, and automatically fail any ability check that requires hearing.</p>'
    },
    {
      name: 'Exhaustion',
      description:
        '<p>Exhaustion builds up in levels, each one making your d20 tests and speed worse. A long rest removes one level; reaching the highest level is fatal.</p>'
    },
    {
      name: 'Frightened',
      description:
        '<p>While the source of your fear is in sight, you have disadvantage on ability checks and attack rolls, and you can\'t willingly move closer to it.</p>'
    },
    {
      name: 'Grappled',
      description:
        '<p>Your speed is 0 and can\'t increase. The condition ends if the grappler is incapacitated or you are moved out of their reach.</p>'
    },
    {
      name: 'Incapacitated',
      description: '<p>You can\'t take actions or reactions, and you can\'t concentrate.</p>'
    },
    {
      name: 'Invisible',
      description:
        '<p>You can\'t be seen without magic or a special sense. Attack rolls against you have disadvantage, and your attack rolls have advantage.</p>'
    },
    {
      name: 'Paralyzed',
      description:
        '<p>You are incapacitated and can\'t move or speak. You automatically fail Strength and Dexterity saving throws, attacks against you have advantage, and any hit from within 5 feet is a critical hit.</p>'
    },
    {
      name: 'Petrified',
      description:
        '<p>You are turned to an inanimate substance such as stone, and are incapacitated and unaware of your surroundings. You have resistance to all damage and are immune to poison and disease.</p>'
    },
    {
      name: 'Poisoned',
      description: '<p>You have disadvantage on attack rolls and ability checks.</p>'
    },
    {
      name: 'Prone',
      description:
        '<p>You can only crawl until you stand up, and your attack rolls have disadvantage. Attacks against you have advantage from within 5 feet and disadvantage from farther away.</p>'
    },
    {
      name: 'Restrained',
      description:
        '<p>Your speed is 0. Attack rolls against you have advantage, your attack rolls have disadvantage, and you have disadvantage on Dexterity saving throws.</p>'
    },
    {
      name: 'Stunned',
      description:
        '<p>You are incapacitated and can barely speak. You automatically fail Strength and Dexterity saving throws, and attack rolls against you have advantage.</p>'
    },
    {
      name: 'Unconscious',
      description:
        '<p>You are incapacitated, can\'t move or speak, are unaware of your surroundings, drop what you hold and fall prone. Attacks against you have advantage, and any hit from within 5 feet is a critical hit.</p>'
    }
  ],
  // What proficiency grants pick from (skills are the system's own skills).
  // Systems can add specific items too, such as a Longsword.
  'weapon-proficiencies': [{ name: 'Simple Weapons' }, { name: 'Martial Weapons' }],
  'armor-proficiencies': [
    { name: 'Light Armor' },
    { name: 'Medium Armor' },
    { name: 'Heavy Armor' },
    { name: 'Shields' }
  ],
  // Groups tool choices can offer: "Choose 3 Musical Instruments". Seeded
  // before tool-proficiencies, whose defaults name them.
  'tool-groups': [{ name: ARTISANS_TOOLS }, { name: GAMING_SETS }, { name: MUSICAL_INSTRUMENTS }],
  'tool-proficiencies': [
    { name: "Alchemist's Supplies", group: ARTISANS_TOOLS },
    { name: "Brewer's Supplies", group: ARTISANS_TOOLS },
    { name: "Calligrapher's Supplies", group: ARTISANS_TOOLS },
    { name: "Carpenter's Tools", group: ARTISANS_TOOLS },
    { name: "Cartographer's Tools", group: ARTISANS_TOOLS },
    { name: "Cobbler's Tools", group: ARTISANS_TOOLS },
    { name: "Cook's Utensils", group: ARTISANS_TOOLS },
    { name: "Glassblower's Tools", group: ARTISANS_TOOLS },
    { name: "Jeweler's Tools", group: ARTISANS_TOOLS },
    { name: "Leatherworker's Tools", group: ARTISANS_TOOLS },
    { name: "Mason's Tools", group: ARTISANS_TOOLS },
    { name: "Painter's Supplies", group: ARTISANS_TOOLS },
    { name: "Potter's Tools", group: ARTISANS_TOOLS },
    { name: "Smith's Tools", group: ARTISANS_TOOLS },
    { name: "Tinker's Tools", group: ARTISANS_TOOLS },
    { name: "Weaver's Tools", group: ARTISANS_TOOLS },
    { name: "Woodcarver's Tools", group: ARTISANS_TOOLS },
    { name: 'Disguise Kit' },
    { name: 'Forgery Kit' },
    { name: 'Herbalism Kit' },
    { name: "Navigator's Tools" },
    { name: "Poisoner's Kit" },
    { name: "Thieves' Tools" },
    { name: 'Vehicles (Land)' },
    { name: 'Vehicles (Water)' },
    { name: 'Dice Set', group: GAMING_SETS },
    { name: 'Dragonchess Set', group: GAMING_SETS },
    { name: 'Playing Cards', group: GAMING_SETS },
    { name: 'Three-Dragon Ante Set', group: GAMING_SETS },
    { name: 'Bagpipes', group: MUSICAL_INSTRUMENTS },
    { name: 'Drum', group: MUSICAL_INSTRUMENTS },
    { name: 'Dulcimer', group: MUSICAL_INSTRUMENTS },
    { name: 'Flute', group: MUSICAL_INSTRUMENTS },
    { name: 'Horn', group: MUSICAL_INSTRUMENTS },
    { name: 'Lute', group: MUSICAL_INSTRUMENTS },
    { name: 'Lyre', group: MUSICAL_INSTRUMENTS },
    { name: 'Pan Flute', group: MUSICAL_INSTRUMENTS },
    { name: 'Shawm', group: MUSICAL_INSTRUMENTS },
    { name: 'Viol', group: MUSICAL_INSTRUMENTS }
  ]
};

export const SYSTEM_LIST_KINDS = Object.keys(SYSTEM_LIST_DEFAULTS) as SystemListKind[];

export const isSystemListKind = (value: unknown): value is SystemListKind =>
  typeof value === 'string' &&
  (SYSTEM_LIST_KINDS as readonly string[]).includes(value);
