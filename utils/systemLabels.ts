import { LabelledEntity, SystemEntityLabel, SystemLabels } from '@mod20/types';
// The shared defaults and plural rule (runtime code in mod20_types, compiled
// with the API into dist/mod20_types), so the API and client can't differ
import { entityLabel, LABEL_MAX_LENGTH, LABELLED_ENTITIES } from '../../mod20_types/src/SystemLabels';

const AppError = require('./appError');

export { LABELLED_ENTITIES };

/**
 * The plural display name of an entity, e.g. "Classes" for roles, for text the
 * API builds (navigation): the system's label, or the shared default.
 */
export const getPluralLabel = (labels: SystemLabels | undefined, entity: LabelledEntity): string =>
  entityLabel(labels, entity, true);

/**
 * Validates SystemLabels from a request and returns only the labels that are
 * set (trimmed, non-empty), or null when none are, so defaults are never
 * stored. Throws a 400 for an entity that can't be labelled, or anything
 * that isn't short text.
 */
export const parseSystemLabels = (raw: unknown): SystemLabels | null => {
  if (raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new AppError('labels must be an object', 400);
  }

  const unknown = Object.keys(raw).filter((key) => !(LABELLED_ENTITIES as string[]).includes(key));
  if (unknown.length) {
    throw new AppError(
      `labels can't set ${unknown.join(', ')}. A system can label ${LABELLED_ENTITIES.join(', ')}`,
      400,
      `labels.${unknown[0]}`
    );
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
