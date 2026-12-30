import { Inject, Injectable, Optional, type OnModuleInit } from '@nestjs/common';
import {
  toVnIso,
  type ChangePasswordInput,
  type LoginInput,
  type MeDto,
  type UpdateMeInput,
  type UserLocale,
} from '@vpm/shared';
import { eq } from 'drizzle-orm';
import { ApiError } from '../../common/errors.js';
import type { AuditActor, ClientType } from '../../common/request-context.js';
import type { Db } from '../../db/client.js';
import { DB } from '../../db/db.module.js';
import { setTransactionTimeout } from '../../db/pg-utils.js';
import { auditDiff } from './core/audit-diff.js';
import { AuditService } from './core/audit.service.js';
import { LOGIN_TIMING, withUniformFailure, type LoginTiming } from './core/login-timing.js';
import {
  checkPasswordPolicy,
  getDummyPasswordHash,
  hashPassword,
  verifyPassword,
} from './core/password.js';
import { PermissionService } from './core/permission.service.js';
import { ScopeService, type UserScope } from './core/scope.service.js';
import { SessionService } from './core/session.service.js';
import { SettingsService } from './core/settings.service.js';
import { users } from './schema.js';

interface UserRecord {
  id: number;
  username: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  locale: string;
  must_change_password: boolean;
  all_stations: boolean;
  team_id: number | null;
}

export function toMeDto(
  user: UserRecord,
  csrfToken: string,
  access?: { roles: string[]; permissions: string[] },
  scope?: UserScope,
): MeDto {
  const locale: UserLocale = user.locale === 'en' ? 'en' : 'vi';
  return {
    id: user.id,
    username: user.username,
    full_name: user.full_name,
    email: user.email,
    phone: user.phone,
    locale,
    must_change_password: user.must_change_password,
    roles: access?.roles ?? [],
    permissions: access?.permissions ?? [],
    stations: {
      all: scope ? scope.allStations : user.all_stations,
      ids: scope?.stationIds ?? [],
    },
    team_id: user.team_id,
    csrf_token: csrfToken,
  };
}

export const LOGIN_TX_TIMEOUT_MS = 30_000;

export interface LoginRequestMeta {
  ip: string | null;
  userAgent: string | null;
  oldSessionToken: string | undefined;
  source: ClientType;
}

