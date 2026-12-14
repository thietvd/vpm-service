import { Inject, Injectable } from '@nestjs/common';
import {
  toVnIso,
  type CreateTeamInput,
  type ListTeamsQuery,
  type TeamCandidateDto,
  type TeamDto,
  type TeamMemberDto,
  type UpdateTeamInput,
} from '@vpm/shared';
import { and, asc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { ApiError } from '../../common/errors.js';
import type { WriteCaller } from '../../common/request-context.js';
import type { Db } from '../../db/client.js';
import { DB } from '../../db/db.module.js';
import { extractRows } from '../../db/pg-utils.js';
import { auditDiff, type AuditRow } from './core/audit-diff.js';
import { AuditService } from './core/audit.service.js';
import {
  CallerVerificationService,
  type UserEntityRow,
} from './core/caller-verification.service.js';
import { PermissionService } from './core/permission.service.js';
import { ScopeService, inScope } from './core/scope.service.js';
import { roles, stations, teams, userRoles, users } from './schema.js';

type TeamRow = typeof teams.$inferSelect;

function toTeamDto(row: TeamRow, members: TeamMemberDto[]): TeamDto {
  return {
    id: row.id,
    station_id: row.station_id,
    name: row.name,
    lead_user_id: row.lead_user_id,
    active: row.active,
    members,
    created_at: toVnIso(row.created_at),
    updated_at: toVnIso(row.updated_at),
  };
}

@Injectable()
export class TeamsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly auditService: AuditService,
    private readonly scopeService: ScopeService,
    private readonly permissionService: PermissionService,
    private readonly callerVerification: CallerVerificationService,
  ) {}

  private async validateLeadForStation(
    leadUserId: number,
    stationId: number,
    lockedUsers: Map<number, UserEntityRow>,
    tx: Db,
  ): Promise<void> {
    // Check existence, internal user status, and station scope FIRST so out-of-scope and
    // non-existent users produce the same 422 TEAM_LEAD_OUT_OF_SCOPE (no role/user probing).
    const leadRow = lockedUsers.get(leadUserId);
    if (!leadRow || leadRow.customer_id !== null) {
      throw new ApiError(
        422,
        'TEAM_LEAD_OUT_OF_SCOPE',
        'Team lead does not exist or is outside team station scope',
      );
    }

    const leadRoles = await this.permissionService.rolesOf(leadUserId, tx);
    if (leadRoles.includes('CUSTOMER_SIGNER')) {
      throw new ApiError(
        422,
        'TEAM_LEAD_OUT_OF_SCOPE',
        'Team lead does not exist or is outside team station scope',
      );
    }

    const leadScope = await this.scopeService.forUser(leadUserId, tx);
    if (!inScope(leadScope, stationId)) {
      throw new ApiError(
        422,
        'TEAM_LEAD_OUT_OF_SCOPE',
        'Team station is outside the station scope of the selected team lead',
      );
    }

    if (!leadRoles.includes('TEAM_LEAD')) {
      throw new ApiError(
        422,
        'TEAM_LEAD_NOT_ELIGIBLE',
        'Selected team lead must hold the TEAM_LEAD role',
      );
    }
  }

  async list(query: ListTeamsQuery, callerUserId: number): Promise<TeamDto[]> {
    return this.db.transaction(
      async (tx) => {
        const callerPerms = await this.permissionService.permissionsOf(callerUserId, tx);
        const hasTeamManage = callerPerms.includes('team.manage');
        const hasTeamView = hasTeamManage || callerPerms.includes('team.view');
        if (!hasTeamView) {
          throw new ApiError(403, 'FORBIDDEN', 'Insufficient permissions');
        }

        const callerScope = await this.scopeService.forUser(callerUserId, tx);

        if (query.station_id !== undefined) {
          const [st] = await tx
            .select({ id: stations.id })
            .from(stations)
            .where(eq(stations.id, query.station_id))
            .limit(1);
          if (!st || !inScope(callerScope, st.id)) {
            throw new ApiError(404, 'NOT_FOUND', 'Station not found');
          }
        }

        const conditions: SQL[] = [];
        if (hasTeamManage) {
          if (!callerScope.allStations) {
            if (callerScope.stationIds.length === 0) {
              return [];
            }
            conditions.push(inArray(teams.station_id, callerScope.stationIds));
          }
        } else {
          // TEAM_LEAD (team.view only): teams they lead OR are a member of (filtered in SQL).
          conditions.push(
            sql`(${teams.lead_user_id} = ${callerUserId} OR ${teams.id} = (SELECT u.team_id FROM "user" u WHERE u.id = ${callerUserId}))`,
          );
        }

        if (query.station_id !== undefined) {
          conditions.push(eq(teams.station_id, query.station_id));
        }

        const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
        const teamRows = await tx.select().from(teams).where(whereClause).orderBy(asc(teams.id));

        if (teamRows.length === 0) {
          return [];
        }

        const teamIds = teamRows.map((t) => t.id);
        const memberRows = await tx
          .select({
            id: users.id,
            full_name: users.full_name,
            team_id: users.team_id,
          })
          .from(users)
          .where(inArray(users.team_id, teamIds))
          .orderBy(asc(users.id));

        const membersByTeam = new Map<number, TeamMemberDto[]>();
        for (const m of memberRows) {
          if (m.team_id === null) {
            continue;
          }
          const list = membersByTeam.get(m.team_id);
          const dto: TeamMemberDto = { id: m.id, full_name: m.full_name };
          if (list) {
            list.push(dto);
          } else {
            membersByTeam.set(m.team_id, [dto]);
          }
        }

        return teamRows.map((row) => toTeamDto(row, membersByTeam.get(row.id) ?? []));
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  async listCandidates(stationId: number, callerUserId: number): Promise<TeamCandidateDto[]> {
    return this.db.transaction(
      async (tx) => {
        const callerPerms = await this.permissionService.permissionsOf(callerUserId, tx);
        if (!callerPerms.includes('team.manage')) {
          throw new ApiError(403, 'FORBIDDEN', 'Insufficient permissions');
        }

        const callerScope = await this.scopeService.forUser(callerUserId, tx);
        const [st] = await tx
          .select({ id: stations.id })
          .from(stations)
          .where(eq(stations.id, stationId))
          .limit(1);
        if (!st || !inScope(callerScope, st.id)) {
          throw new ApiError(404, 'NOT_FOUND', 'Station not found');
        }

        // Internal users whose D37 station scope contains `stationId` (all_stations OR assigned to
        // `stationId` or any ancestor of `stationId`).
        const res = await tx.execute<{
          id: number;
          username: string;
          full_name: string;
          team_id: number | null;
        }>(sql`
          WITH RECURSIVE station_ancestors AS (
            SELECT id, parent_id
            FROM "station"
            WHERE id = ${stationId}
            UNION
            SELECT parent.id, parent.parent_id
            FROM "station" parent
            INNER JOIN station_ancestors child ON parent.id = child.parent_id
          )
          SELECT u.id, u.username, u.full_name, u.team_id
          FROM "user" u
          WHERE u.customer_id IS NULL
            AND NOT EXISTS (
              SELECT 1
              FROM "user_role" ur
              INNER JOIN "role" r ON r.id = ur.role_id
              WHERE ur.user_id = u.id AND r.code = 'CUSTOMER_SIGNER'
            )
            AND (
              u.all_stations = true
              OR EXISTS (
                SELECT 1
                FROM "user_station" us
                WHERE us.user_id = u.id
                  AND us.station_id IN (SELECT id FROM station_ancestors)
              )
            )
          ORDER BY u.id ASC
        `);

        const rows = extractRows<{
          id: number | string;
          username: string;
          full_name: string;
          team_id: number | string | null;
        }>(res);

        if (rows.length === 0) {
          return [];
        }

        const userIds = rows.map((r) => Number(r.id));
        const roleRows = await tx
          .select({
            user_id: userRoles.user_id,
            code: roles.code,
          })
          .from(userRoles)
          .innerJoin(roles, eq(userRoles.role_id, roles.id))
          .where(inArray(userRoles.user_id, userIds))
          .orderBy(asc(userRoles.user_id), asc(roles.code));

        const rolesByUser = new Map<number, string[]>();
        for (const rr of roleRows) {
          const list = rolesByUser.get(rr.user_id);
          if (list) {
            list.push(rr.code);
          } else {
            rolesByUser.set(rr.user_id, [rr.code]);
          }
        }

        return rows.map((r) => {
          const uid = Number(r.id);
          return {
            id: uid,
            username: r.username,
            full_name: r.full_name,
            roles: rolesByUser.get(uid) ?? [],
            team_id: r.team_id === null ? null : Number(r.team_id),
          };
        });
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  async create(input: CreateTeamInput, caller: WriteCaller): Promise<TeamDto> {
    const name = input.name.normalize('NFC').trim();

    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      // Lock hierarchy: lock_timeout -> RBAC_ADMIN -> "user" (id ASC) -> caller session -> team
      const { callerScope, lockedUsers } = await this.callerVerification.verifyInTx(
        tx,
        caller,
        ['team.manage'],
        { lockUserIds: [input.lead_user_id] },
      );

      const [st] = await tx
        .select({ id: stations.id })
        .from(stations)
        .where(eq(stations.id, input.station_id))
        .limit(1);

      if (!st || !inScope(callerScope, st.id)) {
        throw new ApiError(404, 'NOT_FOUND', 'Station not found');
      }

      await this.validateLeadForStation(input.lead_user_id, input.station_id, lockedUsers, tx);

      const now = new Date();
      const [created] = await tx
        .insert(teams)
        .values({
          station_id: input.station_id,
          name,
          lead_user_id: input.lead_user_id,
          active: input.active,
          created_at: now,
          created_by: caller.userId,
          updated_at: now,
          updated_by: caller.userId,
        })
        .returning();

      if (!created) {
        throw new Error('Failed to create team');
      }

      const diff = auditDiff('team', created.id, null, { ...created });
      await this.auditService.write(tx, caller.actor, diff);

      return toTeamDto(created, []);
    });
  }

  async update(id: number, input: UpdateTeamInput, caller: WriteCaller): Promise<TeamDto> {
    const name = input.name.normalize('NFC').trim();
    const memberIds = Array.from(new Set(input.member_ids)).sort((a, b) => a - b);

    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      // Lock hierarchy:
      // 1. lock_timeout + RBAC_ADMIN
      // 2. resolve current team members (safe under RBAC_ADMIN), then lock ALL affected "user"
      //    rows in strict id ASC order FOR UPDATE
      // 3. caller session FOR UPDATE + re-verify caller auth/permissions/scope
      // 4. "team" row(s) in id ASC order FOR UPDATE
      const { callerScope, lockedUsers } = await this.callerVerification.verifyInTx(
        tx,
        caller,
        ['team.manage'],
        {
          lockUserIds: [input.lead_user_id, ...memberIds],
          resolveExtraUserIds: async (t) => {
            const currentRows = await t
              .select({ id: users.id })
              .from(users)
              .where(eq(users.team_id, id));
            return currentRows.map((r) => r.id);
          },
        },
      );

      const [existingTeam] = await tx.select().from(teams).where(eq(teams.id, id)).for('update');

      if (!existingTeam || !inScope(callerScope, existingTeam.station_id)) {
        throw new ApiError(404, 'NOT_FOUND', 'Team not found');
      }

      await this.validateLeadForStation(
        input.lead_user_id,
        existingTeam.station_id,
        lockedUsers,
        tx,
      );

      // Pass 1 (MUST precede 409 CONFLICT check): every member must exist, be an internal user,
      // and have station scope covering team.station_id. Non-existent and out-of-scope share one
      // error code (422 TEAM_MEMBER_OUT_OF_SCOPE) to prevent user enumeration.
      const outOfScopeIds: number[] = [];
      for (const memberId of memberIds) {
        const memberRow = lockedUsers.get(memberId);
        if (!memberRow || memberRow.customer_id !== null) {
          outOfScopeIds.push(memberId);
          continue;
        }
        const memberRoles = await this.permissionService.rolesOf(memberId, tx);
        if (memberRoles.includes('CUSTOMER_SIGNER')) {
          outOfScopeIds.push(memberId);
          continue;
        }
        const memberScope = await this.scopeService.forUser(memberId, tx);
        if (!inScope(memberScope, existingTeam.station_id)) {
          outOfScopeIds.push(memberId);
        }
      }

      if (outOfScopeIds.length > 0) {
        throw new ApiError(
          422,
          'TEAM_MEMBER_OUT_OF_SCOPE',
          'One or more members do not exist or are outside team station scope',
          { user_ids: outOfScopeIds },
        );
      }

      // Pass 2 (only after Pass 1 succeeds): no member may already belong to another ACTIVE team.
      if (memberIds.length > 0) {
        const memberIdList = sql.join(
          memberIds.map((uid) => sql`${uid}`),
          sql`, `,
        );
        const conflictRes = await tx.execute<{ user_id: number }>(sql`
          /* team_member_active_conflict */
          SELECT u.id AS user_id
          FROM "user" u
          INNER JOIN "team" t ON t.id = u.team_id
          WHERE u.id IN (${memberIdList})
            AND t.active = true
            AND t.id <> ${id}
          ORDER BY u.id ASC
          LIMIT 1
        `);
        const conflict = extractRows<{ user_id: number | string }>(conflictRes)[0];
        if (conflict !== undefined) {
          throw new ApiError(409, 'CONFLICT', 'Member already belongs to another active team', {
            user_id: Number(conflict.user_id),
          });
        }
      }

      const beforeMemberIds = [...lockedUsers.values()]
        .filter((u) => u.team_id === id)
        .map((u) => u.id)
        .sort((a, b) => a - b);

      const beforeSet = new Set(beforeMemberIds);
      const nextSet = new Set(memberIds);
      const toRemove = beforeMemberIds.filter((uid) => !nextSet.has(uid));
      const toAdd = memberIds.filter((uid) => !beforeSet.has(uid));

      const teamFieldsChanged =
        existingTeam.name !== name ||
        existingTeam.lead_user_id !== input.lead_user_id ||
        existingTeam.active !== input.active;

      if (!teamFieldsChanged && toRemove.length === 0 && toAdd.length === 0) {
        const currentMembers: TeamMemberDto[] = beforeMemberIds.map((uid) => {
          const row = lockedUsers.get(uid)!;
          return { id: row.id, full_name: row.full_name };
        });
        return toTeamDto(existingTeam, currentMembers);
      }

      const now = new Date();
      let updatedTeam = existingTeam;
      if (teamFieldsChanged) {
        const [saved] = await tx
          .update(teams)
          .set({
            name,
            lead_user_id: input.lead_user_id,
            active: input.active,
            updated_at: now,
            updated_by: caller.userId,
          })
          .where(eq(teams.id, id))
          .returning();

        if (!saved) {
          throw new Error('Failed to update team');
        }
        updatedTeam = saved;
      }

      const auditRows: AuditRow[] = [];

      if (toRemove.length > 0) {
        await tx
          .update(users)
          .set({
            team_id: null,
            updated_at: now,
            updated_by: caller.userId,
          })
          .where(inArray(users.id, toRemove));

        for (const uid of toRemove) {
          auditRows.push(...auditDiff('user', uid, { team_id: id }, { team_id: null }));
        }
      }

      if (toAdd.length > 0) {
        await tx
          .update(users)
          .set({
            team_id: id,
            updated_at: now,
            updated_by: caller.userId,
          })
          .where(inArray(users.id, toAdd));

        for (const uid of toAdd) {
          const prevTeamId = lockedUsers.get(uid)?.team_id ?? null;
          auditRows.push(...auditDiff('user', uid, { team_id: prevTeamId }, { team_id: id }));
        }
      }

      auditRows.push(
        ...auditDiff(
          'team',
          id,
          { ...existingTeam, member_ids: beforeMemberIds },
          { ...updatedTeam, member_ids: memberIds },
        ),
      );
      await this.auditService.write(tx, caller.actor, auditRows);

      const finalMembers: TeamMemberDto[] = memberIds.map((uid) => {
        const row = lockedUsers.get(uid)!;
        return { id: row.id, full_name: row.full_name };
      });
      return toTeamDto(updatedTeam, finalMembers);
    });
  }
}
