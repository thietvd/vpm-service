import { Injectable } from '@nestjs/common';
import type { Permission } from '@vpm/shared';
import { asc, eq, inArray } from 'drizzle-orm';
import { ApiError } from '../../../common/errors.js';
import type { WriteCaller } from '../../../common/request-context.js';
import type { Db } from '../../../db/client.js';
import { roles, userRoles, users } from '../schema.js';
import { PermissionService } from './permission.service.js';
import { ScopeService, type UserScope } from './scope.service.js';
import { SessionService } from './session.service.js';

export type UserEntityRow = typeof users.$inferSelect;
export type RoleEntityRow = typeof roles.$inferSelect;

export interface VerifiedWriteCaller {
  callerRoles: string[];
  callerPermissions: Permission[];
  callerIsAdmin: boolean;
  callerScope: UserScope;
  lockedUsers: Map<number, UserEntityRow>;
  lockedRoles: Map<number, RoleEntityRow>;
}

export interface VerifyCallerOptions {
  /**
   * Additional user IDs to lock `FOR UPDATE` together with `caller.userId` in ascending `id` order
   * (Level 2 lock). When omitted, only `caller.userId` is locked `FOR SHARE`.
   */
  lockUserIdsForUpdate?: number[];
  /**
   * Additional role IDs to lock `FOR UPDATE` together with caller's assigned roles in ascending `id`
   * order (Level 4 lock). When omitted, caller's assigned roles are locked `FOR SHARE`.
   */
  lockRoleIdsForUpdate?: number[];
}

/**
 * Re-verifies caller authentication, active session, account lock state, live permissions, and
 * station scope inside a write transaction (A4), following the strict global lock hierarchy to
 * guarantee deadlock freedom:
 *
 *   Level 1: Advisory xact lock (caller acquires at most one before calling verifyInTx)
 *   Level 2: "user" rows in ascending id order
 *   Level 3: "user_session" row (via SessionService.isActiveById)
 *   Level 4: "role" rows in ascending id order
 *   Level 5: Entity writes & audit_log
 */
@Injectable()
export class CallerVerificationService {
  constructor(
    private readonly sessionService: SessionService,
    private readonly permissionService: PermissionService,
    private readonly scopeService: ScopeService,
  ) {}

  async verifyInTx(
    tx: Db,
    caller: WriteCaller,
    requiredPermissions: Permission[],
    opts?: VerifyCallerOptions,
  ): Promise<VerifiedWriteCaller> {
    // Level 2: Lock "user" row(s) in strict ascending id order.
    const lockedUsers = new Map<number, UserEntityRow>();
    if (opts?.lockUserIdsForUpdate !== undefined) {
      const userIds = Array.from(new Set([caller.userId, ...opts.lockUserIdsForUpdate])).sort(
        (a, b) => a - b,
      );
      const rows = await tx
        .select()
        .from(users)
        .where(inArray(users.id, userIds))
        .orderBy(asc(users.id))
        .for('update');
      for (const row of rows) {
        lockedUsers.set(row.id, row);
      }
    } else {
      const rows = await tx.select().from(users).where(eq(users.id, caller.userId)).for('share');
      for (const row of rows) {
        lockedUsers.set(row.id, row);
      }
    }

    const callerRow = lockedUsers.get(caller.userId);
    if (!callerRow || callerRow.locked) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }

    // Level 3: Lock & verify caller's session is active (not revoked, not idle/absolute expired).
    const sessionActive = await this.sessionService.isActiveById(
      caller.sessionId,
      caller.userId,
      tx,
    );
    if (!sessionActive) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }

    // Level 4: Lock caller's role rows (and optional target role rows) in ascending id order
    // so concurrent role permission updates serialize cleanly before reading live permissions.
    const callerRoleLinkRows = await tx
      .select({ role_id: userRoles.role_id })
      .from(userRoles)
      .where(eq(userRoles.user_id, caller.userId));
    const callerRoleIds = callerRoleLinkRows.map((r) => r.role_id);

    const lockedRoles = new Map<number, RoleEntityRow>();
    if (opts?.lockRoleIdsForUpdate !== undefined) {
      const roleIds = Array.from(new Set([...callerRoleIds, ...opts.lockRoleIdsForUpdate])).sort(
        (a, b) => a - b,
      );
      if (roleIds.length > 0) {
        const rows = await tx
          .select()
          .from(roles)
          .where(inArray(roles.id, roleIds))
          .orderBy(asc(roles.id))
          .for('update');
        for (const row of rows) {
          lockedRoles.set(row.id, row);
        }
      }
    } else if (callerRoleIds.length > 0) {
      const roleIds = Array.from(new Set(callerRoleIds)).sort((a, b) => a - b);
      const rows = await tx
        .select()
        .from(roles)
        .where(inArray(roles.id, roleIds))
        .orderBy(asc(roles.id))
        .for('share');
      for (const row of rows) {
        lockedRoles.set(row.id, row);
      }
    }

    // Recompute caller's live roles, permissions, and station scope inside the transaction.
    const { roles: callerRoles, permissions: callerPermissions } =
      await this.permissionService.accessSummaryOf(caller.userId, tx);

    if (
      requiredPermissions.length > 0 &&
      !requiredPermissions.some((code) => callerPermissions.includes(code))
    ) {
      throw new ApiError(403, 'FORBIDDEN', 'Insufficient permissions');
    }

    const callerScope = await this.scopeService.forUser(caller.userId, tx);

    return {
      callerRoles,
      callerPermissions,
      callerIsAdmin: callerRoles.includes('ADMIN'),
      callerScope,
      lockedUsers,
      lockedRoles,
    };
  }
}
