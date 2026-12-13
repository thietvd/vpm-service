import { Inject, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import type { Db } from '../../../db/client.js';
import { DB } from '../../../db/db.module.js';
import { extractRows } from '../../../db/pg-utils.js';
import { users } from '../schema.js';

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

    if (user.all_stations) {
      return {
        allStations: true,
        stationIds: [],
        ledTeamIds: [],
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
      ledTeamIds: [],
    };
  }
}
