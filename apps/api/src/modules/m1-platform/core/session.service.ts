import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, lt, ne, or } from 'drizzle-orm';
import type { AuthSessionContext, ClientType } from '../../../common/request-context.js';
import type { Db } from '../../../db/client.js';
import { DB } from '../../../db/db.module.js';
import { userSessions, users } from '../schema.js';
import { SettingsService } from './settings.service.js';

export const SESSION_COOKIE_NAME = 'vpm_session';

const SESSION_TOKEN_BYTES = 32;
const CSRF_TOKEN_BYTES = 32;
const MAX_TOKEN_LENGTH = 256;
const MAX_USER_AGENT_LENGTH = 512;
const LAST_SEEN_UPDATE_THRESHOLD_MS = 60 * 1000;

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

interface SessionTimingRow {
  created_at: Date;
  last_seen_at: Date;
  expires_at: Date;
}

export function isSessionWithinLimits(
  session: SessionTimingRow,
  limits: { idleMinutes: number; absoluteHours: number },
  nowMs: number,
): boolean {
  const absoluteDeadlineMs = Math.min(
    session.expires_at.getTime(),
    session.created_at.getTime() + limits.absoluteHours * 60 * 60 * 1000,
  );
  if (nowMs > absoluteDeadlineMs) {
    return false;
  }

  const idleDeadlineMs = session.last_seen_at.getTime() + limits.idleMinutes * 60 * 1000;
  return nowMs <= idleDeadlineMs;
}

