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
import { assertBaseVersion } from '../../common/record-version.js';
import type { WriteCaller } from '../../common/request-context.js';
import type { Db } from '../../db/client.js';
import { DB } from '../../db/db.module.js';
import { extractRows } from '../../db/pg-utils.js';
import { auditDiff, type AuditRow } from './core/audit-diff.js';
import { AuditService } from './core/audit.service.js';
import { CallerVerificationService } from './core/caller-verification.service.js';
import { PermissionService } from './core/permission.service.js';
import { ScopeService, inScope, type UserScope } from './core/scope.service.js';
import { bumpTeamVersions } from './core/team-version.js';
import { roles, stations, teams, userRoles, users } from './schema.js';

type TeamRow = typeof teams.$inferSelect;

const TEAM_LEAD_OUT_OF_SCOPE_MESSAGE = 'Team lead does not exist or is outside team station scope';

function toTeamDto(row: TeamRow, leadFullName: string, members: TeamMemberDto[]): TeamDto {
  return {
    id: row.id,
    station_id: row.station_id,
    name: row.name,
    lead_user_id: row.lead_user_id,
    lead_full_name: leadFullName,
    active: row.active,
    members,
    version: row.version,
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

  private async isInternalUserInStation(
    userRow: { id: number; customer_id: number | null } | undefined,
    stationId: number,
    tx: Db,
  ): Promise<{ ok: boolean; roles: string[] }> {
    if (!userRow || userRow.customer_id !== null) {
      return { ok: false, roles: [] };
    }
    const userRoleCodes = await this.permissionService.rolesOf(userRow.id, tx);
    if (userRoleCodes.includes('CUSTOMER_SIGNER')) {
      return { ok: false, roles: userRoleCodes };
    }
    const userScope = await this.scopeService.forUser(userRow.id, tx);
    if (!inScope(userScope, stationId)) {
      return { ok: false, roles: userRoleCodes };
    }
    return { ok: true, roles: userRoleCodes };
  }

  private async isMemberWithinCallerAndTeamScope(
    memberRow: { id: number; customer_id: number | null; team_id: number | null } | undefined,
    targetTeamId: number,
    targetStationId: number,
    callerScope: UserScope,
    tx: Db,
  ): Promise<boolean> {
    const baseCheck = await this.isInternalUserInStation(memberRow, targetStationId, tx);
    if (!baseCheck.ok || !memberRow) {
      return false;
    }

    // A2: If the member currently belongs to another team whose station is outside the caller's
    // station scope (active OR inactive), reject as TEAM_MEMBER_OUT_OF_SCOPE before 409 CONFLICT.
    if (memberRow.team_id !== null && memberRow.team_id !== targetTeamId) {
      const [currentTeam] = await tx
        .select({ station_id: teams.station_id })
        .from(teams)
        .where(eq(teams.id, memberRow.team_id))
        .limit(1);
      if (!currentTeam || !inScope(callerScope, currentTeam.station_id)) {
        return false;
      }
    }

    return true;
  }

  private async validateLeadForStation(
    stationId: number,
    leadRow: { id: number; customer_id: number | null } | undefined,
    tx: Db,
  ): Promise<void> {
    // A1: Nonexistent, non-internal, CUSTOMER_SIGNER, and out-of-scope lead MUST all produce the
    // exact same 422 TEAM_LEAD_OUT_OF_SCOPE status, code, message, and absent details.
    const check = await this.isInternalUserInStation(leadRow, stationId, tx);
    if (!check.ok) {
      throw new ApiError(422, 'TEAM_LEAD_OUT_OF_SCOPE', TEAM_LEAD_OUT_OF_SCOPE_MESSAGE);
    }

    if (!check.roles.includes('TEAM_LEAD')) {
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
        const teamRows = await tx
          .select({ team: teams, lead_full_name: users.full_name })
          .from(teams)
          .innerJoin(users, eq(users.id, teams.lead_user_id))
          .where(whereClause)
          .orderBy(asc(teams.id));

        if (teamRows.length === 0) {
          return [];
        }

        const teamIds = teamRows.map(({ team }) => team.id);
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

        return teamRows.map(({ team, lead_full_name }) =>
          toTeamDto(team, lead_full_name, membersByTeam.get(team.id) ?? []),
        );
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

        // A2: Hide team_id when the candidate's current team belongs to a station outside the
        // caller's station scope.
        const visibleTeamIdExpr = callerScope.allStations
          ? sql`u.team_id`
          : callerScope.stationIds.length === 0
            ? sql`NULL::int`
            : sql`CASE WHEN t.id IS NOT NULL AND t.station_id IN (${sql.join(
                callerScope.stationIds.map((sid) => sql`${sid}`),
                sql`, `,
              )}) THEN u.team_id ELSE NULL END`;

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
          SELECT u.id, u.username, u.full_name, ${visibleTeamIdExpr} AS team_id
          FROM "user" u
          LEFT JOIN "team" t ON t.id = u.team_id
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
      // A1: Under RBAC_ADMIN, pre-check station & lead scope WITHOUT locking target user rows so
      // rejected requests never lock or wait on out-of-scope users. Re-verify AFTER locking.
      const { callerScope, lockedUsers } = await this.callerVerification.verifyInTx(
        tx,
        caller,
        ['team.manage'],
        {
          resolveExtraUserIds: async (t) => {
            const preScope = await this.scopeService.forUser(caller.userId, t);
            const [st] = await t
              .select({ id: stations.id })
              .from(stations)
              .where(eq(stations.id, input.station_id))
              .limit(1);
            if (!st || !inScope(preScope, st.id)) {
              return [];
            }

            const [leadRow] = await t
              .select({ id: users.id, customer_id: users.customer_id })
              .from(users)
              .where(eq(users.id, input.lead_user_id))
              .limit(1);
            const leadCheck = await this.isInternalUserInStation(leadRow, input.station_id, t);
            return leadCheck.ok ? [input.lead_user_id] : [];
          },
        },
      );

      const [st] = await tx
        .select({ id: stations.id })
        .from(stations)
        .where(eq(stations.id, input.station_id))
        .limit(1);

      if (!st || !inScope(callerScope, st.id)) {
        throw new ApiError(404, 'NOT_FOUND', 'Station not found');
      }

      // Re-verify lead after lock acquisition (if pre-check skipped locking, lockedUsers has no
      // entry -> immediately throws canonical 422 TEAM_LEAD_OUT_OF_SCOPE).
      await this.validateLeadForStation(input.station_id, lockedUsers.get(input.lead_user_id), tx);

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

      return toTeamDto(created, lockedUsers.get(created.lead_user_id)!.full_name, []);
    });
  }

  async update(id: number, input: UpdateTeamInput, caller: WriteCaller): Promise<TeamDto> {
    const name = input.name.normalize('NFC').trim();
    const memberIds = Array.from(new Set(input.member_ids)).sort((a, b) => a - b);

    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      // Lock hierarchy + A1/A2:
      // 1. lock_timeout + RBAC_ADMIN
      // 2. Non-locking scope pre-check on team, lead, and all incoming members (including A2
      //    check on members' existing teams). Only IDs passing scope pre-check are locked FOR
      //    UPDATE in strict id ASC order (out-of-scope users are never locked).
      // 3. Caller session FOR UPDATE + re-verify caller auth/permissions/scope
      // 4. Lock "team" row FOR UPDATE, then re-verify lead, member scope (A2), and active conflict.
      let precheckRejectedMember = false;
      const { callerScope, lockedUsers } = await this.callerVerification.verifyInTx(
        tx,
        caller,
        ['team.manage'],
        {
          resolveExtraUserIds: async (t) => {
            const preScope = await this.scopeService.forUser(caller.userId, t);
            const [teamRow] = await t
              .select({ id: teams.id, station_id: teams.station_id })
              .from(teams)
              .where(eq(teams.id, id))
              .limit(1);
            if (!teamRow || !inScope(preScope, teamRow.station_id)) {
              return [];
            }

            const [leadRow] = await t
              .select({ id: users.id, customer_id: users.customer_id })
              .from(users)
              .where(eq(users.id, input.lead_user_id))
              .limit(1);
            const leadCheck = await this.isInternalUserInStation(leadRow, teamRow.station_id, t);
            if (!leadCheck.ok) {
              return [];
            }

            if (memberIds.length > 0) {
              const candidateRows = await t
                .select({
                  id: users.id,
                  customer_id: users.customer_id,
                  team_id: users.team_id,
                })
                .from(users)
                .where(inArray(users.id, memberIds));
              const byId = new Map(candidateRows.map((r) => [r.id, r]));
              for (const mid of memberIds) {
                const ok = await this.isMemberWithinCallerAndTeamScope(
                  byId.get(mid),
                  id,
                  teamRow.station_id,
                  preScope,
                  t,
                );
                if (!ok) {
                  precheckRejectedMember = true;
                  return [];
                }
              }
            }

            const currentRows = await t
              .select({ id: users.id })
              .from(users)
              .where(eq(users.team_id, id));
            return [input.lead_user_id, ...currentRows.map((r) => r.id), ...memberIds];
          },
        },
      );

      const [existingTeam] = await tx.select().from(teams).where(eq(teams.id, id)).for('update');

      if (!existingTeam || !inScope(callerScope, existingTeam.station_id)) {
        throw new ApiError(404, 'NOT_FOUND', 'Team not found');
      }

      assertBaseVersion('Team', input.base_version, existingTeam.version);

      // Re-verify lead after lock acquisition. When pre-check skipped locking targets because an
      // incoming member failed scope pre-check, read leadRow non-locking so a valid lead still
      // passes and Pass 1 reports TEAM_MEMBER_OUT_OF_SCOPE (while an ineligible lead still fails
      // with TEAM_LEAD_NOT_ELIGIBLE).
      let leadRowForVerify: { id: number; customer_id: number | null } | undefined =
        lockedUsers.get(input.lead_user_id);
      if (leadRowForVerify === undefined && precheckRejectedMember) {
        const [unLockedLead] = await tx
          .select({ id: users.id, customer_id: users.customer_id })
          .from(users)
          .where(eq(users.id, input.lead_user_id))
          .limit(1);
        leadRowForVerify = unLockedLead;
      }
      await this.validateLeadForStation(existingTeam.station_id, leadRowForVerify, tx);

      // Pass 1 (MUST precede 409 CONFLICT check): re-verify every member is an internal user
      // covering team.station_id AND (A2) not currently in another team outside callerScope.
      // When pre-check skipped locking targets due to an out-of-scope member, read non-locking
      // rows solely to compute the exact failing `details.user_ids` without locking them.
      const unlockedMemberIds = memberIds.filter((mid) => !lockedUsers.has(mid));
      const fallbackMemberRows =
        unlockedMemberIds.length > 0
          ? new Map(
              (
                await tx
                  .select({
                    id: users.id,
                    customer_id: users.customer_id,
                    team_id: users.team_id,
                  })
                  .from(users)
                  .where(inArray(users.id, unlockedMemberIds))
              ).map((r) => [r.id, r]),
            )
          : new Map<number, { id: number; customer_id: number | null; team_id: number | null }>();

      const outOfScopeIds: number[] = [];
      for (const memberId of memberIds) {
        const memberRow = lockedUsers.get(memberId) ?? fallbackMemberRows.get(memberId);
        const ok = await this.isMemberWithinCallerAndTeamScope(
          memberRow,
          id,
          existingTeam.station_id,
          callerScope,
          tx,
        );
        if (!ok) {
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

      if (precheckRejectedMember) {
        throw new Error('Invariant violation: target user locks were skipped');
      }
      const leadFullName = lockedUsers.get(input.lead_user_id)!.full_name;

      // Pass 2 (only after Pass 1 succeeds): no member may already belong to another ACTIVE team
      // (whose station is already verified within callerScope in Pass 1).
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
        return toTeamDto(existingTeam, leadFullName, currentMembers);
      }

      const now = new Date();
      const auditRows: AuditRow[] = [];

      if (toRemove.length > 0) {
        await tx
          .update(users)
          .set({
            team_id: null,
            version: sql`${users.version} + 1`,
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
            version: sql`${users.version} + 1`,
            updated_at: now,
            updated_by: caller.userId,
          })
          .where(inArray(users.id, toAdd));

        for (const uid of toAdd) {
          const prevTeamId = lockedUsers.get(uid)?.team_id ?? null;
          auditRows.push(...auditDiff('user', uid, { team_id: prevTeamId }, { team_id: id }));
        }
      }

      const [updatedTeam] = await tx
        .update(teams)
        .set({
          name,
          lead_user_id: input.lead_user_id,
          active: input.active,
          version: sql`${teams.version} + 1`,
          updated_at: now,
          updated_by: caller.userId,
        })
        .where(eq(teams.id, id))
        .returning();

      if (!updatedTeam) {
        throw new Error('Failed to update team');
      }

      const otherTeamIds = toAdd
        .map((uid) => lockedUsers.get(uid)?.team_id ?? null)
        .filter((tid): tid is number => tid !== null && tid !== id);
      await bumpTeamVersions(tx, otherTeamIds.slice(0, 1), now, caller.userId);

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
      return toTeamDto(updatedTeam, leadFullName, finalMembers);
    });
  }
}
