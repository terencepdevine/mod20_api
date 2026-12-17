import { ClientSession, Types } from 'mongoose';

const Ability = require('../models/abilityModel');
const Skill = require('../models/skillModel');
const System = require('../models/systemModel');

// 5e defaults for a new system, in order. Admins edit them afterwards.
const DEFAULT_ABILITIES = [
  { name: 'Strength', abbr: 'STR', description: '<p>Physical power and athletic training.</p>' },
  { name: 'Dexterity', abbr: 'DEX', description: '<p>Agility, reflexes and balance.</p>' },
  { name: 'Constitution', abbr: 'CON', description: '<p>Health, stamina and vital force.</p>' },
  { name: 'Intelligence', abbr: 'INT', description: '<p>Reasoning, memory and learning.</p>' },
  { name: 'Wisdom', abbr: 'WIS', description: '<p>Perception, insight and awareness.</p>' },
  { name: 'Charisma', abbr: 'CHA', description: '<p>Force of personality and confidence.</p>' }
];

// Skill name and the name of its related ability
const DEFAULT_SKILLS: Array<[string, string]> = [
  ['Acrobatics', 'Dexterity'],
  ['Animal Handling', 'Wisdom'],
  ['Arcana', 'Intelligence'],
  ['Athletics', 'Strength'],
  ['Deception', 'Charisma'],
  ['History', 'Intelligence'],
  ['Insight', 'Wisdom'],
  ['Intimidation', 'Charisma'],
  ['Investigation', 'Intelligence'],
  ['Medicine', 'Wisdom'],
  ['Nature', 'Intelligence'],
  ['Perception', 'Wisdom'],
  ['Performance', 'Charisma'],
  ['Persuasion', 'Charisma'],
  ['Religion', 'Intelligence'],
  ['Sleight of Hand', 'Dexterity'],
  ['Stealth', 'Dexterity'],
  ['Survival', 'Wisdom']
];

/**
 * Gives a new system the 5e abilities and skills, and stores their order on
 * the system. Systems that already have abilities or skills are left alone.
 */
export const seedAbilitiesAndSkills = async (
  systemId: Types.ObjectId,
  session?: ClientSession
): Promise<void> => {
  const [hasAbilities, hasSkills] = await Promise.all([
    Ability.exists({ system: systemId }).session(session ?? null),
    Skill.exists({ system: systemId }).session(session ?? null)
  ]);
  if (hasAbilities || hasSkills) return;

  const abilities = await Ability.insertMany(
    DEFAULT_ABILITIES.map((ability, order) => ({ ...ability, order, system: systemId })),
    { session }
  );
  const abilityIdByName = new Map<string, Types.ObjectId>(
    abilities.map((ability: { name: string; _id: Types.ObjectId }) => [ability.name, ability._id])
  );

  const skills = await Skill.insertMany(
    DEFAULT_SKILLS.map(([name, abilityName], order) => ({
      name,
      relatedAbility: abilityIdByName.get(abilityName),
      order,
      system: systemId
    })),
    { session }
  );

  await System.updateOne(
    { _id: systemId },
    {
      $set: {
        'gameplay.abilities': abilities.map((ability: { _id: Types.ObjectId }) => ability._id),
        'gameplay.skills': skills.map((skill: { _id: Types.ObjectId }) => skill._id),
        // Constitution's modifier adds to hit points
        'gameplay.hitPointAbility': abilityIdByName.get('Constitution') ?? null
      }
    },
    { session }
  );
};
