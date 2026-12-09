interface MovementEntry {
  movementType: unknown; // Movement type item id (string or ObjectId)
  speed?: number | null;
  equalTo?: unknown; // Movement type item id of another entry
}

/**
 * The first problem with a race's movement list, or null when it's valid:
 * - each entry has a speed or an equalTo, not both and not neither
 * - each movement type appears once
 * - equalTo names another movement type in the list, which has a speed
 *   (so "equal to" never chains or loops)
 * nameOf turns a movement type id into a name for messages.
 */
export const findMovementProblem = (
  entries: MovementEntry[],
  nameOf: (id: string) => string = (id) => id
): string | null => {
  const key = (value: unknown) => (value == null || value === '' ? null : String(value));
  const byType = new Map<string, MovementEntry>();

  for (const entry of entries) {
    const type = key(entry.movementType);
    if (!type) return 'Each movement needs a movement type';
    if (byType.has(type)) return `${nameOf(type)} appears more than once`;
    byType.set(type, entry);
  }

  for (const [type, entry] of byType) {
    const hasSpeed = entry.speed != null;
    const target = key(entry.equalTo);
    if (hasSpeed === !!target) {
      return `${nameOf(type)} needs either a speed or "equal to" another movement, not both`;
    }
    if (!target) continue;
    if (target === type) return `${nameOf(type)} can't be equal to itself`;
    const targetEntry = byType.get(target);
    if (!targetEntry) return `${nameOf(type)} is equal to ${nameOf(target)}, which this race doesn't have`;
    if (targetEntry.speed == null) {
      return `${nameOf(type)} is equal to ${nameOf(target)}, which needs a speed of its own`;
    }
  }

  return null;
};
