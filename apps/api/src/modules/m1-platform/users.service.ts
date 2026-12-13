import { Inject, Injectable } from '@nestjs/common';
import {
  toVnIso,
  type CreateUserInput,
  type CreateUserResponse,
  type ListUsersQuery,
  type Page,
  type ResetPasswordResponse,
  type UpdateUserInput,
  type UserDto,
  type UserLocale,
} from '@vpm/shared';
import { and, asc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { ApiError } from '../../common/errors.js';
import type { AuditActor } from '../../common/request-context.js';
import type { Db } from '../../db/client.js';
import { DB } from '../../db/db.module.js';
import {
  ADVISORY_LOCKS,
  acquireAdvisoryXactLock,
  escapeLikePattern,
  extractRows,
  getPgError,
} from '../../db/pg-utils.js';
import { auditDiff } from './core/audit-diff.js';
import { AuditService } from './core/audit.service.js';
import { generateTempPassword, hashPassword } from './core/password.js';
import { ScopeService, inScope, type UserScope } from './core/scope.service.js';
import { SessionService } from './core/session.service.js';
import { roles, stations, userRoles, userStations, users } from './schema.js';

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
  created_at: Date;
  updated_at: Date;
}

function toUserDto(row: PublicUserRow, roleCodes: string[], stationIds: number[]): UserDto {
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
    created_at: toVnIso(row.created_at),
    updated_at: toVnIso(row.updated_at),
  };
}

function validateSignerRules(
  roleCodes: readonly string[],
  stationIds: readonly number[],
  allStations: boolean,
  customerId: number | null,
): void {
  const hasSigner = roleCodes.includes('CUSTOMER_SIGNER');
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
  if (!hasSigner && customerId !== null) {
    throw new ApiError(
      422,
      'CUSTOMER_ONLY_FOR_SIGNER',
      'customer_id is only allowed for users with role CUSTOMER_SIGNER',
    );
  }
}

