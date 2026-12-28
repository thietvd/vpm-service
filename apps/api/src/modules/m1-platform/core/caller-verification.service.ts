import { Inject, Injectable } from '@nestjs/common';
import type { Permission } from '@vpm/shared';
import { asc, eq, inArray } from 'drizzle-orm';
import { ApiError } from '../../../common/errors.js';
import type { WriteCaller } from '../../../common/request-context.js';
import { ENV, type Env } from '../../../config/env.js';
import type { Db } from '../../../db/client.js';
import {
  ADVISORY_LOCKS,
  acquireAdvisoryXactLock,
  acquireAdvisoryXactLockUnqueued,
  acquireSharedAdvisoryXactLock,
  isLockTimeoutError,
  setTransactionLockTimeout,
  toLockTimeoutApiError,
} from '../../../db/pg-utils.js';
import { roles, userRoles, users } from '../schema.js';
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

export interface VerifiedWriterCaller {
  callerRoles: string[];
  callerPermissions: Permission[];
  callerIsAdmin: boolean;
  callerScope: UserScope;
}

export interface VerifyCallerOptions {
  /** Lock the target and caller FOR UPDATE before locking any sessions. */
  targetUserId?: number;
  /**
   * Only read together with `targetUserId`. Runs AFTER RBAC_ADMIN is held and BEFORE any "user" row
   * is locked. It must not lock anything, nor throw: a caller that lost its rights meanwhile still
   * gets 401 or 403. On false (out of scope or missing) neither the target nor its sessions are
   * locked, so a lock timeout never tells that an out-of-scope user exists. The caller of
   * `verifyInTx` then finds no target in `lockedUsers` and answers 404.
   */
  isTargetVisible?: (tx: Db) => Promise<boolean>;
  revokeTargetSessions?: boolean;
  /** Additional user IDs to lock FOR UPDATE in ascending id order together with caller/target. */
  lockUserIds?: number[];
  /**
   * Optional callback run AFTER RBAC_ADMIN is held and BEFORE locking "user" rows,
   * to discover extra user IDs (e.g. current members of a team) deterministically.
   */
  resolveExtraUserIds?: (tx: Db) => Promise<number[]>;
}

/**
 * Serializes all M1 RBAC & Team writes and re-verifies caller auth/permissions/scope AFTER all
 * locks are acquired, strictly following the global lock hierarchy to prevent deadlocks with
 * Task 2 (`login`, `changePassword`, `updateMe`):
 *
 *   0. `set_config('lock_timeout', '<ADMIN_LOCK_TIMEOUT_MS>ms', true)` (55P03 -> 429 LOCK_TIMEOUT)
 *   1. Global advisory xact lock `RBAC_ADMIN (1001, 0)` (serializes all RBAC & team writes)
 *      Then `isTargetVisible` and `resolveExtraUserIds` pick the rows to lock, without locking
 *   2. `"user"` row(s) in ascending `id ASC` order (`FOR SHARE` or `FOR UPDATE`), never the row of
 *      a target that `isTargetVisible` rejects
 *   3. Caller session and any sessions to revoke of a locked target, together in id ASC order
 *      FOR UPDATE
 *   4. `"team"` row(s) in ascending `id ASC` order (acquired by caller service after verifyInTx)
 *   5. Live reads & checks (locked, permissions, scope, rules) — no waits after
 *   6. Entity writes, `revokeAllForUser`, `audit_log`
 */
