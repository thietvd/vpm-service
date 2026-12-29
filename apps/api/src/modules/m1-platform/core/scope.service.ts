import { Inject, Injectable } from '@nestjs/common';
import { asc, eq, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import { DB } from '../../../db/db.module.js';
import { extractRows } from '../../../db/pg-utils.js';
import { stations, teams, users } from '../schema.js';

export interface UserScope {
  allStations: boolean;
  stationIds: number[];
  ledTeamIds: number[];
}

export function inScope(scope: UserScope, stationId: number): boolean {
  if (scope.allStations) {
    return true;
  }
  return scope.stationIds.includes(stationId);
}

@Injectable()
export class ScopeService {
  constructor(@Inject(DB) private readonly db: Db) {}

  inScope(scope: UserScope, stationId: number): boolean {
    return inScope(scope, stationId);
  }

  async listAllStationSummaries(tx: Db = this.db): Promise<Array<{ id: number; name: string }>> {
    return tx
      .select({ id: stations.id, name: stations.name })
      .from(stations)
      .orderBy(asc(stations.id));
  }

  async expandStations(stationIds: readonly number[], tx: Db = this.db): Promise<number[]> {
    const uniqueIds = Array.from(new Set(stationIds));
    if (uniqueIds.length === 0) {
      return [];
    }

    const idList = sql.join(
      uniqueIds.map((id) => sql`${id}`),
      sql`, `,
    );
    const res = await tx.execute<{ id: number }>(sql`
      WITH RECURSIVE scoped_stations AS (
        SELECT s.id
        FROM "station" s
        WHERE s.id IN (${idList})
        UNION
        SELECT child.id
        FROM "station" child
        INNER JOIN scoped_stations parent ON child.parent_id = parent.id
      )
      SELECT id FROM scoped_stations ORDER BY id ASC
    `);

    return extractRows<{ id: number | string }>(res).map((row) => Number(row.id));
  }

  /** Every ancestor of the stations, without the stations themselves. */
  async ancestorsOf(stationIds: readonly number[], tx: Db = this.db): Promise<number[]> {
    const uniqueIds = Array.from(new Set(stationIds));
    if (uniqueIds.length === 0) {
      return [];
    }

    const idList = sql.join(
      uniqueIds.map((id) => sql`${id}`),
      sql`, `,
    );
    const res = await tx.execute<{ id: number }>(sql`
      WITH RECURSIVE lineage AS (
        SELECT s.id, s.parent_id
        FROM "station" s
        WHERE s.id IN (${idList})
        UNION
        SELECT parent.id, parent.parent_id
        FROM "station" parent
        INNER JOIN lineage child ON parent.id = child.parent_id
      )
      SELECT id FROM lineage WHERE id NOT IN (${idList}) ORDER BY id ASC
    `);

    return extractRows<{ id: number | string }>(res).map((row) => Number(row.id));
  }

  async forUser(userId: number, tx: Db = this.db): Promise<UserScope> {
    const [user] = await tx
      .select({ all_stations: users.all_stations })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!user) {
      return {
        allStations: false,
        stationIds: [],
        ledTeamIds: [],
      };
    }

    // Spec 3.2: ledTeamIds includes ALL teams where lead_user_id = userId, including inactive teams.
    const ledRows = await tx
      .select({ id: teams.id })
      .from(teams)
      .where(eq(teams.lead_user_id, userId))
      .orderBy(asc(teams.id));
    const ledTeamIds = ledRows.map((row) => row.id);

    if (user.all_stations) {
      return {
        allStations: true,
        stationIds: [],
        ledTeamIds,
      };
    }

    const res = await tx.execute<{ id: number }>(sql`
      WITH RECURSIVE scoped_stations AS (
        SELECT us.station_id AS id
        FROM "user_station" us
        INNER JOIN "station" s ON s.id = us.station_id
        WHERE us.user_id = ${userId}
        UNION
        SELECT child.id
        FROM "station" child
        INNER JOIN scoped_stations parent ON child.parent_id = parent.id
      )
      SELECT id FROM scoped_stations ORDER BY id ASC
    `);

    const stationIds = extractRows<{ id: number | string }>(res).map((row) => Number(row.id));

    return {
      allStations: false,
      stationIds,
      ledTeamIds,
    };
  }
}
