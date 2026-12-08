/**
 * Rows written before the screening result became staff-only carry the override in their text. The
 * database keeps them as written; a caller without jobs:view-all reads the copies below.
 */
export const LEGACY_OVERRIDE_NOTE = 'Accepted with screening override';
export const LEGACY_OVERRIDE_ACTIVITY_MESSAGE = `Job review decision: ${LEGACY_OVERRIDE_NOTE}`;

/** A copy of the event with a legacy override message read as a plain acceptance. */
export function redactLegacyOverrideActivity<T extends { message: string }>(event: T): T {
  return event.message === LEGACY_OVERRIDE_ACTIVITY_MESSAGE ? { ...event, message: 'Job review decision: Accepted' } : event;
}

/** A copy of the version with a legacy override note read as a plain acceptance. */
export function redactLegacyOverrideVersion<T extends { note?: string | null }>(version: T): T {
  if (version.note !== LEGACY_OVERRIDE_NOTE) return version;
  // Versions come back as mongoose documents, which do not spread: take the plain object first.
  const plain = typeof (version as { toObject?: () => T }).toObject === 'function' ? (version as unknown as { toObject: () => T }).toObject() : version;
  return { ...plain, note: 'Accepted' };
}