function isTargetStrictlyInCallerScope(
  target: { all_stations: boolean; customer_id: number | null },
  targetRoles: readonly string[],
  targetStationIds: readonly number[],
  callerScope: UserScope,
): boolean {
  if (callerScope.allStations) {
    return true;
  }
  if (
    target.all_stations ||
    target.customer_id !== null ||
    targetRoles.includes('CUSTOMER_SIGNER') ||
    targetStationIds.length === 0
  ) {
    return false;
  }
  return targetStationIds.every((sid) => inScope(callerScope, sid));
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
  ) {}

  private async loadRelationsForUsers(
    userIds: number[],
    tx: Db = this.db,
  ): Promise<{
    rolesByUser: Map<number, string[]>;
    stationsByUser: Map<number, number[]>;
  }> {
    const rolesByUser = new Map<number, string[]>();
    const stationsByUser = new Map<number, number[]>();
    if (userIds.length === 0) {
      return { rolesByUser, stationsByUser };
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

    return { rolesByUser, stationsByUser };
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

  private async verifyStationsExistAndInScope(
    stationIds: number[],
    callerScope: UserScope | null,
    tx: Db,
  ): Promise<void> {
    if (stationIds.length === 0) {
      return;
    }

    if (callerScope && !callerScope.allStations) {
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

  async list(query: ListUsersQuery, callerUserId: number): Promise<Page<UserDto>> {
    const callerScope = await this.scopeService.forUser(callerUserId);

    const conditions: SQL[] = [];

    // Enforce caller station scope directly in SQL (never fetch all rows and filter in JS).
    if (!callerScope.allStations) {
      if (callerScope.stationIds.length === 0) {
        return { total: 0, items: [] };
      }
      const allowedList = sql.join(
        callerScope.stationIds.map((id) => sql`${id}`),
        sql`, `,
      );
      conditions.push(eq(users.all_stations, false));
      conditions.push(isNull(users.customer_id));
      conditions.push(
        sql`NOT EXISTS (
          SELECT 1
          FROM "user_role" ur
          INNER JOIN "role" r ON r.id = ur.role_id
          WHERE ur.user_id = ${users.id} AND r.code = 'CUSTOMER_SIGNER'
        )`,
      );
      conditions.push(
        sql`EXISTS (
          SELECT 1
          FROM "user_station" us
          WHERE us.user_id = ${users.id} AND us.station_id IN (${allowedList})
        )`,
      );
      conditions.push(
        sql`NOT EXISTS (
          SELECT 1
          FROM "user_station" us
          WHERE us.user_id = ${users.id} AND us.station_id NOT IN (${allowedList})
        )`,
      );
    }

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

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    const [countRow] = await this.db
      .select({ total: sql<number>`COUNT(*)::int` })
      .from(users)
      .where(whereClause);

    const total = countRow?.total ?? 0;
    if (total === 0) {
      return { total: 0, items: [] };
    }

    const offset = (query.page - 1) * query.page_size;
    const rows = await this.db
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
        created_at: users.created_at,
        updated_at: users.updated_at,
      })
      .from(users)
      .where(whereClause)
      .orderBy(asc(users.id))
      .limit(query.page_size)
      .offset(offset);

    const { rolesByUser, stationsByUser } = await this.loadRelationsForUsers(rows.map((r) => r.id));

    return {
      total,
      items: rows.map((row) =>
        toUserDto(row, rolesByUser.get(row.id) ?? [], stationsByUser.get(row.id) ?? []),
      ),
    };
  }

  async getById(id: number, callerUserId: number): Promise<UserDto> {
    const callerScope = await this.scopeService.forUser(callerUserId);

    const [row] = await this.db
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
        created_at: users.created_at,
        updated_at: users.updated_at,
      })
      .from(users)
      .where(eq(users.id, id))
      .limit(1);

    if (!row) {
      throw new ApiError(404, 'NOT_FOUND', 'User not found');
    }

    const { rolesByUser, stationsByUser } = await this.loadRelationsForUsers([row.id]);
    const userRoleCodes = rolesByUser.get(row.id) ?? [];
    const userStationIds = stationsByUser.get(row.id) ?? [];

    if (!isTargetStrictlyInCallerScope(row, userRoleCodes, userStationIds, callerScope)) {
      throw new ApiError(404, 'NOT_FOUND', 'User not found');
    }

    return toUserDto(row, userRoleCodes, userStationIds);
  }

  async create(input: CreateUserInput, actor: AuditActor): Promise<CreateUserResponse> {
    const username = input.username.normalize('NFC').trim().toLowerCase();
    const fullName = input.full_name.normalize('NFC').trim();
    const email = input.email !== null ? input.email.normalize('NFC').trim() : null;
    const phone = input.phone !== null ? input.phone.normalize('NFC').trim() : null;
    const roleCodes = Array.from(
      new Set(input.role_codes.map((c) => c.normalize('NFC').trim())),
    ).sort();
    const stationIds = Array.from(new Set(input.station_ids)).sort((a, b) => a - b);

    validateSignerRules(roleCodes, stationIds, input.all_stations, input.customer_id);

    // Generate and hash the temporary password outside the DB transaction so no locks are held during Argon2.
    const tempPassword = generateTempPassword();
    const passwordHash = await hashPassword(tempPassword);

    const user = await this.db.transaction(async (tx) => {
      const callerScope =
        actor.userId !== null ? await this.scopeService.forUser(actor.userId, tx) : null;

      if (callerScope && !callerScope.allStations) {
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

      const roleIdMap = await this.resolveRoleIds(roleCodes, tx);
      await this.verifyStationsExistAndInScope(stationIds, callerScope, tx);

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
            team_id: null,
            customer_id: input.customer_id,
            locked: false,
            failed_login_count: 0,
            locked_until: null,
            last_login_at: null,
            locale: input.locale,
            created_at: now,
            created_by: actor.userId,
            updated_at: now,
            updated_by: actor.userId,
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
            created_by: actor.userId,
            updated_at: now,
            updated_by: actor.userId,
          })),
        );
      }

      if (stationIds.length > 0) {
        await tx.insert(userStations).values(
          stationIds.map((stationId) => ({
            user_id: created.id,
            station_id: stationId,
            created_at: now,
            created_by: actor.userId,
            updated_at: now,
            updated_by: actor.userId,
          })),
        );
      }

      const diff = auditDiff('user', created.id, null, {
        ...created,
        roles: roleCodes,
        station_ids: stationIds,
      });
      await this.auditService.write(tx, actor, diff);

      return toUserDto(created, roleCodes, stationIds);
    });

    return { user, temp_password: tempPassword };
  }

  async update(id: number, input: UpdateUserInput, actor: AuditActor): Promise<UserDto> {
    const fullName = input.full_name.normalize('NFC').trim();
    const email = input.email !== null ? input.email.normalize('NFC').trim() : null;
    const phone = input.phone !== null ? input.phone.normalize('NFC').trim() : null;
    const roleCodes = Array.from(
      new Set(input.role_codes.map((c) => c.normalize('NFC').trim())),
    ).sort();
    const stationIds = Array.from(new Set(input.station_ids)).sort((a, b) => a - b);

    validateSignerRules(roleCodes, stationIds, input.all_stations, input.customer_id);

    return this.db.transaction(async (tx) => {
      // Acquire the ADMIN-set advisory lock before locking the user row so concurrent updates
      // to distinct ADMIN accounts serialize cleanly without deadlocks.
      await acquireAdvisoryXactLock(tx, ADVISORY_LOCKS.ADMIN_SET);

      const [existing] = await tx.select().from(users).where(eq(users.id, id)).for('update');
      if (!existing) {
        throw new ApiError(404, 'NOT_FOUND', 'User not found');
      }

      const { rolesByUser, stationsByUser } = await this.loadRelationsForUsers([id], tx);
      const beforeRoles = rolesByUser.get(id) ?? [];
      const beforeStationIds = stationsByUser.get(id) ?? [];

      const callerScope =
        actor.userId !== null ? await this.scopeService.forUser(actor.userId, tx) : null;

      if (callerScope && !callerScope.allStations) {
        if (!isTargetStrictlyInCallerScope(existing, beforeRoles, beforeStationIds, callerScope)) {
          throw new ApiError(404, 'NOT_FOUND', 'User not found');
        }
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

      const roleIdMap = await this.resolveRoleIds(roleCodes, tx);
      await this.verifyStationsExistAndInScope(stationIds, callerScope, tx);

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
        existing.customer_id === input.customer_id &&
        existing.locked === input.locked &&
        arraysEqual(beforeRoles, roleCodes) &&
        arraysEqual(beforeStationIds, stationIds);

      if (unchanged) {
        return toUserDto(existing, beforeRoles, beforeStationIds);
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
          customer_id: input.customer_id,
          locked: input.locked,
          updated_at: now,
          updated_by: actor.userId,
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
              created_by: actor.userId,
              updated_at: now,
              updated_by: actor.userId,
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
              created_by: actor.userId,
              updated_at: now,
              updated_by: actor.userId,
            })),
          );
        }
      }

      if (input.locked) {
        await this.sessionService.revokeAllForUser(id, undefined, tx);
      }

      const diff = auditDiff(
        'user',
        id,
        { ...existing, roles: beforeRoles, station_ids: beforeStationIds },
        { ...updated, roles: roleCodes, station_ids: stationIds },
      );
      await this.auditService.write(tx, actor, diff);

      return toUserDto(updated, roleCodes, stationIds);
    });
  }

  async resetPassword(id: number, actor: AuditActor): Promise<ResetPasswordResponse> {
    const tempPassword = generateTempPassword();
    const passwordHash = await hashPassword(tempPassword);

    await this.db.transaction(async (tx) => {
      const [before] = await tx.select().from(users).where(eq(users.id, id)).for('update');
      if (!before) {
        throw new ApiError(404, 'NOT_FOUND', 'User not found');
      }

      const callerScope =
        actor.userId !== null ? await this.scopeService.forUser(actor.userId, tx) : null;
      if (callerScope && !callerScope.allStations) {
        const { rolesByUser, stationsByUser } = await this.loadRelationsForUsers([id], tx);
        if (
          !isTargetStrictlyInCallerScope(
            before,
            rolesByUser.get(id) ?? [],
            stationsByUser.get(id) ?? [],
            callerScope,
          )
        ) {
          throw new ApiError(404, 'NOT_FOUND', 'User not found');
        }
      }

      const now = new Date();
      const [after] = await tx
        .update(users)
        .set({
          password_hash: passwordHash,
          must_change_password: true,
          failed_login_count: 0,
          locked_until: null,
          updated_at: now,
          updated_by: actor.userId,
        })
        .where(eq(users.id, id))
        .returning();

      if (!after) {
        throw new Error('Failed to reset user password');
      }

      await this.sessionService.revokeAllForUser(id, undefined, tx);

      const diff = auditDiff('user', id, { ...before }, { ...after });
      await this.auditService.write(tx, actor, diff);
    });

    return { temp_password: tempPassword };
  }
}