@Injectable()
export class AuthService implements OnModuleInit {
  private dummyPasswordHash: string | undefined;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly auditService: AuditService,
    private readonly settingsService: SettingsService,
    private readonly sessionService: SessionService,
    private readonly permissionService: PermissionService,
    private readonly scopeService: ScopeService,
    @Optional() @Inject(LOGIN_TIMING) private readonly loginTiming?: Partial<LoginTiming>,
  ) {}

  private async buildMeDto(user: UserRecord, csrfToken: string, tx: Db = this.db): Promise<MeDto> {
    const access = await this.permissionService.accessSummaryOf(user.id, tx);
    const scope = await this.scopeService.forUser(user.id, tx);
    return toMeDto(user, csrfToken, access, scope);
  }

  async onModuleInit(): Promise<void> {
    this.dummyPasswordHash = await getDummyPasswordHash();
  }

  async login(input: LoginInput, meta: LoginRequestMeta): Promise<{ user: MeDto; token: string }> {
    return withUniformFailure(async () => {
      const normalizedUsername = input.username.normalize('NFC').trim().toLowerCase();
      const [user] = await this.db
        .select()
        .from(users)
        .where(eq(users.username, normalizedUsername))
        .limit(1);

      if (!user) {
        const dummyHash = this.dummyPasswordHash ?? (await getDummyPasswordHash());
        await verifyPassword(dummyHash, input.password);
        throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
      }

      const now = new Date();
      if (user.locked_until !== null && user.locked_until.getTime() > now.getTime()) {
        await verifyPassword(user.password_hash, input.password);
        throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
      }

      const passwordOk = await verifyPassword(user.password_hash, input.password);

      if (!passwordOk) {
        const { 'auth.max_failed_logins': maxFailed, 'auth.lockout_minutes': lockoutMinutes } =
          await this.settingsService.getMany(['auth.max_failed_logins', 'auth.lockout_minutes']);

        await this.db.transaction(async (tx) => {
          const [fresh] = await tx.select().from(users).where(eq(users.id, user.id)).for('update');
          if (!fresh) {
            return;
          }
          const txNow = new Date();
          if (fresh.locked_until !== null && fresh.locked_until.getTime() > txNow.getTime()) {
            return;
          }

          const nextCount = fresh.failed_login_count + 1;
          if (nextCount >= maxFailed) {
            const lockedUntil = new Date(txNow.getTime() + lockoutMinutes * 60 * 1000);
            await tx
              .update(users)
              .set({
                failed_login_count: 0,
                locked_until: lockedUntil,
                updated_at: txNow,
                updated_by: null,
              })
              .where(eq(users.id, fresh.id));

            await this.auditService.write(tx, { userId: null, source: meta.source }, [
              {
                entity: 'auth',
                entity_id: String(fresh.id),
                field: 'LOCKED',
                old_value: null,
                new_value: toVnIso(lockedUntil),
              },
            ]);
            return;
          }

          await tx
            .update(users)
            .set({
              failed_login_count: nextCount,
              locked_until: null,
              updated_at: txNow,
              updated_by: null,
            })
            .where(eq(users.id, fresh.id));

          await this.auditService.write(tx, { userId: null, source: meta.source }, [
            {
              entity: 'auth',
              entity_id: String(fresh.id),
              field: 'LOGIN_FAIL',
              old_value: null,
              new_value: String(nextCount),
            },
          ]);
        });

        throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
      }

      if (user.locked) {
        throw new ApiError(401, 'ACCOUNT_DISABLED', 'Account is disabled');
      }

      const okOutcome = await this.db.transaction(async (tx) => {
        await setTransactionTimeout(tx, this.loginTiming?.txTimeoutMs ?? LOGIN_TX_TIMEOUT_MS);
        const [fresh] = await tx.select().from(users).where(eq(users.id, user.id)).for('update');
        if (!fresh || fresh.password_hash !== user.password_hash) {
          return { kind: 'invalid' as const };
        }
        const txNow = new Date();
        if (fresh.locked_until !== null && fresh.locked_until.getTime() > txNow.getTime()) {
          return { kind: 'locked' as const };
        }
        if (fresh.locked) {
          return { kind: 'disabled' as const };
        }

        if (meta.oldSessionToken !== undefined && meta.oldSessionToken.length > 0) {
          await this.sessionService.revokeByToken(meta.oldSessionToken, tx);
        }

        const [updatedUser] = await tx
          .update(users)
          .set({
            failed_login_count: 0,
            locked_until: null,
            last_login_at: txNow,
            updated_at: txNow,
            updated_by: fresh.id,
          })
          .where(eq(users.id, fresh.id))
          .returning();

        if (!updatedUser) {
          throw new Error('Failed to update user on login');
        }

        const session = await this.sessionService.create(
          fresh.id,
          meta.ip,
          meta.userAgent,
          meta.source,
          tx,
        );

        await this.auditService.write(tx, { userId: fresh.id, source: meta.source }, [
          {
            entity: 'auth',
            entity_id: String(fresh.id),
            field: 'LOGIN_OK',
            old_value: null,
            new_value: null,
          },
        ]);

        const meDto = await this.buildMeDto(updatedUser, session.csrfToken, tx);

        return {
          kind: 'ok' as const,
          user: meDto,
          token: session.token,
        };
      });

      if (okOutcome.kind === 'disabled') {
        throw new ApiError(401, 'ACCOUNT_DISABLED', 'Account is disabled');
      }
      if (okOutcome.kind === 'locked' || okOutcome.kind === 'invalid') {
        throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
      }

      return { user: okOutcome.user, token: okOutcome.token };
    }, this.loginTiming);
  }

  async logout(userId: number, sessionId: string, actor: AuditActor): Promise<void> {
    await this.db.transaction(async (tx) => {
      await this.sessionService.revokeById(sessionId, tx);
      await this.auditService.write(tx, actor, [
        {
          entity: 'auth',
          entity_id: String(userId),
          field: 'LOGOUT',
          old_value: null,
          new_value: null,
        },
      ]);
    });
  }

  async changePassword(
    userId: number,
    sessionId: string,
    input: ChangePasswordInput,
    actor: AuditActor,
  ): Promise<void> {
    const [user] = await this.db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!user) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }
    if (user.locked) {
      throw new ApiError(401, 'ACCOUNT_DISABLED', 'Account is disabled');
    }

    const nowCheck = new Date();
    if (user.locked_until !== null && user.locked_until.getTime() > nowCheck.getTime()) {
      throw new ApiError(401, 'ACCOUNT_LOCKED', 'Account is temporarily locked', {
        locked_until: user.locked_until,
      });
    }

    // 1. Pure policy check on new_password before Argon2 (independent of current_password)
    const policyReason = checkPasswordPolicy(input.new_password, user.username);
    if (policyReason !== null) {
      throw new ApiError(422, 'PASSWORD_POLICY', 'New password does not meet password policy', {
        reason: policyReason,
      });
    }

    // 2. Verify current_password outside the transaction; defer all dependent outcomes into FOR UPDATE tx
    const verifiedHash = user.password_hash;
    const ok = await verifyPassword(verifiedHash, input.current_password);

    // 3. Single FOR UPDATE transaction for all state checks, decisions, and writes
    const outcome = await this.db.transaction(async (tx) => {
      const [fresh] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
      if (!fresh) {
        return { kind: 'unauthenticated' as const };
      }

      const txNow = new Date();

      // (a) Disabled or temporarily locked -> ACCOUNT_DISABLED / ACCOUNT_LOCKED, write nothing
      if (fresh.locked) {
        return { kind: 'disabled' as const };
      }
      if (fresh.locked_until !== null && fresh.locked_until.getTime() > txNow.getTime()) {
        return { kind: 'locked' as const, lockedUntil: fresh.locked_until };
      }

      // (b) Calling session revoked or expired -> 401 UNAUTHENTICATED, write nothing
      const sessionActive = await this.sessionService.isActiveById(sessionId, fresh.id, tx);
      if (!sessionActive) {
        return { kind: 'unauthenticated' as const };
      }

      // (c) Password hash changed concurrently since step 2 -> CURRENT_PASSWORD_INVALID without incrementing counter
      if (fresh.password_hash !== verifiedHash) {
        return { kind: 'current_invalid' as const };
      }

      // (d) Wrong current_password -> increment counter or lock + revoke all sessions
      if (!ok) {
        const maxFailed = await this.settingsService.get('auth.max_failed_logins', tx);
        const lockoutMinutes = await this.settingsService.get('auth.lockout_minutes', tx);

        const nextCount = fresh.failed_login_count + 1;
        if (nextCount >= maxFailed) {
          const lockedUntil = new Date(txNow.getTime() + lockoutMinutes * 60 * 1000);
          await tx
            .update(users)
            .set({
              failed_login_count: 0,
              locked_until: lockedUntil,
              updated_at: txNow,
              updated_by: userId,
            })
            .where(eq(users.id, fresh.id));

          await this.sessionService.revokeAllForUser(fresh.id, undefined, tx);

          await this.auditService.write(tx, actor, [
            {
              entity: 'auth',
              entity_id: String(fresh.id),
              field: 'LOCKED',
              old_value: null,
              new_value: toVnIso(lockedUntil),
            },
          ]);
          return { kind: 'locked' as const, lockedUntil };
        }

        await tx
          .update(users)
          .set({
            failed_login_count: nextCount,
            locked_until: null,
            updated_at: txNow,
            updated_by: userId,
          })
          .where(eq(users.id, fresh.id));

        await this.auditService.write(tx, actor, [
          {
            entity: 'auth',
            entity_id: String(fresh.id),
            field: 'CURRENT_PASSWORD_INVALID',
            old_value: null,
            new_value: String(nextCount),
          },
        ]);

        return { kind: 'current_invalid' as const };
      }

      // (e) Correct current_password -> check PASSWORD_REUSED, then update hash, revoke other sessions, reset counter
      // Kiểm trùng và băm mật khẩu mới chỉ chạy ở đây, sau (a)–(c): mọi phản hồi và mọi lỗi
      // phụ thuộc vào việc current_password đúng đều xảy ra sau khi đã kiểm khóa, phiên và hash.
      const isReused =
        input.new_password.normalize('NFC') === input.current_password.normalize('NFC') ||
        (await verifyPassword(verifiedHash, input.new_password));
      if (isReused) {
        return { kind: 'reused' as const };
      }
      const newHash = await hashPassword(input.new_password);

      const [after] = await tx
        .update(users)
        .set({
          password_hash: newHash,
          must_change_password: false,
          failed_login_count: 0,
          locked_until: null,
          updated_at: txNow,
          updated_by: userId,
        })
        .where(eq(users.id, userId))
        .returning();

      if (!after) {
        throw new Error('Failed to update user password');
      }

      await this.sessionService.revokeAllForUser(userId, sessionId, tx);

      const diff = auditDiff('user', userId, { ...fresh }, { ...after });
      await this.auditService.write(tx, actor, diff);

      return { kind: 'ok' as const };
    });

    if (outcome.kind === 'unauthenticated') {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }
    if (outcome.kind === 'disabled') {
      throw new ApiError(401, 'ACCOUNT_DISABLED', 'Account is disabled');
    }
    if (outcome.kind === 'locked') {
      throw new ApiError(401, 'ACCOUNT_LOCKED', 'Account is temporarily locked', {
        locked_until: outcome.lockedUntil,
      });
    }
    if (outcome.kind === 'current_invalid') {
      throw new ApiError(422, 'CURRENT_PASSWORD_INVALID', 'Current password is incorrect');
    }
    if (outcome.kind === 'reused') {
      throw new ApiError(
        422,
        'PASSWORD_REUSED',
        'New password must be different from current password',
      );
    }
  }

  async getMe(userId: number, csrfToken: string): Promise<MeDto> {
    const [user] = await this.db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!user || user.locked) {
      throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
    }
    return this.buildMeDto(user, csrfToken);
  }

  async updateMe(
    userId: number,
    csrfToken: string,
    input: UpdateMeInput,
    actor: AuditActor,
  ): Promise<MeDto> {
    const fullName = input.full_name.normalize('NFC');
    const email = input.email !== null ? input.email.normalize('NFC') : null;
    const phone = input.phone !== null ? input.phone.normalize('NFC') : null;

    return this.db.transaction(async (tx) => {
      const [before] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
      if (!before || before.locked) {
        throw new ApiError(401, 'UNAUTHENTICATED', 'Authentication required');
      }

      const isUnchanged =
        before.full_name === fullName &&
        before.email === email &&
        before.phone === phone &&
        before.locale === input.locale;

      if (isUnchanged) {
        return this.buildMeDto(before, csrfToken, tx);
      }

      const now = new Date();
      const [after] = await tx
        .update(users)
        .set({
          full_name: fullName,
          email,
          phone,
          locale: input.locale,
          version: before.version + 1,
          updated_at: now,
          updated_by: userId,
        })
        .where(eq(users.id, userId))
        .returning();

      if (!after) {
        throw new Error('Failed to update user profile');
      }

      const diff = auditDiff('user', userId, { ...before }, { ...after });
      await this.auditService.write(tx, actor, diff);

      return this.buildMeDto(after, csrfToken, tx);
    });
  }
}