@Injectable()
export class SessionService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly settingsService: SettingsService,
  ) {}

  async create(
    userId: number,
    ip: string | null,
    userAgent: string | null,
    clientType: ClientType,
    tx: Db = this.db,
  ): Promise<{ token: string; csrfToken: string; sessionId: string }> {
    const token = randomBytes(SESSION_TOKEN_BYTES).toString('base64url');
    const tokenHash = hashSessionToken(token);
    const csrfToken = randomBytes(CSRF_TOKEN_BYTES).toString('base64url');
    const absoluteHours = await this.settingsService.get('auth.session_absolute_hours', tx);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + absoluteHours * 60 * 60 * 1000);
    const sessionId = randomUUID();
    const safeUserAgent =
      userAgent !== null && userAgent.length > MAX_USER_AGENT_LENGTH
        ? userAgent.slice(0, MAX_USER_AGENT_LENGTH)
        : userAgent;

    await tx.insert(userSessions).values({
      id: sessionId,
      token_hash: tokenHash,
      csrf_token: csrfToken,
      user_id: userId,
      client_type: clientType,
      created_at: now,
      last_seen_at: now,
      expires_at: expiresAt,
      revoked_at: null,
      ip,
      user_agent: safeUserAgent,
    });

    return { token, csrfToken, sessionId };
  }

  async validate(
    token: string,
    opts?: { touch?: boolean },
  ): Promise<AuthSessionContext | null> {
    if (!token || token.length > MAX_TOKEN_LENGTH) {
      return null;
    }

    const tokenHash = hashSessionToken(token);
    const [row] = await this.db
      .select({
        id: userSessions.id,
        user_id: userSessions.user_id,
        csrf_token: userSessions.csrf_token,
        client_type: userSessions.client_type,
        created_at: userSessions.created_at,
        last_seen_at: userSessions.last_seen_at,
        expires_at: userSessions.expires_at,
        user_locked: users.locked,
        must_change_password: users.must_change_password,
      })
      .from(userSessions)
      .innerJoin(users, eq(userSessions.user_id, users.id))
      .where(and(eq(userSessions.token_hash, tokenHash), isNull(userSessions.revoked_at)))
      .limit(1);

    if (!row || row.user_locked) {
      return null;
    }

    const clientType = row.client_type;
    if (clientType !== 'WEB' && clientType !== 'APP') {
      return null;
    }

    const [idleMinutes, absoluteHours] = await Promise.all([
      this.settingsService.get('auth.session_idle_minutes'),
      this.settingsService.get('auth.session_absolute_hours'),
    ]);

    const now = new Date();
    const nowMs = now.getTime();
    if (!isSessionWithinLimits(row, { idleMinutes, absoluteHours }, nowMs)) {
      return null;
    }

    if (
      opts?.touch !== false &&
      nowMs - row.last_seen_at.getTime() > LAST_SEEN_UPDATE_THRESHOLD_MS
    ) {
      // Không gia hạn phiên đã hết hạn trong lúc chờ khóa. Nhả khóa phiên trước khi vào controller.
      const active = await this.db.transaction(async (tx) => {
        if (!(await this.isActiveById(row.id, row.user_id, tx))) {
          return false;
        }
        const refreshedAt = new Date();
        const staleBefore = new Date(refreshedAt.getTime() - LAST_SEEN_UPDATE_THRESHOLD_MS);
        await tx
          .update(userSessions)
          .set({ last_seen_at: refreshedAt })
          .where(and(eq(userSessions.id, row.id), lt(userSessions.last_seen_at, staleBefore)));
        return true;
      });
      if (!active) {
        return null;
      }
    }

    return {
      sessionId: row.id,
      userId: row.user_id,
      csrfToken: row.csrf_token,
      mustChangePassword: row.must_change_password,
      clientType,
    };
  }

  async isActiveById(
    sessionId: string,
    userId: number,
    tx: Db = this.db,
    revokeForUserId?: number,
  ): Promise<boolean> {
    // Lock the exact revokeAllForUser set together with the caller, including self-reset.
    // A concurrent logout can hold any of these rows until after the caller's deadline.
    const rows = await tx
      .select({
        id: userSessions.id,
        user_id: userSessions.user_id,
        created_at: userSessions.created_at,
        last_seen_at: userSessions.last_seen_at,
        expires_at: userSessions.expires_at,
        revoked_at: userSessions.revoked_at,
      })
      .from(userSessions)
      .where(
        or(
          and(eq(userSessions.id, sessionId), eq(userSessions.user_id, userId)),
          revokeForUserId === undefined
            ? undefined
            : and(eq(userSessions.user_id, revokeForUserId), isNull(userSessions.revoked_at)),
        ),
      )
      .orderBy(asc(userSessions.id))
      .for('update');

    const row = rows.find((session) => session.id === sessionId && session.user_id === userId);
    if (!row || row.revoked_at !== null) {
      return false;
    }

    const idleMinutes = await this.settingsService.get('auth.session_idle_minutes', tx);
    const absoluteHours = await this.settingsService.get('auth.session_absolute_hours', tx);

    // Đọc giờ SAU khi đã khóa dòng phiên và đọc cấu hình: phiên hết hạn trong lúc chờ khóa phải bị từ chối.
    return isSessionWithinLimits(row, { idleMinutes, absoluteHours }, Date.now());
  }

  /**
   * Read-only session liveness check (no row locks, safe inside `repeatable read` / `read only` tx).
   * Matches `isActiveById` plus `user.locked`.
   */
  async isLiveById(sessionId: string, userId: number, tx: Db): Promise<boolean> {
    const [row] = await tx
      .select({
        created_at: userSessions.created_at,
        last_seen_at: userSessions.last_seen_at,
        expires_at: userSessions.expires_at,
        revoked_at: userSessions.revoked_at,
        user_locked: users.locked,
      })
      .from(userSessions)
      .innerJoin(users, eq(userSessions.user_id, users.id))
      .where(and(eq(userSessions.id, sessionId), eq(userSessions.user_id, userId)))
      .limit(1);

    if (!row || row.revoked_at !== null || row.user_locked) {
      return false;
    }

    const idleMinutes = await this.settingsService.get('auth.session_idle_minutes', tx);
    const absoluteHours = await this.settingsService.get('auth.session_absolute_hours', tx);
    return isSessionWithinLimits(row, { idleMinutes, absoluteHours }, Date.now());
  }

  async revokeById(sessionId: string, tx: Db = this.db): Promise<void> {
    await tx
      .update(userSessions)
      .set({ revoked_at: new Date() })
      .where(and(eq(userSessions.id, sessionId), isNull(userSessions.revoked_at)));
  }

  async revokeByToken(token: string, tx: Db = this.db): Promise<void> {
    if (!token || token.length > MAX_TOKEN_LENGTH) {
      return;
    }
    const tokenHash = hashSessionToken(token);
    await tx
      .update(userSessions)
      .set({ revoked_at: new Date() })
      .where(and(eq(userSessions.token_hash, tokenHash), isNull(userSessions.revoked_at)));
  }

  async revokeAllForUser(
    userId: number,
    exceptSessionId?: string,
    tx: Db = this.db,
  ): Promise<void> {
    const condition =
      exceptSessionId !== undefined
        ? and(
            eq(userSessions.user_id, userId),
            isNull(userSessions.revoked_at),
            ne(userSessions.id, exceptSessionId),
          )
        : and(eq(userSessions.user_id, userId), isNull(userSessions.revoked_at));

    await tx.update(userSessions).set({ revoked_at: new Date() }).where(condition);
  }
}
