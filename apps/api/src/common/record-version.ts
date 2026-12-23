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
  if (baseVersion !== currentVersion) {
    throw new ApiError(409, 'STALE_VERSION', `${label} version does not match latest version`, {
      current_version: currentVersion,
    });
  }
}
