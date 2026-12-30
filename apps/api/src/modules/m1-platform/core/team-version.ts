import { inArray, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import { teams } from '../schema.js';

/**
 * Bumps `version`, `updated_at`, and `updated_by` of each distinct team in one SQL statement.
 * Does nothing when `teamIds` is empty.
 */
export async function bumpTeamVersions(
  tx: Db,
  teamIds: readonly number[],
  now: Date,
  callerUserId: number,
): Promise<void> {
  const uniqueIds = Array.from(new Set(teamIds));
  if (uniqueIds.length === 0) {
    return;
  }
  await tx
    .update(teams)
    .set({
      version: sql`${teams.version} + 1`,
      updated_at: now,
      updated_by: callerUserId,
    })
    .where(inArray(teams.id, uniqueIds));
}