@Injectable()
export class CallerVerificationService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly sessionService: SessionService,
    private readonly permissionService: PermissionService,
    private readonly scopeService: ScopeService,
  ) {}

  async runAdminTx<T>(db: Db, fn: (tx: Db) => Promise<T>): Promise<T> {
    try {
      return await db.transaction(fn);
    } catch (err: unknown) {
      if (isLockTimeoutError(err)) {
        throw toLockTimeoutApiError();
      }
      throw err;
    }
  }

  async verifyInTx(
    tx: Db,
    caller: WriteCaller,
    requiredPermissions: Permission[],
    opts?: VerifyCallerOptions,
  ): Promise<VerifiedWriteCaller> {
    // 0. Bound lock wait time for this transaction (both advisory lock and any subsequent FOR UPDATE).
    await setTransactionLockTimeout(tx, this.env.adminLockTimeoutMs);

    // 1. Acquire global admin-write advisory lock first.
    await acquireAdvisoryXactLock(tx, ADVISORY_LOCKS.RBAC_ADMIN);

    // 2. Lock "user" row(s) in strict ascending id order.
    //    When `isTargetVisible` or `resolveExtraUserIds` is supplied, run non-locking scope
    //    pre-filtering under RBAC_ADMIN first so requests that will be rejected never lock
    //    out-of-scope users.
    const lockedUsers = new Map<number, UserEntityRow>();
    let targetUserId = opts?.targetUserId;
    if (targetUserId !== undefined && opts?.isTargetVisible && !(await opts.isTargetVisible(tx))) {
      targetUserId = undefined;
    }
    const extraResolved = opts?.resolveExtraUserIds ? await opts.resolveExtraUserIds(tx) : [];
    const hasForUpdateUsers =
      targetUserId !== undefined ||
      (opts?.lockUserIds !== undefined && opts.lockUserIds.length > 0) ||
      extraResolved.length > 0;

    if (hasForUpdateUsers) {
      const userIdSet = new Set<number>([caller.userId]);
      if (targetUserId !== undefined) {
        userIdSet.add(targetUserId);
      }
      if (opts?.lockUserIds) {
        for (const uid of opts.lockUserIds) {
          userIdSet.add(uid);
        }
      }
      for (const uid of extraResolved) {
        userIdSet.add(uid);
      }
      const sortedUserIds = [...userIdSet].sort((a, b) => a - b);
      const rows = await tx
        .select()
        .from(users)
        .where(inArray(users.id, sortedUserIds))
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

    // 3. Task 2 also locks the user before creating sessions, so no new target session can
    // appear between this ordered lock and revokeAllForUser.
    const sessionActive = await this.sessionService.isActiveById(
      caller.sessionId,
      caller.userId,
      tx,
      opts?.revokeTargetSessions ? opts.targetUserId : undefined,
    );

    // 4. All user/session locks are now held — evaluate caller lock state, session validity,
    //    live permissions, and station scope immediately before any write decision.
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

  /**
   * Re-verifies caller auth, session, live permissions, and station scope inside non-RBAC write
   * transactions (M2, M3, M4, catalog, settings) WITHOUT acquiring `RBAC_ADMIN`.
   *
   * Strict lock hierarchy:
   *   1. `set_config('lock_timeout', '<ADMIN_LOCK_TIMEOUT_MS>ms', true)` (55P03 -> 429 LOCK_TIMEOUT)
   *   2. Caller `"user"` row `FOR SHARE` (reject missing or `locked = true` -> 401; ignore `locked_until`)
   *   3. Caller `"user_session"` row `FOR UPDATE` via `isActiveById` (without target revoke -> 401)
   *   4. Assigned `"role"` rows `ORDER BY role.id ASC FOR SHARE OF role`, then `accessSummaryOf`
   *   5. Primary endpoint permission check (-> 403; conditional extra permissions checked by caller)
   *   6. `M1_STATION_TREE` shared, then `ScopeService.forUser`. With the `"user"` row locked as well,
   *      `callerScope` stays true until the transaction ends, so callers may use it at every step
   */
  async verifyWriterInTx(
    tx: Db,
    caller: WriteCaller,
    requiredPermission: Permission,
  ): Promise<VerifiedWriterCaller> {
    await setTransactionLockTimeout(tx, this.env.adminLockTimeoutMs);

    const [callerRow] = await tx
      .select({ id: users.id, locked: users.locked })
      .from(users)
      .where(eq(users.id, caller.userId))
      .for('share');

    if (!callerRow || callerRow.locked) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }

    const sessionActive = await this.sessionService.isActiveById(
      caller.sessionId,
      caller.userId,
      tx,
    );
    if (!sessionActive) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }

    await tx
      .select({ id: roles.id })
      .from(roles)
      .innerJoin(userRoles, eq(userRoles.role_id, roles.id))
      .where(eq(userRoles.user_id, caller.userId))
      .orderBy(asc(roles.id))
      .for('share', { of: roles });

    const { roles: callerRoles, permissions: callerPermissions } =
      await this.permissionService.accessSummaryOf(caller.userId, tx);

    if (!callerPermissions.includes(requiredPermission)) {
      throw new ApiError(403, 'FORBIDDEN', 'Insufficient permissions');
    }

    await acquireSharedAdvisoryXactLock(tx, ADVISORY_LOCKS.M1_STATION_TREE);
    const callerScope = await this.scopeService.forUser(caller.userId, tx);

    return {
      callerRoles,
      callerPermissions,
      callerIsAdmin: callerRoles.includes('ADMIN'),
      callerScope,
    };
  }

  /**
   * Call it after `verifyInTx` and right before a station is added or gets another parent. It waits
   * for the writers of `verifyWriterInTx`. Those of `verifyInTx` hold `RBAC_ADMIN`, as this one does.
   */
  async lockStationTree(tx: Db): Promise<void> {
    await acquireAdvisoryXactLockUnqueued(
      tx,
      ADVISORY_LOCKS.M1_STATION_TREE,
      this.env.adminLockTimeoutMs,
    );
  }
}
