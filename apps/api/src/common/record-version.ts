import { ApiError } from './errors.js';

/**
 * Rejects an edit that started from an older version of the record (spec 6.2, #153).
 *
 * Call it with the row read under a lock, right after the 404 / out-of-scope check and before
 * any rule that reads the database: an outsider must not learn that the record exists.
 */
export function assertBaseVersion(
  label: string,
  baseVersion: number | null,
  currentVersion: number | null,
): void {
  if (baseVersion !== null && currentVersion !== null && baseVersion > currentVersion) {
    throw new ApiError(409, 'STALE_VERSION', `${label} version does not match latest version`, {
      current_version: currentVersion,
    });
  }
}

/**
 * Same guard for a list that is replaced as a whole and has no version of its own (#166):
 * the caller sends the ids it loaded. Compared as sets, so order and duplicates do not matter.
 */
export function assertBaseIdSet(
  label: string,
  baseIds: readonly number[],
  currentIds: readonly number[],
): void {
  const base = new Set(baseIds);
  const current = new Set(currentIds);
  if (base.size !== current.size || [...current].some((id) => !base.has(id))) {
    throw new ApiError(409, 'STALE_VERSION', `${label} does not match latest set`);
  }
}
