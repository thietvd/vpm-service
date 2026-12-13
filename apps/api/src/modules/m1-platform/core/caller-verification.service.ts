import { Injectable } from '@nestjs/common';
import type { Permission } from '@vpm/shared';
import { asc, eq, inArray } from 'drizzle-orm';
import { ApiError } from '../../../common/errors.js';
import type { WriteCaller } from '../../../common/request-context.js';
import type { Db } from '../../../db/client.js';
import { ADVISORY_LOCKS, acquireAdvisoryXactLock } from '../../../db/pg-utils.js';
import { users } from '../schema.js';
import { PermissionService } from './permission.service.js';
import { ScopeService, type UserScope } from './scope.service.js';
import { SessionService } from './session.service.js';

export type UserEntityRow = typeof users.$inferSelect;

export interface VerifiedWriteCaller {
  callerRoles: string[];
  callerPermissions: Permission[];
  callerIsAdmin: boolean;
  callerScope: UserScope;
  lockedUsers: Map<number, UserEntityRow>;
}

export interface VerifyCallerOptions {
  /**
   * Additional user IDs to lock `FOR UPDATE` together with `caller.userId` in ascending `id` order
   * (Level 2 lock). When omitted, only `caller.userId` is locked `FOR SHARE`.
   */
  lockUserIdsForUpdate?: number[];
}

/**
 * Serializes all Task 3 admin writes and re-verifies caller auth/permissions/scope AFTER all locks
 * are acquired (C1, C2), strictly following the global lock hierarchy to prevent deadlocks with
 * Task 2 (`login`, `changePassword`, `updateMe`):
 *
 *   1. Global advisory xact lock `RBAC_ADMIN (1001, 0)` (serializes all admin writes)
 *   2. `"user"` row(s) in ascending `id ASC` order (`FOR SHARE` or `FOR UPDATE`)
 *   3. `"user_session"` row (`SessionService.isActiveById`, `FOR UPDATE`, evaluates `Date.now()`)
 *   4. Live reads & checks (locked, permissions, scope, A2, C3, cycle, `LAST_ADMIN`) — no waits after
 *   5. Entity writes, `revokeAllForUser`, `audit_log`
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
    // 1. Acquire global admin-write advisory lock first.
    await acquireAdvisoryXactLock(tx, ADVISORY_LOCKS.RBAC_ADMIN);

    // 2. Lock "user" row(s) in strict ascending id order.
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

    // 3. Lock & verify caller's session AFTER locking "user" (same user -> session order as Task 2).
    const sessionActive = await this.sessionService.isActiveById(
      caller.sessionId,
      caller.userId,
      tx,
    );

    // 4. All locks are now held — evaluate caller lock state, session validity, live permissions,
    //    and station scope immediately before any write decision (no lock waits remain after this).
    const callerRow = lockedUsers.get(caller.userId);
    if (!callerRow || callerRow.locked || !sessionActive) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }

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
    };
  }
}
