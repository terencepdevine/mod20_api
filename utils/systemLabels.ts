import { SystemEntityLabel, SystemLabels } from '@mod20/types';

const AppError = require('./appError');

const LABEL_MAX_LENGTH = 30;

// Entities a system can rename
const LABELLED_ENTITIES = ['race', 'role', 'subrole', 'equipment', 'feat', 'background'] as const;

type LabelledEntity = (typeof LABELLED_ENTITIES)[number];

const LABEL_DEFAULTS: Record<LabelledEntity, Required<SystemEntityLabel>> = {
  race: { singular: 'Race', plural: 'Races' },
  role: { singular: 'Role', plural: 'Roles' },
  subrole: { singular: 'Subrole', plural: 'Subroles' },
  equipment: { singular: 'Equipment', plural: 'Equipment' },
  feat: { singular: 'Feat', plural: 'Feats' },
  // A sci-fi system might say "Origin"
  background: { singular: 'Background', plural: 'Backgrounds' }
};

/**
 * The plural display name of an entity, e.g. "Classes" for roles, for text the
 * API builds (navigation). Matches the client's getEntityLabel: a singular
 * alone gets an "s" unless it already ends in one.
 */
export const getPluralLabel = (labels: SystemLabels | undefined, entity: LabelledEntity): string => {
  const label = labels?.[entity];
  if (label?.plural) return label.plural;
  if (label?.singular) return /s$/i.test(label.singular) ? label.singular : `${label.singular}s`;
  return LABEL_DEFAULTS[entity].plural;
};

/**
 * Validates SystemLabels from a request and returns only the labels that are
 * set (trimmed, non-empty), or null when none are, so defaults are never
 * stored. Throws a 400 for anything that isn't short text.
 */
export const parseSystemLabels = (raw: unknown): SystemLabels | null => {
  if (raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError('labels must be an object', 400);
  }

  const labels: SystemLabels = {};
  for (const entity of LABELLED_ENTITIES) {
    const value = (raw as Record<string, unknown>)[entity];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'object' || Array.isArray(value)) {
      throw new AppError(`labels.${entity} must be an object`, 400);
    }

    const label: SystemEntityLabel = {};
    for (const form of ['singular', 'plural'] as const) {
      const text = (value as Record<string, unknown>)[form];
      if (text === undefined || text === null) continue;
      if (typeof text !== 'string') throw new AppError(`labels.${entity}.${form} must be text`, 400);
      const trimmed = text.trim();
      if (trimmed.length > LABEL_MAX_LENGTH) {
        throw new AppError(`labels.${entity}.${form} must have ${LABEL_MAX_LENGTH} characters or fewer`, 400);
      }
      if (trimmed) label[form] = trimmed;
    }
    if (Object.keys(label).length) labels[entity] = label;
  }

  return Object.keys(labels).length ? labels : null;
};
