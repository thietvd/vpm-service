import { Inject, Injectable } from '@nestjs/common';
import {
  toVnIso,
  type CreateUserInput,
  type CreateUserResponse,
  type ListUsersQuery,
  type Page,
  type Permission,
  type ResetPasswordResponse,
  type UpdateUserInput,
  type UserDto,
  type UserLocale,
} from '@vpm/shared';
import { and, asc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import { ApiError } from '../../common/errors.js';
import { assertBaseVersion } from '../../common/record-version.js';
import type { WriteCaller } from '../../common/request-context.js';
import type { Db } from '../../db/client.js';
import { DB } from '../../db/db.module.js';
import { escapeLikePattern, extractRows, getPgError } from '../../db/pg-utils.js';
import { auditDiff } from './core/audit-diff.js';
import { AuditService } from './core/audit.service.js';
import { CallerVerificationService } from './core/caller-verification.service.js';
import { generateTempPassword, hashPassword } from './core/password.js';
import { PermissionService } from './core/permission.service.js';
import { ScopeService, inScope, type UserScope } from './core/scope.service.js';
import { SessionService } from './core/session.service.js';
import { bumpTeamVersions } from './core/team-version.js';
import {
  rolePermissions,
  roles,
  stations,
  teams,
  userBranches,
  userRoles,
  userStations,
  users,
} from './schema.js';
import { BranchesService } from '../m2-customers/branches.service.js';
import { CustomersService } from '../m2-customers/customers.service.js';

interface PublicUserRow {
  id: number;
  username: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  locale: string;
  must_change_password: boolean;
  locked: boolean;
  all_stations: boolean;
  team_id: number | null;
  customer_id: number | null;
  last_login_at: Date | null;
  version: number;
  created_at: Date;
  updated_at: Date;
}

function toUserDto(
  row: PublicUserRow,
  roleCodes: string[],
  stationIds: number[],
  branchIds: number[],
): UserDto {
  const locale: UserLocale = row.locale === 'en' ? 'en' : 'vi';
  return {
    id: row.id,
    username: row.username,
    full_name: row.full_name,
    email: row.email,
    phone: row.phone,
    locale,
    must_change_password: row.must_change_password,
    locked: row.locked,
    all_stations: row.all_stations,
    team_id: row.team_id,
    customer_id: row.customer_id,
    last_login_at: row.last_login_at !== null ? toVnIso(row.last_login_at) : null,
    roles: roleCodes,
    station_ids: stationIds,
    branch_ids: branchIds,
    version: row.version,
    created_at: toVnIso(row.created_at),
    updated_at: toVnIso(row.updated_at),
  };
}

// ADMIN always manages the whole system (chủ dự án chốt 14/12/2026). Checked after the
// authorization checks so unauthorized callers still get 403, not a business-rule hint.
function assertAdminHasAllStations(roleCodes: readonly string[], allStations: boolean): void {
  if (roleCodes.includes('ADMIN') && !allStations) {
    throw new ApiError(
      422,
      'ADMIN_REQUIRES_ALL_STATIONS',
      'Users with role ADMIN must have all_stations=true',
    );
  }
}

function validateUserRules(
  roleCodes: readonly string[],
  stationIds: readonly number[],
  allStations: boolean,
  customerId: number | null,
  branchIdsProvided: boolean,
): void {
  const hasSigner = roleCodes.includes('CUSTOMER_SIGNER');
  if (!hasSigner && !allStations && stationIds.length === 0) {
    throw new ApiError(
      400,
      'VALIDATION_FAILED',
      'Internal user must have all_stations=true or at least one station_id',
    );
  }
  if (hasSigner && roleCodes.length > 1) {
    throw new ApiError(
      422,
      'SIGNER_ROLE_EXCLUSIVE',
      'CUSTOMER_SIGNER cannot be combined with any other role',
    );
  }
  if (hasSigner && customerId === null) {
    throw new ApiError(422, 'SIGNER_CUSTOMER_REQUIRED', 'CUSTOMER_SIGNER requires a customer_id');
  }
  if (hasSigner && (stationIds.length > 0 || allStations)) {
    throw new ApiError(
      422,
      'SIGNER_NO_STATIONS',
      'CUSTOMER_SIGNER cannot have stations or all_stations',
    );
  }
  if (!hasSigner && (customerId !== null || branchIdsProvided)) {
    throw new ApiError(
      422,
      'CUSTOMER_ONLY_FOR_SIGNER',
      'customer_id and branch_ids are only allowed for users with role CUSTOMER_SIGNER',
    );
  }
}

// One predicate for lists, individual reads and both sides of password hashing.
// CASE gates the privilege checks on station scope even if the planner reorders AND terms.
function visibleUser(callerUserId: number, callerIsAdmin: boolean, scope: UserScope): SQL {
  const inStationScope = scope.allStations
    ? sql`true`
    : sql`
        ${users.all_stations} = false AND ${users.customer_id} IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM "user_role" ur
          INNER JOIN "role" r ON r.id = ur.role_id
          WHERE ur.user_id = ${users.id} AND r.code = 'CUSTOMER_SIGNER'
        )
        AND EXISTS (
          SELECT 1 FROM "user_station" us WHERE us.user_id = ${users.id}
        )
        AND NOT EXISTS (
          SELECT 1 FROM "user_station" us
          WHERE us.user_id = ${users.id} AND us.station_id NOT IN (
            WITH RECURSIVE caller_stations AS (
              SELECT us2.station_id AS id
              FROM "user_station" us2
              INNER JOIN "station" s2 ON s2.id = us2.station_id
              WHERE us2.user_id = ${callerUserId}
              UNION
              SELECT c2.id FROM "station" c2
              INNER JOIN caller_stations p2 ON c2.parent_id = p2.id
            )
            SELECT id FROM caller_stations
          )
        )
      `;

  if (callerIsAdmin) return inStationScope;

  // ADMIN has implicit permissions, so it must be excluded independently of role_permission.
  return sql`CASE WHEN ${inStationScope} THEN
    NOT EXISTS (
      SELECT 1 FROM "user_role" ur
      INNER JOIN "role" r ON r.id = ur.role_id
      WHERE ur.user_id = ${users.id} AND r.code = 'ADMIN'
    )
    AND NOT EXISTS (
      SELECT 1 FROM "user_role" ur
      INNER JOIN "role_permission" rp ON rp.role_id = ur.role_id
      WHERE ur.user_id = ${users.id}
        AND rp.permission NOT IN (
          SELECT rp_c.permission FROM "user_role" ur_c
          INNER JOIN "role_permission" rp_c ON rp_c.role_id = ur_c.role_id
          WHERE ur_c.user_id = ${callerUserId}
        )
    )
    ELSE false END`;
}

function arraysEqual<T>(a: readonly T[], b: readonly T[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

@Injectable()
export class UsersService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly auditService: AuditService,
    private readonly sessionService: SessionService,
    private readonly scopeService: ScopeService,
    private readonly permissionService: PermissionService,
    private readonly callerVerification: CallerVerificationService,
    private readonly customersService: CustomersService,
    private readonly branchesService: BranchesService,
  ) {}

  private async loadRelationsForUsers(
    userIds: number[],
    tx: Db = this.db,
  ): Promise<{
    rolesByUser: Map<number, string[]>;
    stationsByUser: Map<number, number[]>;
    branchesByUser: Map<number, number[]>;
  }> {
    const rolesByUser = new Map<number, string[]>();
    const stationsByUser = new Map<number, number[]>();
    const branchesByUser = new Map<number, number[]>();
    if (userIds.length === 0) {
      return { rolesByUser, stationsByUser, branchesByUser };
    }

    const roleRows = await tx
      .select({
        user_id: userRoles.user_id,
        code: roles.code,
      })
      .from(userRoles)
      .innerJoin(roles, eq(userRoles.role_id, roles.id))
      .where(inArray(userRoles.user_id, userIds))
      .orderBy(asc(userRoles.user_id), asc(roles.code));

    for (const row of roleRows) {
      const list = rolesByUser.get(row.user_id);
      if (list) {
        list.push(row.code);
      } else {
        rolesByUser.set(row.user_id, [row.code]);
      }
    }

    const stationRows = await tx
      .select({
        user_id: userStations.user_id,
        station_id: userStations.station_id,
      })
      .from(userStations)
      .where(inArray(userStations.user_id, userIds))
      .orderBy(asc(userStations.user_id), asc(userStations.station_id));

    for (const row of stationRows) {
      const list = stationsByUser.get(row.user_id);
      if (list) {
        list.push(row.station_id);
      } else {
        stationsByUser.set(row.user_id, [row.station_id]);
      }
    }

    const branchRows = await tx
      .select({
        user_id: userBranches.user_id,
        branch_id: userBranches.branch_id,
      })
      .from(userBranches)
      .where(inArray(userBranches.user_id, userIds))
      .orderBy(asc(userBranches.user_id), asc(userBranches.branch_id));

    for (const row of branchRows) {
      const list = branchesByUser.get(row.user_id);
      if (list) {
        list.push(row.branch_id);
      } else {
        branchesByUser.set(row.user_id, [row.branch_id]);
      }
    }

    return { rolesByUser, stationsByUser, branchesByUser };
  }

  private async verifyCustomerAndBranches(
    customerId: number | null,
    branchIds: readonly number[],
    tx: Db,
  ): Promise<void> {
    if (customerId === null) {
      return;
    }
    if (!(await this.customersService.exists(customerId, tx))) {
      throw new ApiError(422, 'CUSTOMER_NOT_FOUND', 'Customer not found');
    }
    if (
      branchIds.length > 0 &&
      !(await this.branchesService.allBelongTo(branchIds, customerId, tx))
    ) {
      throw new ApiError(
        422,
        'BRANCH_NOT_OF_CUSTOMER',
        'One or more branches do not belong to the customer',
      );
    }
  }

  private async resolveRoleIds(roleCodes: string[], tx: Db): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    if (roleCodes.length === 0) {
      return map;
    }
    const found = await tx
      .select({ id: roles.id, code: roles.code })
      .from(roles)
      .where(inArray(roles.code, roleCodes));

    for (const row of found) {
      map.set(row.code, row.id);
    }

    const missing = roleCodes.filter((code) => !map.has(code));
    if (missing.length > 0) {
      throw new ApiError(422, 'ROLE_NOT_FOUND', 'One or more role codes do not exist', {
        role_codes: missing,
      });
    }
    return map;
  }

  /**
   * A2: Non-ADMIN callers may only assign roles whose effective permissions are a subset of the
   * caller's own live permissions, and may never assign ADMIN.
   */
  private async assertCanAssignAddedRoles(
    addedRoleCodes: string[],
    roleIdMap: Map<string, number>,
    callerIsAdmin: boolean,
    callerPermissions: Permission[],
    tx: Db,
  ): Promise<void> {
    if (callerIsAdmin || addedRoleCodes.length === 0) {
      return;
    }

    if (addedRoleCodes.includes('ADMIN')) {
      throw new ApiError(403, 'FORBIDDEN', 'Only ADMIN can assign the ADMIN role');
    }

    const addedRoleIds = addedRoleCodes
      .map((code) => roleIdMap.get(code))
      .filter((rid): rid is number => rid !== undefined);

    if (addedRoleIds.length === 0) {
      return;
    }

    const permRows = await tx
      .select({ permission: rolePermissions.permission })
      .from(rolePermissions)
      .where(inArray(rolePermissions.role_id, addedRoleIds));

    const callerPermSet = new Set<string>(callerPermissions);
    for (const row of permRows) {
      if (!callerPermSet.has(row.permission)) {
        throw new ApiError(
          403,
          'FORBIDDEN',
          'Cannot assign a role containing permissions the caller does not hold',
        );
      }
    }
  }

  private async isVisibleTarget(
    id: number,
    callerUserId: number,
    callerIsAdmin: boolean,
    callerScope: UserScope,
    tx: Db,
  ): Promise<boolean> {
    const [target] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, id), visibleUser(callerUserId, callerIsAdmin, callerScope)));
    return target !== undefined;
  }

  private async assertVisibleTarget(
    id: number,
    callerUserId: number,
    callerIsAdmin: boolean,
    callerScope: UserScope,
    tx: Db,
  ): Promise<void> {
    if (!(await this.isVisibleTarget(id, callerUserId, callerIsAdmin, callerScope, tx))) {
      throw new ApiError(404, 'NOT_FOUND', 'User not found');
    }
  }

  /** `isTargetVisible` of `verifyInTx`: reads the caller's live roles and scope, locks nothing. */
  private async isTargetVisibleToCaller(
    id: number,
    callerUserId: number,
    tx: Db,
  ): Promise<boolean> {
    const callerRoles = await this.permissionService.rolesOf(callerUserId, tx);
    const callerScope = await this.scopeService.forUser(callerUserId, tx);
    return this.isVisibleTarget(id, callerUserId, callerRoles.includes('ADMIN'), callerScope, tx);
  }

  private async verifyStationsExistAndInScope(
    stationIds: number[],
    callerScope: UserScope,
    tx: Db,
  ): Promise<void> {
    if (stationIds.length === 0) {
      return;
    }

    if (!callerScope.allStations) {
      for (const sid of stationIds) {
        if (!inScope(callerScope, sid)) {
          throw new ApiError(404, 'NOT_FOUND', 'Station not found');
        }
      }
    }

    const found = await tx
      .select({ id: stations.id })
      .from(stations)
      .where(inArray(stations.id, stationIds));

    if (found.length !== stationIds.length) {
      throw new ApiError(404, 'NOT_FOUND', 'Station not found');
    }
  }

  private async computeProposedScope(
    allStations: boolean,
    stationIds: readonly number[],
    tx: Db,
  ): Promise<UserScope> {
    if (allStations) {
      return { allStations: true, stationIds: [], ledTeamIds: [] };
    }
    const expanded = await this.scopeService.expandStations(stationIds, tx);
    return { allStations: false, stationIds: expanded, ledTeamIds: [] };
  }

  private async validateTeamRulesForUserWrite(
    params: {
      userId: number | null;
      existingTeamId: number | null;
      targetTeamId: number | null;
      explicitTeamId: boolean;
      roleCodes: readonly string[];
      customerId: number | null;
      allStations: boolean;
      stationIds: readonly number[];
      callerScope: UserScope;
      lockTeams: boolean;
    },
    tx: Db,
  ): Promise<void> {
    const {
      userId,
      existingTeamId,
      targetTeamId,
      explicitTeamId,
      roleCodes,
      customerId,
      allStations,
      stationIds,
      callerScope,
      lockTeams,
    } = params;

    const teamIdsToLoad = Array.from(
      new Set([
        ...(existingTeamId !== null ? [existingTeamId] : []),
        ...(targetTeamId !== null ? [targetTeamId] : []),
      ]),
    ).sort((a, b) => a - b);

    const teamConditions: SQL[] = [];
    if (userId !== null) {
      teamConditions.push(eq(teams.lead_user_id, userId));
    }
    if (teamIdsToLoad.length > 0) {
      teamConditions.push(inArray(teams.id, teamIdsToLoad));
    }
    if (teamConditions.length === 0) {
      return;
    }

    const whereClause = teamConditions.length === 1 ? teamConditions[0]! : or(...teamConditions)!;
    const teamQuery = tx
      .select({
        id: teams.id,
        station_id: teams.station_id,
        active: teams.active,
        lead_user_id: teams.lead_user_id,
      })
      .from(teams)
      .where(whereClause)
      .orderBy(asc(teams.id));
    const loadedTeams = lockTeams ? await teamQuery.for('share') : await teamQuery;

    const ledTeams = userId !== null ? loadedTeams.filter((t) => t.lead_user_id === userId) : [];
    const teamById = new Map(loadedTeams.map((t) => [t.id, t]));

    let proposedScope: UserScope | undefined;
    const getProposedScope = async (): Promise<UserScope> => {
      proposedScope ??= await this.computeProposedScope(allStations, stationIds, tx);
      return proposedScope;
    };

    // 1. If updating an existing user who leads one or more teams (including inactive teams per
    //    spec 3.2), they must retain TEAM_LEAD role and cover every led team's station.
    if (ledTeams.length > 0) {
      if (!roleCodes.includes('TEAM_LEAD')) {
        throw new ApiError(
          422,
          'TEAM_LEAD_NOT_ELIGIBLE',
          'Cannot remove TEAM_LEAD role from a user leading one or more teams',
          { team_ids: ledTeams.map((t) => t.id) },
        );
      }

      const nextScope = await getProposedScope();
      const outOfScopeTeamIds = ledTeams
        .filter((t) => !inScope(nextScope, t.station_id))
        .map((t) => t.id);

      if (outOfScopeTeamIds.length > 0) {
        throw new ApiError(
          422,
          'TEAM_LEAD_OUT_OF_SCOPE',
          'Updated station scope does not cover all teams led by this user',
          { team_ids: outOfScopeTeamIds },
        );
      }
    }

    // 2. Team membership rules (A2):
    //    - Explicit target team outside caller scope or nonexistent -> 404 NOT_FOUND.
    //    - Detaching (team_id: null) or moving a user away from an existing team outside caller
    //      scope (active OR inactive) -> 422 TEAM_MEMBER_OUT_OF_SCOPE (before 409 CONFLICT).
    //    - Target team station not covered by target user's scope or non-internal user -> 422.
    //    - Moving away from an in-scope ACTIVE team -> 409 CONFLICT.
    if (teamIdsToLoad.length === 0) {
      return;
    }

    const details = userId !== null ? { user_ids: [userId] } : undefined;

    // 2a. Explicit target team nonexistent or outside caller station scope -> 404 NOT_FOUND.
    if (targetTeamId !== null) {
      const targetTeam = teamById.get(targetTeamId);
      if (!targetTeam || (explicitTeamId && !inScope(callerScope, targetTeam.station_id))) {
        throw new ApiError(404, 'NOT_FOUND', 'Team not found');
      }
    }

    // 2b. Existing team outside caller station scope cannot be modified/detached -> 422 (before 409).
    if (existingTeamId !== null && existingTeamId !== targetTeamId) {
      const existingTeam = teamById.get(existingTeamId);
      if (!existingTeam || !inScope(callerScope, existingTeam.station_id)) {
        throw new ApiError(
          422,
          'TEAM_MEMBER_OUT_OF_SCOPE',
          'One or more members do not exist or are outside team station scope',
          details,
        );
      }
    }

    // 2c. Target user must be internal and cover targetTeam.station_id -> 422 (before 409).
    if (targetTeamId !== null) {
      const targetTeam = teamById.get(targetTeamId)!;
      const isInternal = !roleCodes.includes('CUSTOMER_SIGNER') && customerId === null;
      const nextScope = await getProposedScope();
      if (!isInternal || !inScope(nextScope, targetTeam.station_id)) {
        throw new ApiError(
          422,
          'TEAM_MEMBER_OUT_OF_SCOPE',
          'One or more members do not exist or are outside team station scope',
          details,
        );
      }
    }

    // 2d. Existing in-scope team is still active -> 409 CONFLICT.
    if (targetTeamId !== null && existingTeamId !== null && existingTeamId !== targetTeamId) {
      const existingTeam = teamById.get(existingTeamId);
      if (existingTeam?.active) {
        throw new ApiError(
          409,
          'CONFLICT',
          'User already belongs to another active team',
          userId !== null ? { user_id: userId } : undefined,
        );
      }
    }
  }

  async list(query: ListUsersQuery, callerUserId: number): Promise<Page<UserDto>> {
    // A6: Read caller roles/scope, filter validation, total count, users, and relations on one
    // consistent repeatable-read read-only snapshot.
    return this.db.transaction(
      async (tx) => {
        const callerRoles = await this.permissionService.rolesOf(callerUserId, tx);
        const callerIsAdmin = callerRoles.includes('ADMIN');
        const callerScope = await this.scopeService.forUser(callerUserId, tx);

        // B2: Filter station_id outside caller scope or non-existent -> 404 NOT_FOUND.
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

        const conditions = [visibleUser(callerUserId, callerIsAdmin, callerScope)];

        if (query.q !== undefined) {
          const escaped = escapeLikePattern(query.q.normalize('NFC'));
          const pattern = `%${escaped}%`;
          conditions.push(
            sql`(${users.username} ILIKE ${pattern} ESCAPE '\\' OR ${users.full_name} ILIKE ${pattern} ESCAPE '\\')`,
          );
        }

        if (query.role !== undefined) {
          const roleCode = query.role.normalize('NFC').trim();
          conditions.push(
            sql`EXISTS (
              SELECT 1
              FROM "user_role" ur
              INNER JOIN "role" r ON r.id = ur.role_id
              WHERE ur.user_id = ${users.id} AND r.code = ${roleCode}
            )`,
          );
        }

        if (query.station_id !== undefined) {
          conditions.push(
            sql`EXISTS (
              SELECT 1
              FROM "user_station" us
              WHERE us.user_id = ${users.id}
                AND us.station_id IN (
                  WITH RECURSIVE filter_subtree AS (
                    SELECT id FROM "station" WHERE id = ${query.station_id}
                    UNION
                    SELECT child.id
                    FROM "station" child
                    INNER JOIN filter_subtree parent ON child.parent_id = parent.id
                  )
                  SELECT id FROM filter_subtree
                )
            )`,
          );
        }

        if (query.locked !== undefined) {
          conditions.push(eq(users.locked, query.locked));
        }

        const whereClause = and(...conditions);

        const [countRow] = await tx
          .select({ total: sql<number>`COUNT(*)::int` })
          .from(users)
          .where(whereClause);

        const total = countRow?.total ?? 0;
        if (total === 0) {
          return { total: 0, items: [] };
        }

        const offset = (query.page - 1) * query.page_size;
        const rows = await tx
          .select({
            id: users.id,
            username: users.username,
            full_name: users.full_name,
            email: users.email,
            phone: users.phone,
            locale: users.locale,
            must_change_password: users.must_change_password,
            locked: users.locked,
            all_stations: users.all_stations,
            team_id: users.team_id,
            customer_id: users.customer_id,
            last_login_at: users.last_login_at,
            version: users.version,
            created_at: users.created_at,
            updated_at: users.updated_at,
          })
          .from(users)
          .where(whereClause)
          .orderBy(asc(users.id))
          .limit(query.page_size)
          .offset(offset);

        const { rolesByUser, stationsByUser, branchesByUser } = await this.loadRelationsForUsers(
          rows.map((r) => r.id),
          tx,
        );

        return {
          total,
          items: rows.map((row) =>
            toUserDto(
              row,
              rolesByUser.get(row.id) ?? [],
              stationsByUser.get(row.id) ?? [],
              branchesByUser.get(row.id) ?? [],
            ),
          ),
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  async getById(id: number, callerUserId: number): Promise<UserDto> {
    // A6: Read caller roles/scope + target user + relations in one repeatable-read read-only tx.
    return this.db.transaction(
      async (tx) => {
        const callerRoles = await this.permissionService.rolesOf(callerUserId, tx);
        const callerIsAdmin = callerRoles.includes('ADMIN');
        const callerScope = await this.scopeService.forUser(callerUserId, tx);

        const [row] = await tx
          .select({
            id: users.id,
            username: users.username,
            full_name: users.full_name,
            email: users.email,
            phone: users.phone,
            locale: users.locale,
            must_change_password: users.must_change_password,
            locked: users.locked,
            all_stations: users.all_stations,
            team_id: users.team_id,
            customer_id: users.customer_id,
            last_login_at: users.last_login_at,
            version: users.version,
            created_at: users.created_at,
            updated_at: users.updated_at,
          })
          .from(users)
          .where(and(eq(users.id, id), visibleUser(callerUserId, callerIsAdmin, callerScope)))
          .limit(1);

        if (!row) {
          throw new ApiError(404, 'NOT_FOUND', 'User not found');
        }

        const { rolesByUser, stationsByUser, branchesByUser } = await this.loadRelationsForUsers(
          [row.id],
          tx,
        );
        const userRoleCodes = rolesByUser.get(row.id) ?? [];
        const userStationIds = stationsByUser.get(row.id) ?? [];
        const userBranchIds = branchesByUser.get(row.id) ?? [];

        return toUserDto(row, userRoleCodes, userStationIds, userBranchIds);
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  /**
   * Not limited to the users the reader may see: a coordinator still sees which administrator
   * handled a mail. An unknown id is left out.
   */
  async findNamesByIds(
    ids: readonly number[],
    tx: Db,
  ): Promise<{ id: number; full_name: string }[]> {
    const uniqueIds = Array.from(new Set(ids));
    if (uniqueIds.length === 0) {
      return [];
    }
    return tx
      .select({ id: users.id, full_name: users.full_name })
      .from(users)
      .where(inArray(users.id, uniqueIds))
      .orderBy(asc(users.id));
  }

  async create(input: CreateUserInput, caller: WriteCaller): Promise<CreateUserResponse> {
    const username = input.username.normalize('NFC').trim().toLowerCase();
    const fullName = input.full_name.normalize('NFC').trim();
    const email = input.email !== null ? input.email.normalize('NFC').trim() : null;
    const phone = input.phone !== null ? input.phone.normalize('NFC').trim() : null;
    const roleCodes = Array.from(
      new Set(input.role_codes.map((c) => c.normalize('NFC').trim())),
    ).sort();
    const stationIds = Array.from(new Set(input.station_ids)).sort((a, b) => a - b);
    const branchIdsProvided = input.branch_ids !== undefined;
    const branchIds = Array.from(new Set(input.branch_ids ?? [])).sort((a, b) => a - b);
    const teamId = input.team_id ?? null;

    validateUserRules(
      roleCodes,
      stationIds,
      input.all_stations,
      input.customer_id,
      branchIdsProvided,
    );

    // A5: Pre-check permissions, role subset (A2), and station scope BEFORE consuming an Argon2 slot.
    await this.db.transaction(
      async (tx) => {
        const { roles: preRoles, permissions: prePermissions } =
          await this.permissionService.accessSummaryOf(caller.userId, tx);
        if (!prePermissions.includes('user.manage')) {
          throw new ApiError(403, 'FORBIDDEN', 'Insufficient permissions');
        }
        const preIsAdmin = preRoles.includes('ADMIN');
        const preScope = await this.scopeService.forUser(caller.userId, tx);

        if (!preScope.allStations) {
          if (
            input.all_stations ||
            roleCodes.includes('ADMIN') ||
            roleCodes.includes('CUSTOMER_SIGNER') ||
            stationIds.length === 0
          ) {
            throw new ApiError(
              403,
              'FORBIDDEN',
              'Station-scoped user manager cannot grant all_stations, ADMIN, CUSTOMER_SIGNER, or unassigned stations',
            );
          }
        }
        if (!preIsAdmin && roleCodes.includes('ADMIN')) {
          throw new ApiError(403, 'FORBIDDEN', 'Only ADMIN can assign the ADMIN role');
        }
        assertAdminHasAllStations(roleCodes, input.all_stations);

        const preRoleIdMap = await this.resolveRoleIds(roleCodes, tx);
        await this.assertCanAssignAddedRoles(
          roleCodes,
          preRoleIdMap,
          preIsAdmin,
          prePermissions,
          tx,
        );
        await this.verifyStationsExistAndInScope(stationIds, preScope, tx);
        await this.verifyCustomerAndBranches(input.customer_id, branchIds, tx);
        await this.validateTeamRulesForUserWrite(
          {
            userId: null,
            existingTeamId: null,
            targetTeamId: teamId,
            explicitTeamId: teamId !== null,
            roleCodes,
            customerId: input.customer_id,
            allStations: input.all_stations,
            stationIds,
            callerScope: preScope,
            lockTeams: false,
          },
          tx,
        );
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );

    const tempPassword = generateTempPassword();
    const passwordHash = await hashPassword(tempPassword);

    const user = await this.callerVerification.runAdminTx(this.db, async (tx) => {
      // A4: Re-verify caller lock/session, live permissions, and scope inside the write transaction.
      const { callerIsAdmin, callerPermissions, callerScope } =
        await this.callerVerification.verifyInTx(tx, caller, ['user.manage']);

      if (!callerScope.allStations) {
        if (
          input.all_stations ||
          roleCodes.includes('ADMIN') ||
          roleCodes.includes('CUSTOMER_SIGNER') ||
          stationIds.length === 0
        ) {
          throw new ApiError(
            403,
            'FORBIDDEN',
            'Station-scoped user manager cannot grant all_stations, ADMIN, CUSTOMER_SIGNER, or unassigned stations',
          );
        }
      }
      if (!callerIsAdmin && roleCodes.includes('ADMIN')) {
        throw new ApiError(403, 'FORBIDDEN', 'Only ADMIN can assign the ADMIN role');
      }

      const roleIdMap = await this.resolveRoleIds(roleCodes, tx);
      await this.assertCanAssignAddedRoles(
        roleCodes,
        roleIdMap,
        callerIsAdmin,
        callerPermissions,
        tx,
      );
      await this.verifyStationsExistAndInScope(stationIds, callerScope, tx);
      await this.verifyCustomerAndBranches(input.customer_id, branchIds, tx);
      await this.validateTeamRulesForUserWrite(
        {
          userId: null,
          existingTeamId: null,
          targetTeamId: teamId,
          explicitTeamId: teamId !== null,
          roleCodes,
          customerId: input.customer_id,
          allStations: input.all_stations,
          stationIds,
          callerScope,
          lockTeams: true,
        },
        tx,
      );

      const now = new Date();
      let created: typeof users.$inferSelect | undefined;
      try {
        [created] = await tx
          .insert(users)
          .values({
            username,
            full_name: fullName,
            email,
            phone,
            password_hash: passwordHash,
            must_change_password: true,
            all_stations: input.all_stations,
            team_id: teamId,
            customer_id: input.customer_id,
            locked: false,
            failed_login_count: 0,
            locked_until: null,
            last_login_at: null,
            locale: input.locale,
            created_at: now,
            created_by: caller.userId,
            updated_at: now,
            updated_by: caller.userId,
          })
          .returning();
      } catch (err: unknown) {
        const pgErr = getPgError(err);
        if (pgErr?.code === '23505') {
          throw new ApiError(409, 'CONFLICT', 'Username already exists', { field: 'username' });
        }
        throw err;
      }

      if (!created) {
        throw new Error('Failed to insert user');
      }

      if (roleCodes.length > 0) {
        await tx.insert(userRoles).values(
          roleCodes.map((code) => ({
            user_id: created.id,
            role_id: roleIdMap.get(code)!,
            created_at: now,
            created_by: caller.userId,
            updated_at: now,
            updated_by: caller.userId,
          })),
        );
      }

      if (stationIds.length > 0) {
        await tx.insert(userStations).values(
          stationIds.map((stationId) => ({
            user_id: created.id,
            station_id: stationId,
            created_at: now,
            created_by: caller.userId,
            updated_at: now,
            updated_by: caller.userId,
          })),
        );
      }

      if (branchIds.length > 0) {
        await tx.insert(userBranches).values(
          branchIds.map((branchId) => ({
            user_id: created.id,
            branch_id: branchId,
            created_at: now,
            created_by: caller.userId,
            updated_at: now,
            updated_by: caller.userId,
          })),
        );
      }

      if (teamId !== null) {
        await bumpTeamVersions(tx, [teamId], now, caller.userId);
      }

      const diff = auditDiff('user', created.id, null, {
        ...created,
        roles: roleCodes,
        station_ids: stationIds,
        branch_ids: branchIds,
      });
      await this.auditService.write(tx, caller.actor, diff);

      return toUserDto(created, roleCodes, stationIds, branchIds);
    });

    return { user, temp_password: tempPassword };
  }

  async update(id: number, input: UpdateUserInput, caller: WriteCaller): Promise<UserDto> {
    const fullName = input.full_name.normalize('NFC').trim();
    const email = input.email !== null ? input.email.normalize('NFC').trim() : null;
    const phone = input.phone !== null ? input.phone.normalize('NFC').trim() : null;
    const roleCodes = Array.from(
      new Set(input.role_codes.map((c) => c.normalize('NFC').trim())),
    ).sort();
    const stationIds = Array.from(new Set(input.station_ids)).sort((a, b) => a - b);
    const branchIdsProvided = input.branch_ids !== undefined;
    const explicitBranchIds = branchIdsProvided
      ? Array.from(new Set(input.branch_ids)).sort((a, b) => a - b)
      : undefined;

    validateUserRules(
      roleCodes,
      stationIds,
      input.all_stations,
      input.customer_id,
      branchIdsProvided,
    );

    return this.callerVerification.runAdminTx(this.db, async (tx) => {
      // C1 + C2: Acquire global RBAC_ADMIN lock, lock [caller.userId, id] ascending FOR UPDATE
      // (only the caller when `id` is not visible to it),
      // lock & verify caller session/lock/permissions/scope before any read/write decision.
      const { callerIsAdmin, callerPermissions, callerScope, lockedUsers } =
        await this.callerVerification.verifyInTx(tx, caller, ['user.manage'], {
          targetUserId: id,
          isTargetVisible: (t) => this.isTargetVisibleToCaller(id, caller.userId, t),
          revokeTargetSessions: input.locked,
        });

      const existing = lockedUsers.get(id);
      if (!existing) {
        throw new ApiError(404, 'NOT_FOUND', 'User not found');
      }

      await this.assertVisibleTarget(id, caller.userId, callerIsAdmin, callerScope, tx);
      assertBaseVersion('User', input.base_version, existing.version);
      const { rolesByUser, stationsByUser, branchesByUser } = await this.loadRelationsForUsers(
        [id],
        tx,
      );
      const existingRoles = rolesByUser.get(id) ?? [];
      // PostgreSQL may sort codes by a language collation: compare in the order of `roleCodes`.
      const beforeRoles = [...existingRoles].sort();
      const beforeStationIds = stationsByUser.get(id) ?? [];
      const beforeBranchIds = branchesByUser.get(id) ?? [];

      if (!callerScope.allStations) {
        if (
          input.all_stations ||
          roleCodes.includes('ADMIN') ||
          roleCodes.includes('CUSTOMER_SIGNER') ||
          stationIds.length === 0
        ) {
          throw new ApiError(
            403,
            'FORBIDDEN',
            'Station-scoped user manager cannot grant all_stations, ADMIN, CUSTOMER_SIGNER, or unassigned stations',
          );
        }
      }

      const addedRoleCodes = roleCodes.filter((code) => !beforeRoles.includes(code));
      if (!callerIsAdmin && addedRoleCodes.includes('ADMIN')) {
        throw new ApiError(403, 'FORBIDDEN', 'Only ADMIN can assign the ADMIN role');
      }
      assertAdminHasAllStations(roleCodes, input.all_stations);

      const roleIdMap = await this.resolveRoleIds(roleCodes, tx);
      // A2: Every added role must have permissions subset of caller's live permissions.
      await this.assertCanAssignAddedRoles(
        addedRoleCodes,
        roleIdMap,
        callerIsAdmin,
        callerPermissions,
        tx,
      );
      await this.verifyStationsExistAndInScope(stationIds, callerScope, tx);

      const isSigner = roleCodes.includes('CUSTOMER_SIGNER');
      let targetBranchIds: number[];
      if (!isSigner) {
        targetBranchIds = [];
      } else if (explicitBranchIds !== undefined) {
        targetBranchIds = explicitBranchIds;
      } else if (existing.customer_id !== input.customer_id) {
        // Switching customer_id without sending new branch_ids clears old user_branch rows.
        targetBranchIds = [];
      } else {
        targetBranchIds = beforeBranchIds;
      }

      await this.verifyCustomerAndBranches(input.customer_id, targetBranchIds, tx);

      const targetTeamId = input.team_id === undefined ? existing.team_id : input.team_id;
      await this.validateTeamRulesForUserWrite(
        {
          userId: id,
          existingTeamId: existing.team_id,
          targetTeamId,
          explicitTeamId: input.team_id !== undefined && input.team_id !== null,
          roleCodes,
          customerId: input.customer_id,
          allStations: input.all_stations,
          stationIds,
          callerScope,
          lockTeams: true,
        },
        tx,
      );

      const wasActiveAdmin = !existing.locked && beforeRoles.includes('ADMIN');
      const willBeActiveAdmin = !input.locked && roleCodes.includes('ADMIN');

      if (wasActiveAdmin && !willBeActiveAdmin) {
        const countRes = await tx.execute<{ cnt: number }>(sql`
          SELECT COUNT(DISTINCT u.id)::int AS cnt
          FROM "user" u
          INNER JOIN "user_role" ur ON ur.user_id = u.id
          INNER JOIN "role" r ON r.id = ur.role_id
          WHERE r.code = 'ADMIN'
            AND u.locked = false
            AND u.id <> ${id}
        `);
        const otherActiveAdmins = Number(
          extractRows<{ cnt: number | string }>(countRes)[0]?.cnt ?? 0,
        );
        if (otherActiveAdmins === 0) {
          throw new ApiError(
            422,
            'LAST_ADMIN',
            'Cannot lock or remove ADMIN role from the last active administrator',
          );
        }
      }

      const unchanged =
        existing.full_name === fullName &&
        existing.email === email &&
        existing.phone === phone &&
        existing.locale === input.locale &&
        existing.all_stations === input.all_stations &&
        existing.team_id === targetTeamId &&
        existing.customer_id === input.customer_id &&
        existing.locked === input.locked &&
        arraysEqual(beforeRoles, roleCodes) &&
        arraysEqual(beforeStationIds, stationIds) &&
        arraysEqual(beforeBranchIds, targetBranchIds);

      if (unchanged) {
        return toUserDto(existing, existingRoles, beforeStationIds, beforeBranchIds);
      }

      const now = new Date();
      const [updated] = await tx
        .update(users)
        .set({
          full_name: fullName,
          email,
          phone,
          locale: input.locale,
          all_stations: input.all_stations,
          team_id: targetTeamId,
          customer_id: input.customer_id,
          locked: input.locked,
          version: existing.version + 1,
          updated_at: now,
          updated_by: caller.userId,
        })
        .where(eq(users.id, id))
        .returning();

      if (!updated) {
        throw new Error('Failed to update user');
      }

      if (!arraysEqual(beforeRoles, roleCodes)) {
        await tx.delete(userRoles).where(eq(userRoles.user_id, id));
        if (roleCodes.length > 0) {
          await tx.insert(userRoles).values(
            roleCodes.map((code) => ({
              user_id: id,
              role_id: roleIdMap.get(code)!,
              created_at: now,
              created_by: caller.userId,
              updated_at: now,
              updated_by: caller.userId,
            })),
          );
        }
      }

      if (!arraysEqual(beforeStationIds, stationIds)) {
        await tx.delete(userStations).where(eq(userStations.user_id, id));
        if (stationIds.length > 0) {
          await tx.insert(userStations).values(
            stationIds.map((stationId) => ({
              user_id: id,
              station_id: stationId,
              created_at: now,
              created_by: caller.userId,
              updated_at: now,
              updated_by: caller.userId,
            })),
          );
        }
      }

      if (!arraysEqual(beforeBranchIds, targetBranchIds)) {
        await tx.delete(userBranches).where(eq(userBranches.user_id, id));
        if (targetBranchIds.length > 0) {
          await tx.insert(userBranches).values(
            targetBranchIds.map((branchId) => ({
              user_id: id,
              branch_id: branchId,
              created_at: now,
              created_by: caller.userId,
              updated_at: now,
              updated_by: caller.userId,
            })),
          );
        }
      }

      if (existing.team_id !== targetTeamId) {
        const affectedTeamIds = [existing.team_id, targetTeamId].filter(
          (tid): tid is number => tid !== null,
        );
        await bumpTeamVersions(tx, affectedTeamIds, now, caller.userId);
      }

      if (input.locked) {
        await this.sessionService.revokeAllForUser(id, undefined, tx);
      }

      const diff = auditDiff(
        'user',
        id,
        {
          ...existing,
          roles: beforeRoles,
          station_ids: beforeStationIds,
          branch_ids: beforeBranchIds,
        },
        {
          ...updated,
          roles: roleCodes,
          station_ids: stationIds,
          branch_ids: targetBranchIds,
        },
      );
      await this.auditService.write(tx, caller.actor, diff);

      return toUserDto(updated, roleCodes, stationIds, targetBranchIds);
    });
  }

  async resetPassword(id: number, caller: WriteCaller): Promise<ResetPasswordResponse> {
    // A5: Pre-check target existence, ADMIN protection (A1), and scope BEFORE Argon2 hashing.
    await this.db.transaction(
      async (tx) => {
        const { roles: preRoles, permissions: prePermissions } =
          await this.permissionService.accessSummaryOf(caller.userId, tx);
        if (!prePermissions.includes('user.manage')) {
          throw new ApiError(403, 'FORBIDDEN', 'Insufficient permissions');
        }
        if (id === caller.userId) {
          throw new ApiError(
            403,
            'SELF_RESET_FORBIDDEN',
            'Cannot reset your own password; use POST /auth/password instead',
          );
        }
        const preIsAdmin = preRoles.includes('ADMIN');
        const preScope = await this.scopeService.forUser(caller.userId, tx);

        await this.assertVisibleTarget(id, caller.userId, preIsAdmin, preScope, tx);
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );

    const tempPassword = generateTempPassword();
    const passwordHash = await hashPassword(tempPassword);

    await this.callerVerification.runAdminTx(this.db, async (tx) => {
      // C1 + C2: Acquire RBAC_ADMIN lock, lock [caller.userId, id] ascending FOR UPDATE
      // (only the caller when `id` is no longer visible to it),
      // and re-verify caller & target after all locks are held.
      const { callerIsAdmin, callerScope, lockedUsers } = await this.callerVerification.verifyInTx(
        tx,
        caller,
        ['user.manage'],
        {
          targetUserId: id,
          isTargetVisible: (t) => this.isTargetVisibleToCaller(id, caller.userId, t),
          revokeTargetSessions: true,
        },
      );

      const before = lockedUsers.get(id);
      if (!before) {
        throw new ApiError(404, 'NOT_FOUND', 'User not found');
      }

      if (id === caller.userId) {
        throw new ApiError(
          403,
          'SELF_RESET_FORBIDDEN',
          'Cannot reset your own password; use POST /auth/password instead',
        );
      }

      await this.assertVisibleTarget(id, caller.userId, callerIsAdmin, callerScope, tx);

      const now = new Date();
      const [after] = await tx
        .update(users)
        .set({
          password_hash: passwordHash,
          must_change_password: true,
          failed_login_count: 0,
          locked_until: null,
          updated_at: now,
          updated_by: caller.userId,
        })
        .where(eq(users.id, id))
        .returning();

      if (!after) {
        throw new Error('Failed to reset user password');
      }

      await this.sessionService.revokeAllForUser(id, undefined, tx);

      const diff = auditDiff('user', id, { ...before }, { ...after });
      await this.auditService.write(tx, caller.actor, diff);
    });

    return { temp_password: tempPassword };
  }
}
