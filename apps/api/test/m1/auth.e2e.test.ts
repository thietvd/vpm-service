import { createHash } from 'node:crypto';
import { Controller, Get } from '@nestjs/common';
import { asc, eq, gt, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { AppLogger } from '../../src/common/mask-pii.js';
import { Public } from '../../src/modules/m1-platform/core/auth.guard.js';
import * as passwordModule from '../../src/modules/m1-platform/core/password.js';
import { SettingsService } from '../../src/modules/m1-platform/core/settings.service.js';
import { auditLog, userSessions, users } from '../../src/modules/m1-platform/schema.js';
import {
  expectSafeErrorCode,
  expectUnifiedInvalidCredentials,
} from '../helpers/auth-assertions.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import {
  extractSessionCookie,
  insertTestUser,
  parseCookieAttributes,
} from '../helpers/test-user.js';
import { awaitSensitiveRequest } from '../helpers/writer-verification.js';

@Public()
@Controller('test-log-probe')
class TestLogProbeController {
  @Get('boom')
  boom(): never {
    throw new Error('IntentionalLogProbe500_Sentinel');
  }
}

describe('M1 Auth, Session, CSRF and Password (e2e)', { timeout: 15_000 }, () => {
  let testApp: TestApp;
  const capturedLogs: string[] = [];

  beforeAll(async () => {
    const logger = new AppLogger('AuthE2ETest', {
      write: (line) => {
        capturedLogs.push(line);
      },
    });
    testApp = await createTestApp({
      controllers: [TestLogProbeController],
      logger,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('pre-warms dummy password hash at startup so unknown-username login calls verifyPassword once and never calls hashPassword', async () => {
    const verifySpy = vi.spyOn(passwordModule, 'verifyPassword');
    const hashSpy = vi.spyOn(passwordModule, 'hashPassword');
    const dummySpy = vi.spyOn(passwordModule, 'getDummyPasswordHash');

    const res = await awaitSensitiveRequest(
      'POST /auth/login unknown startup user',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: 'never.existed.startup.check', password: 'SomePassword#2026' }),
    );

    expectUnifiedInvalidCredentials(res);
    expect(verifySpy.mock.calls.length).toBe(1);
    expect(hashSpy.mock.calls.length).toBe(0);
    expect(dummySpy.mock.calls.length).toBe(0);
  });

  it('logs in with valid credentials, sets secure session cookie, stores SHA-256 token_hash, records LOGIN_OK audit, and revokes old cookie on re-login', async () => {
    const user = await insertTestUser(testApp.db, {
      username: 'login.ok',
      password: 'CorrectHorseBattery#1',
      full_name: 'Trần Văn Hợp Lệ',
      email: 'hop.le@example.com',
      phone: '0900000111',
    });

    const res = await awaitSensitiveRequest(
      'POST /auth/login valid credentials',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('User-Agent', 'VPM-TestAgent/1.0')
        .send({ username: '  LOGIN.OK  ', password: user.password }),
    );

    expect(res.status).toBe(200);
    expectSafe(
      res.headers['cache-control'] === 'no-store',
      'response must be sent with Cache-Control: no-store',
    );
    const cookie1 = extractSessionCookie(res.headers['set-cookie']);
    const cookie1Attrs = parseCookieAttributes(cookie1.rawHeader);
    expectSafe(cookie1Attrs.includes('HttpOnly'), 'session cookie must be HttpOnly');
    expect(cookie1Attrs.some((a) => a.toLowerCase() === 'samesite=strict')).toBe(true);
    expectSafe(
      cookie1Attrs.find((a) => a.toLowerCase().startsWith('path=')) === 'Path=/api',
      'session cookie must be limited to Path=/api',
    );
    expect(cookie1Attrs.some((a) => a.toLowerCase() === 'secure')).toBe(false);
    expect(cookie1.token.length).toBeGreaterThanOrEqual(40);

    const loginBody = res.body as { user: Record<string, unknown> & { csrf_token: string } };
    expectSafe(
      Object.keys(loginBody).join(',') === 'user',
      'login body must hold only the user object',
    );
    const { csrf_token: csrf1, ...userWithoutCsrf } = loginBody.user;
    expect(typeof csrf1 === 'string' && csrf1.length >= 32).toBe(true);
    const expectedUserKeys = [
      'email',
      'full_name',
      'id',
      'locale',
      'must_change_password',
      'permissions',
      'phone',
      'roles',
      'stations',
      'team_id',
      'username',
    ];
    expectSafe(
      Object.keys(userWithoutCsrf).sort().join(',') === expectedUserKeys.join(','),
      'login user must hold exactly the expected fields',
    );
    expect('password_hash' in loginBody.user).toBe(false);
    const stationsObj = userWithoutCsrf['stations'] as Record<string, unknown> | null;
    const matchesExpectedUser =
      userWithoutCsrf['id'] === user.id &&
      userWithoutCsrf['username'] === 'login.ok' &&
      userWithoutCsrf['full_name'] === 'Trần Văn Hợp Lệ' &&
      userWithoutCsrf['email'] === 'hop.le@example.com' &&
      userWithoutCsrf['phone'] === '0900000111' &&
      userWithoutCsrf['locale'] === 'vi' &&
      userWithoutCsrf['must_change_password'] === false &&
      Array.isArray(userWithoutCsrf['roles']) &&
      userWithoutCsrf['roles'].length === 0 &&
      Array.isArray(userWithoutCsrf['permissions']) &&
      userWithoutCsrf['permissions'].length === 0 &&
      typeof stationsObj === 'object' &&
      stationsObj !== null &&
      Object.keys(stationsObj).sort().join(',') === 'all,ids' &&
      stationsObj['all'] === false &&
      Array.isArray(stationsObj['ids']) &&
      stationsObj['ids'].length === 0 &&
      userWithoutCsrf['team_id'] === null;
    expect(matchesExpectedUser).toBe(true);

    const [updatedUser] = await testApp.db.select().from(users).where(eq(users.id, user.id));
    expect(updatedUser?.last_login_at).toBeInstanceOf(Date);

    const expectedTokenHash = createHash('sha256').update(cookie1.token, 'utf8').digest('hex');
    const sessions = await testApp.db
      .select()
      .from(userSessions)
      .where(eq(userSessions.user_id, user.id))
      .orderBy(asc(userSessions.created_at));
    expect(sessions.length).toBe(1);
    expect(sessions[0]?.token_hash === expectedTokenHash).toBe(true);
    expect(sessions[0]?.token_hash !== cookie1.token).toBe(true);
    expect(sessions[0]?.csrf_token === csrf1).toBe(true);
    expectSafe(
      Object.is(sessions[0]?.user_agent, 'VPM-TestAgent/1.0'),
      'sessions[0].user_agent must match the expected value (value withheld)',
    );
    expect(sessions[0]?.revoked_at).toBeNull();

    const audits = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity_id, String(user.id)))
      .orderBy(asc(auditLog.id));
    expect(audits.length).toBe(1);
    const loginAudit = audits[0];
    expect(
      loginAudit?.entity === 'auth' &&
        loginAudit.entity_id === String(user.id) &&
        loginAudit.field === 'LOGIN_OK' &&
        loginAudit.old_value === null &&
        loginAudit.new_value === null &&
        loginAudit.user_id === user.id &&
        loginAudit.source === 'WEB',
    ).toBe(true);

    // Re-login while browser still sends old cookie -> 200 and old session is revoked
    const reloginRes = await awaitSensitiveRequest(
      'POST /auth/login re-login with old cookie',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('Cookie', cookie1.cookiePair)
        .set('X-VPM-Client', 'app')
        .send({ username: 'login.ok', password: user.password }),
    );
    expect(reloginRes.status).toBe(200);
    const cookie2 = extractSessionCookie(reloginRes.headers['set-cookie']);
    expect(cookie2.token !== cookie1.token).toBe(true);

    const oldMeRes = await request(testApp.app.getHttpServer())
      .get('/api/v1/me')
      .set('Cookie', cookie1.cookiePair);
    expect(oldMeRes.status).toBe(401);
    expectSafeErrorCode(oldMeRes.body, 'UNAUTHENTICATED');

    const newMeRes = await request(testApp.app.getHttpServer())
      .get('/api/v1/me')
      .set('Cookie', cookie2.cookiePair);
    expect(newMeRes.status).toBe(200);
    expectSafe(
      newMeRes.headers['cache-control'] === 'no-store',
      'response must be sent with Cache-Control: no-store',
    );
    expectSafe(
      oldMeRes.headers['cache-control'] === 'no-store',
      'response must be sent with Cache-Control: no-store',
    );
  });

  it('sets Secure cookie attribute when COOKIE_SECURE=true', async () => {
    const secureApp = await createTestApp({ env: { COOKIE_SECURE: 'true' } });
    try {
      const u = await insertTestUser(secureApp.db, {
        username: 'secure.cookie',
        password: 'SecureCookiePassword#1',
      });
      const res = await awaitSensitiveRequest(
        'POST /auth/login COOKIE_SECURE=true',
        request(secureApp.app.getHttpServer())
          .post('/api/v1/auth/login')
          .send({ username: u.username, password: u.password }),
      );
      expect(res.status).toBe(200);
      const cookie = extractSessionCookie(res.headers['set-cookie']);
      const attrs = parseCookieAttributes(cookie.rawHeader);
      expectSafe(attrs.includes('Secure'), 'session cookie must be Secure');
      expectSafe(attrs.includes('HttpOnly'), 'session cookie must be HttpOnly');
      expectSafe(
        attrs.find((a) => a.toLowerCase().startsWith('path=')) === 'Path=/api',
        'session cookie must be limited to Path=/api',
      );
      expect(attrs.some((a) => a.toLowerCase() === 'samesite=strict')).toBe(true);
    } finally {
      await secureApp.close();
    }
  });

  it('rejects unknown username and wrong password with 401 INVALID_CREDENTIALS without leaking secrets to logs, responses or audit_log', async () => {
    const user = await insertTestUser(testApp.db, {
      username: 'wrong.pw.user',
      password: 'ValidSentinelPassword#77',
    });

    const auditsBefore = await testApp.db.select().from(auditLog).orderBy(asc(auditLog.id));
    const unknownUsername = 'ghost_unknown_sentinel_8899';
    const wrongPassword1 = 'GhostWrongPw_Sentinel_1122!';
    const wrongPassword2 = 'ExistingWrongPw_Sentinel_3344!';

    const unknownRes = await awaitSensitiveRequest(
      'POST /auth/login unknown username',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: unknownUsername, password: wrongPassword1 }),
    );
    expectUnifiedInvalidCredentials(unknownRes);

    const auditsAfterUnknown = await testApp.db.select().from(auditLog).orderBy(asc(auditLog.id));
    expect(auditsAfterUnknown.length).toBe(auditsBefore.length);

    const wrongRes = await awaitSensitiveRequest(
      'POST /auth/login wrong password',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: wrongPassword2 }),
    );
    expectUnifiedInvalidCredentials(wrongRes);

    const [afterWrongUser] = await testApp.db.select().from(users).where(eq(users.id, user.id));
    expect(afterWrongUser?.failed_login_count).toBe(1);

    const failAudits = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity_id, String(user.id)))
      .orderBy(asc(auditLog.id));
    expect(
      failAudits.some(
        (r) =>
          r.entity === 'auth' &&
          r.entity_id === String(user.id) &&
          r.field === 'LOGIN_FAIL' &&
          r.new_value === '1',
      ),
    ).toBe(true);

    // Malformed validation request containing secret password must not echo password either
    const invalidBodySecret = 'InvalidBodyPw_Sentinel_5566!';
    const badBodyRes = await awaitSensitiveRequest(
      'POST /auth/login extra_field validation',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: invalidBodySecret, extra_field: 'x' }),
    );
    expect(badBodyRes.status).toBe(400);
    expect((badBodyRes.body as { code?: unknown } | null)?.code === 'VALIDATION_FAILED').toBe(true);

    // Oversized password failing Zod max(1024) must not echo password value either
    const oversizedPwPrefix = 'OversizedPw_Sentinel_7788_';
    const oversizedRes = await awaitSensitiveRequest(
      'POST /auth/login oversized password validation',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: `${oversizedPwPrefix}${'a'.repeat(1050)}` }),
    );
    expect(oversizedRes.status).toBe(400);
    expect((oversizedRes.body as { code?: unknown } | null)?.code === 'VALIDATION_FAILED').toBe(
      true,
    );

    // Invalid session token must not leak into error body, logs, or audit_log
    const badSessionToken = 'BadSessionToken_Sentinel_9900!';
    const badCookieRes = await request(testApp.app.getHttpServer())
      .get('/api/v1/me')
      .set('Cookie', `vpm_session=${badSessionToken}`);
    expect(badCookieRes.status).toBe(401);
    expect((badCookieRes.body as { code?: unknown } | null)?.code === 'UNAUTHENTICATED').toBe(true);

    // Positive control: intentional 500 proves capturedLogs actually records server error logs
    const boomLogStart = capturedLogs.length;
    const boomRes = await request(testApp.app.getHttpServer()).get('/api/v1/test-log-probe/boom');
    expect(boomRes.status).toBe(500);
    const boomBody = boomRes.body as Record<string, unknown> | null;
    expect(
      boomBody !== null &&
        typeof boomBody === 'object' &&
        Object.keys(boomBody).length === 2 &&
        boomBody['code'] === 'INTERNAL_ERROR' &&
        boomBody['message'] === 'Internal server error',
    ).toBe(true);
    expect(
      capturedLogs.slice(boomLogStart).join('\n').includes('IntentionalLogProbe500_Sentinel'),
    ).toBe(true);

    const allAudits = await testApp.db.select().from(auditLog).orderBy(asc(auditLog.id));
    const haystack = [
      JSON.stringify(unknownRes.body),
      JSON.stringify(wrongRes.body),
      JSON.stringify(badBodyRes.body),
      JSON.stringify(oversizedRes.body),
      JSON.stringify(badCookieRes.body),
      JSON.stringify(allAudits),
      capturedLogs.join('\n'),
    ].join('\n');

    expect(haystack.includes(unknownUsername)).toBe(false);
    expect(haystack.includes(wrongPassword1)).toBe(false);
    expect(haystack.includes(wrongPassword2)).toBe(false);
    expect(haystack.includes(invalidBodySecret)).toBe(false);
    expect(haystack.includes(oversizedPwPrefix)).toBe(false);
    expect(haystack.includes(badSessionToken)).toBe(false);
    expect(haystack.includes('ValidSentinelPassword#77')).toBe(false);
  });

  it('resets failed_login_count after 3 failures + 1 success, locks for 15m on 5th failure with unified INVALID_CREDENTIALS response (no details/locked_until), does not increment or create session while locked, and unlocks after 15m', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-13T01:00:00.000Z')); // 2026-12-13T08:00:00+07:00

    const user = await insertTestUser(testApp.db, {
      username: 'lockout.user',
      password: 'LockoutValidPassword#1',
    });

    const unknownRes = await awaitSensitiveRequest(
      'Login unknown user baseline',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: 'lockout.nonexistent.user', password: 'AnyPassword#123' }),
    );
    expectUnifiedInvalidCredentials(unknownRes);

    // 3 wrong attempts -> failed_login_count = 3, then right password -> 200 and reset to 0
    for (let i = 1; i <= 3; i += 1) {
      const r = await awaitSensitiveRequest(
        `Login wrong attempt ${i}`,
        request(testApp.app.getHttpServer())
          .post('/api/v1/auth/login')
          .send({ username: user.username, password: `WrongAttempt#${i}` }),
      );
      expectUnifiedInvalidCredentials(r);
    }
    const [after3] = await testApp.db.select().from(users).where(eq(users.id, user.id));
    expect(after3?.failed_login_count).toBe(3);

    const okAfter3 = await awaitSensitiveRequest(
      'Login right password after 3 fails',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: user.password }),
    );
    expect(okAfter3.status).toBe(200);
    const [afterReset] = await testApp.db.select().from(users).where(eq(users.id, user.id));
    expect(afterReset?.failed_login_count).toBe(0);

    // 5 consecutive wrong attempts -> 1..5 all return unified 401 INVALID_CREDENTIALS (no details)
    for (let i = 1; i <= 4; i += 1) {
      const r = await awaitSensitiveRequest(
        `Login consecutive wrong ${i}`,
        request(testApp.app.getHttpServer())
          .post('/api/v1/auth/login')
          .send({ username: user.username, password: `ConsecutiveWrong#${i}` }),
      );
      expectUnifiedInvalidCredentials(r);
    }

    const fifthRes = await awaitSensitiveRequest(
      'Login 5th consecutive wrong',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: 'ConsecutiveWrong#5' }),
    );
    expectUnifiedInvalidCredentials(fifthRes);

    const [lockedRow] = await testApp.db.select().from(users).where(eq(users.id, user.id));
    expect(lockedRow?.failed_login_count).toBe(0);
    expect(lockedRow?.locked_until?.toISOString()).toBe('2026-12-13T01:15:00.000Z');

    const lockAudits = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity_id, String(user.id)))
      .orderBy(asc(auditLog.id));
    const lockedAudit = lockAudits.find((a) => a.field === 'LOCKED');
    expect(
      lockedAudit?.entity === 'auth' &&
        lockedAudit.entity_id === String(user.id) &&
        lockedAudit.field === 'LOCKED',
    ).toBe(true);

    const sessionsBeforeLockedAttempt = await testApp.db
      .select({ id: userSessions.id })
      .from(userSessions)
      .where(eq(userSessions.user_id, user.id));

    // 6th attempt with RIGHT password while still locked -> identical 401 INVALID_CREDENTIALS, no details, no new session
    const rightWhileLocked = await awaitSensitiveRequest(
      'Login right password while locked',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: user.password }),
    );
    expectUnifiedInvalidCredentials(rightWhileLocked);

    const sessionsAfterLockedAttempt = await testApp.db
      .select({ id: userSessions.id })
      .from(userSessions)
      .where(eq(userSessions.user_id, user.id));
    expect(sessionsAfterLockedAttempt.length).toBe(sessionsBeforeLockedAttempt.length);

    // Wrong password while temporarily locked -> identical 401 INVALID_CREDENTIALS, no details, and failed_login_count stays 0
    const wrongWhileLocked = await awaitSensitiveRequest(
      'Login wrong password while locked',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: 'AnotherWrongWhileLocked!' }),
    );
    expectUnifiedInvalidCredentials(wrongWhileLocked);
    const [afterWrongLocked] = await testApp.db.select().from(users).where(eq(users.id, user.id));
    expect(afterWrongLocked?.failed_login_count).toBe(0);

    // Advance past 15 minutes -> login succeeds, counter = 0, locked_until = null
    vi.setSystemTime(new Date('2026-12-13T01:15:01.000Z'));
    const unlockedRes = await awaitSensitiveRequest(
      'Login right password after unlock',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: user.password }),
    );
    expect(unlockedRes.status).toBe(200);

    const [unlockedRow] = await testApp.db.select().from(users).where(eq(users.id, user.id));
    expect(unlockedRow?.failed_login_count).toBe(0);
    expectSafe(
      Object.is(unlockedRow?.locked_until, null),
      'unlockedRow.locked_until must match the expected value (value withheld)',
    );
  });

  it('returns 401 INVALID_CREDENTIALS for wrong password on locked=true user and 401 ACCOUNT_DISABLED only after right password', async () => {
    const disabledUser = await insertTestUser(testApp.db, {
      username: 'disabled.user',
      password: 'DisabledUserPass#123',
      locked: true,
    });

    const wrongRes = await awaitSensitiveRequest(
      'POST /auth/login disabled user wrong password',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: disabledUser.username, password: 'WrongDisabledUserPass!' }),
    );
    expectUnifiedInvalidCredentials(wrongRes);

    const rightRes = await awaitSensitiveRequest(
      'POST /auth/login disabled user right password',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: disabledUser.username, password: disabledUser.password }),
    );
    expect(rightRes.status).toBe(401);
    expectSafeErrorCode(rightRes.body, 'ACCOUNT_DISABLED');
  });

  it('rejects active session with 401 UNAUTHENTICATED immediately when user becomes locked=true', async () => {
    const user = await insertTestUser(testApp.db, {
      username: 'later.locked',
      password: 'LaterLockedPassword#1',
    });
    const loginRes = await awaitSensitiveRequest(
      'POST /auth/login',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: user.password }),
    );
    expect(loginRes.status).toBe(200);
    const cookie = extractSessionCookie(loginRes.headers['set-cookie']);

    await testApp.db.update(users).set({ locked: true }).where(eq(users.id, user.id));

    const meRes = await request(testApp.app.getHttpServer())
      .get('/api/v1/me')
      .set('Cookie', cookie.cookiePair);
    expect(meRes.status).toBe(401);
    expectSafeErrorCode(meRes.body, 'UNAUTHENTICATED');
  });

  it('allows login with NFD password when password was stored from NFC form', async () => {
    const nfcPw = 'MậtKhẩuTiếngViệt#2026'.normalize('NFC');
    const nfdPw = 'MậtKhẩuTiếngViệt#2026'.normalize('NFD');
    const formsDiffer = nfcPw !== nfdPw;
    expect(formsDiffer).toBe(true);

    const user = await insertTestUser(testApp.db, {
      username: 'unicode.user',
      password: nfcPw,
    });

    const res = await awaitSensitiveRequest(
      'POST /auth/login unicode NFD password',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: nfdPw }),
    );
    expect(res.status).toBe(200);
  });

  it('enforces LOGIN_RATE_LIMIT_PER_MIN=10 per IP and separates IPs via X-Forwarded-For when TRUST_PROXY=1', async () => {
    const rateApp = await createTestApp({
      env: { LOGIN_RATE_LIMIT_PER_MIN: '10', TRUST_PROXY: '1' },
    });
    try {
      const user = await insertTestUser(rateApp.db, {
        username: 'ratelimit.user',
        password: 'RateLimitPassword#1',
      });

      for (let i = 1; i <= 10; i += 1) {
        const res = await awaitSensitiveRequest(
          'POST /auth/login rate limit attempt',
          request(rateApp.app.getHttpServer())
            .post('/api/v1/auth/login')
            .set('X-Forwarded-For', '198.51.100.10')
            .send({ username: 'nonexistent.rate', password: 'WrongPassword#123' }),
        );
        expectUnifiedInvalidCredentials(res);
      }

      const eleventhRes = await awaitSensitiveRequest(
        'POST /auth/login rate limit 11th attempt',
        request(rateApp.app.getHttpServer())
          .post('/api/v1/auth/login')
          .set('X-Forwarded-For', '198.51.100.10')
          .send({ username: user.username, password: user.password }),
      );
      expect(eleventhRes.status).toBe(429);
      expectSafeErrorCode(eleventhRes.body, 'RATE_LIMITED');

      // Different client IP behind proxy is tracked independently and stored in user_session.ip
      const secondIpRes = await awaitSensitiveRequest(
        'POST /auth/login second forwarded IP',
        request(rateApp.app.getHttpServer())
          .post('/api/v1/auth/login')
          .set('X-Forwarded-For', '198.51.100.20')
          .send({ username: user.username, password: user.password }),
      );
      expect(secondIpRes.status).toBe(200);

      const [savedSession] = await rateApp.db
        .select()
        .from(userSessions)
        .where(eq(userSessions.user_id, user.id));
      expectSafe(
        Object.is(savedSession?.ip, '198.51.100.20'),
        'savedSession.ip must match the expected value (value withheld)',
      );
    } finally {
      await rateApp.close();
    }
  });

  it('ignores spoofed X-Forwarded-For headers when TRUST_PROXY is not enabled and rate-limits the 11th request', async () => {
    const noProxyApp = await createTestApp({
      env: { LOGIN_RATE_LIMIT_PER_MIN: '10' },
    });
    try {
      for (let i = 1; i <= 10; i += 1) {
        const res = await awaitSensitiveRequest(
          'POST /auth/login spoofed X-Forwarded-For attempt',
          request(noProxyApp.app.getHttpServer())
            .post('/api/v1/auth/login')
            .set('X-Forwarded-For', `203.0.113.${i}`)
            .send({ username: 'spoof.test', password: 'WrongPassword#123' }),
        );
        expectUnifiedInvalidCredentials(res);
      }

      const eleventhRes = await awaitSensitiveRequest(
        'POST /auth/login spoofed X-Forwarded-For 11th attempt',
        request(noProxyApp.app.getHttpServer())
          .post('/api/v1/auth/login')
          .set('X-Forwarded-For', '203.0.113.11')
          .send({ username: 'spoof.test', password: 'WrongPassword#123' }),
      );
      expect(eleventhRes.status).toBe(429);
      expectSafeErrorCode(eleventhRes.body, 'RATE_LIMITED');
    } finally {
      await noProxyApp.close();
    }
  });

  it('enforces CSRF Origin check (even on @Public login) and X-CSRF-Token check in K4 order without leaking tokens', async () => {
    // Also verify default testApp (without APP_ORIGIN set) rejects cross-origin POST /auth/login
    const defaultEvilOrigin = await awaitSensitiveRequest(
      'POST /auth/login default evil origin',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('Origin', 'https://evil.example.com')
        .send({ username: 'any', password: 'AnyPassword#123' }),
    );
    expect(defaultEvilOrigin.status).toBe(403);
    expectSafeErrorCode(defaultEvilOrigin.body, 'CSRF_INVALID');

    const originApp = await createTestApp({
      env: { APP_ORIGIN: 'https://vpm.example.com' },
    });
    try {
      const user = await insertTestUser(originApp.db, {
        username: 'csrf.user',
        password: 'CsrfUserPassword#1',
      });

      // K4 (1): POST /auth/login with evil Origin -> 403 CSRF_INVALID
      const evilLoginRes = await awaitSensitiveRequest(
        'POST /auth/login evil Origin',
        request(originApp.app.getHttpServer())
          .post('/api/v1/auth/login')
          .set('Origin', 'https://evil.example.com')
          .send({ username: user.username, password: user.password }),
      );
      expect(evilLoginRes.status).toBe(403);
      expectSafeErrorCode(evilLoginRes.body, 'CSRF_INVALID');

      // Matching APP_ORIGIN succeeds
      const okLoginRes = await awaitSensitiveRequest(
        'POST /auth/login matching APP_ORIGIN',
        request(originApp.app.getHttpServer())
          .post('/api/v1/auth/login')
          .set('Origin', 'https://vpm.example.com')
          .send({ username: user.username, password: user.password }),
      );
      expect(okLoginRes.status).toBe(200);

      const cookie = extractSessionCookie(okLoginRes.headers['set-cookie']);
      const csrfToken = (okLoginRes.body as { user: { csrf_token: string } }).user.csrf_token;

      // K4 (1) before (2) even on protected route: PUT /me with evil Origin and NO cookie -> 403 CSRF_INVALID
      const evilOriginNoCookiePut = await request(originApp.app.getHttpServer())
        .put('/api/v1/me')
        .set('Origin', 'https://evil.example.com')
        .send({ full_name: 'New Name', email: null, phone: null, locale: 'vi' });
      expect(evilOriginNoCookiePut.status).toBe(403);
      expectSafeErrorCode(evilOriginNoCookiePut.body, 'CSRF_INVALID');

      // K4 (2) before (3): PUT /me without cookie and without Origin -> 401 UNAUTHENTICATED
      const unauthPut = await request(originApp.app.getHttpServer())
        .put('/api/v1/me')
        .send({ full_name: 'New Name', email: null, phone: null, locale: 'vi' });
      expect(unauthPut.status).toBe(401);
      expectSafeErrorCode(unauthPut.body, 'UNAUTHENTICATED');

      // K4 (3): PUT /me missing X-CSRF-Token -> 403 CSRF_INVALID
      const missingCsrf = await request(originApp.app.getHttpServer())
        .put('/api/v1/me')
        .set('Cookie', cookie.cookiePair)
        .send({ full_name: 'New Name', email: null, phone: null, locale: 'vi' });
      expect(missingCsrf.status).toBe(403);
      expectSafeErrorCode(missingCsrf.body, 'CSRF_INVALID');

      // Wrong X-CSRF-Token -> 403 CSRF_INVALID and neither wrong nor real token leaks
      const wrongCsrfSentinel = 'WrongCsrf_Sentinel_abc123xyz';
      const wrongCsrf = await request(originApp.app.getHttpServer())
        .put('/api/v1/me')
        .set('Cookie', cookie.cookiePair)
        .set('X-CSRF-Token', wrongCsrfSentinel)
        .send({ full_name: 'New Name', email: null, phone: null, locale: 'vi' });
      expect(wrongCsrf.status).toBe(403);
      expectSafeErrorCode(wrongCsrf.body, 'CSRF_INVALID');
      const wrongCsrfJson = JSON.stringify(wrongCsrf.body);
      expect(wrongCsrfJson.includes(wrongCsrfSentinel)).toBe(false);
      expect(wrongCsrfJson.includes(csrfToken)).toBe(false);
      expect(wrongCsrfJson.includes(cookie.token)).toBe(false);

      // Valid X-CSRF-Token -> 200
      const validCsrf = await request(originApp.app.getHttpServer())
        .put('/api/v1/me')
        .set('Cookie', cookie.cookiePair)
        .set('X-CSRF-Token', csrfToken)
        .send({ full_name: 'Tên Đã Cập Nhật', email: null, phone: null, locale: 'vi' });
      expect(validCsrf.status).toBe(200);
      const nameMatches =
        (validCsrf.body as { full_name?: unknown } | null)?.full_name === 'Tên Đã Cập Nhật';
      expect(nameMatches).toBe(true);
    } finally {
      await originApp.close();
    }
  });

  it('throttles last_seen_at writes to >60s, expires idle session after 31 minutes, and expires continuously active session past 12 hours', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = new Date('2026-12-13T00:00:00.000Z');
    vi.setSystemTime(t0);

    // 1. Idle timeout & 60s last_seen_at throttle
    const idleUser = await insertTestUser(testApp.db, {
      username: 'idle.session',
      password: 'IdleSessionPassword#1',
    });
    const idleLogin = await awaitSensitiveRequest(
      'POST /auth/login idle session',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: idleUser.username, password: idleUser.password }),
    );
    expect(idleLogin.status).toBe(200);
    const idleCookie = extractSessionCookie(idleLogin.headers['set-cookie']);

    // At +30s (not older than 60s): last_seen_at stays t0
    vi.setSystemTime(new Date(t0.getTime() + 30 * 1000));
    const at30s = await request(testApp.app.getHttpServer())
      .get('/api/v1/me')
      .set('Cookie', idleCookie.cookiePair);
    expect(at30s.status).toBe(200);
    const [sess30s] = await testApp.db
      .select()
      .from(userSessions)
      .where(eq(userSessions.user_id, idleUser.id));
    expect(sess30s?.last_seen_at.getTime()).toBe(t0.getTime());

    // At +61s (older than 60s): last_seen_at updates to t0 + 61s
    const t61s = new Date(t0.getTime() + 61 * 1000);
    vi.setSystemTime(t61s);
    const at61s = await request(testApp.app.getHttpServer())
      .get('/api/v1/me')
      .set('Cookie', idleCookie.cookiePair);
    expect(at61s.status).toBe(200);
    const [sess61s] = await testApp.db
      .select()
      .from(userSessions)
      .where(eq(userSessions.user_id, idleUser.id));
    expect(sess61s?.last_seen_at.getTime()).toBe(t61s.getTime());

    // Idle for 31 minutes from last_seen_at -> 401 UNAUTHENTICATED
    vi.setSystemTime(new Date(t61s.getTime() + 31 * 60 * 1000));
    const afterIdle = await request(testApp.app.getHttpServer())
      .get('/api/v1/me')
      .set('Cookie', idleCookie.cookiePair);
    expect(afterIdle.status).toBe(401);
    expectSafeErrorCode(afterIdle.body, 'UNAUTHENTICATED');

    // 2. Absolute 12-hour timeout even with continuous activity every 20 minutes
    const absStart = new Date('2026-12-14T00:00:00.000Z');
    vi.setSystemTime(absStart);
    const absUser = await insertTestUser(testApp.db, {
      username: 'abs.session',
      password: 'AbsSessionPassword#1',
    });
    const absLogin = await awaitSensitiveRequest(
      'POST /auth/login absolute session',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: absUser.username, password: absUser.password }),
    );
    expect(absLogin.status).toBe(200);
    const absCookie = extractSessionCookie(absLogin.headers['set-cookie']);

    // Keep alive every 20 minutes up to 11h 40m (35 * 20m = 700m = 11h40m)
    for (let step = 1; step <= 35; step += 1) {
      vi.setSystemTime(new Date(absStart.getTime() + step * 20 * 60 * 1000));
      const keepAlive = await request(testApp.app.getHttpServer())
        .get('/api/v1/me')
        .set('Cookie', absCookie.cookiePair);
      expect(keepAlive.status).toBe(200);
    }

    // At 12h 01m (only 21 minutes since last activity at 11h 40m, but > 12h absolute!) -> 401
    vi.setSystemTime(new Date(absStart.getTime() + (12 * 60 + 1) * 60 * 1000));
    const past12h = await request(testApp.app.getHttpServer())
      .get('/api/v1/me')
      .set('Cookie', absCookie.cookiePair);
    expect(past12h.status).toBe(401);
    expectSafeErrorCode(past12h.body, 'UNAUTHENTICATED');
  });

  it('changes password, validates current password / policy / reuse, masks password_hash in audit_log, and revokes other sessions while keeping current session', async () => {
    const user = await insertTestUser(testApp.db, {
      username: 'pw.change',
      password: 'InitialPassword#2026',
    });

    // Two concurrent active sessions (e.g. desktop web + mobile app)
    const loginA = await awaitSensitiveRequest(
      'POST /auth/login session A',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: user.password }),
    );
    const cookieA = extractSessionCookie(loginA.headers['set-cookie']);
    const csrfA = (loginA.body as { user: { csrf_token: string } }).user.csrf_token;

    const loginB = await awaitSensitiveRequest(
      'POST /auth/login session B',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: user.password }),
    );
    const cookieB = extractSessionCookie(loginB.headers['set-cookie']);

    // Wrong current_password -> 422 CURRENT_PASSWORD_INVALID
    const wrongCurrent = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/password')
      .set('Cookie', cookieA.cookiePair)
      .set('X-CSRF-Token', csrfA)
      .send({
        current_password: 'WrongCurrentPassword#1',
        new_password: 'BrandNewPassword#2026',
      });
    expect(wrongCurrent.status).toBe(422);
    expectSafeErrorCode(wrongCurrent.body, 'CURRENT_PASSWORD_INVALID');

    // Policy violation -> 422 PASSWORD_POLICY with details.reason (TOO_SHORT, TOO_LONG, SAME_AS_USERNAME)
    const policyFail = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/password')
      .set('Cookie', cookieA.cookiePair)
      .set('X-CSRF-Token', csrfA)
      .send({
        current_password: user.password,
        new_password: 'short',
      });
    expect(policyFail.status).toBe(422);
    expectSafeErrorCode(policyFail.body, 'PASSWORD_POLICY', 'TOO_SHORT');

    const tooLongFail = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/password')
      .set('Cookie', cookieA.cookiePair)
      .set('X-CSRF-Token', csrfA)
      .send({
        current_password: user.password,
        new_password: 'x'.repeat(129),
      });
    expect(tooLongFail.status).toBe(422);
    expectSafeErrorCode(tooLongFail.body, 'PASSWORD_POLICY', 'TOO_LONG');

    const sameAsUserUser = await insertTestUser(testApp.db, {
      username: 'long.username.test',
      password: 'StartPassword#2026',
    });
    const loginSame = await awaitSensitiveRequest(
      'POST /auth/login same-as-username user',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: sameAsUserUser.username, password: sameAsUserUser.password }),
    );
    const cookieSame = extractSessionCookie(loginSame.headers['set-cookie']);
    const csrfSame = (loginSame.body as { user: { csrf_token: string } }).user.csrf_token;
    const sameUserFail = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/password')
      .set('Cookie', cookieSame.cookiePair)
      .set('X-CSRF-Token', csrfSame)
      .send({
        current_password: sameAsUserUser.password,
        new_password: 'Long.Username.Test',
      });
    expect(sameUserFail.status).toBe(422);
    expectSafeErrorCode(sameUserFail.body, 'PASSWORD_POLICY', 'SAME_AS_USERNAME');

    // Reused password -> 422 PASSWORD_REUSED
    const reusedFail = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/password')
      .set('Cookie', cookieA.cookiePair)
      .set('X-CSRF-Token', csrfA)
      .send({
        current_password: user.password,
        new_password: user.password,
      });
    expect(reusedFail.status).toBe(422);
    expectSafeErrorCode(reusedFail.body, 'PASSWORD_REUSED');

    // Valid password change -> 204
    const newSecretPw = 'UpdatedSecretPassword#2027';
    const okChange = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/password')
      .set('Cookie', cookieA.cookiePair)
      .set('X-CSRF-Token', csrfA)
      .send({
        current_password: user.password,
        new_password: newSecretPw,
      });
    expect(okChange.status).toBe(204);

    // Other session B is revoked immediately (401), current session A remains active (200)
    const meB = await request(testApp.app.getHttpServer())
      .get('/api/v1/me')
      .set('Cookie', cookieB.cookiePair);
    expect(meB.status).toBe(401);
    expectSafeErrorCode(meB.body, 'UNAUTHENTICATED');

    const meA = await request(testApp.app.getHttpServer())
      .get('/api/v1/me')
      .set('Cookie', cookieA.cookiePair);
    expect(meA.status).toBe(200);

    // Audit row masks password_hash as '***' and never leaks plain/hash
    const userAudits = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity_id, String(user.id)))
      .orderBy(asc(auditLog.id));
    const pwAudit = userAudits.find((a) => a.entity === 'user' && a.field === 'password_hash');
    expect(
      pwAudit?.entity === 'user' &&
        pwAudit.entity_id === String(user.id) &&
        pwAudit.field === 'password_hash' &&
        pwAudit.old_value === '***' &&
        pwAudit.new_value === '***' &&
        pwAudit.user_id === user.id,
    ).toBe(true);
    const userAuditsJson = JSON.stringify(userAudits);
    expect(userAuditsJson.includes(newSecretPw)).toBe(false);
    expect(userAuditsJson.includes('$argon2id$')).toBe(false);
  });

  it('enforces must_change_password=true (allows GET /me, POST /auth/password, POST /auth/logout; blocks PUT /me with 403 PASSWORD_CHANGE_REQUIRED after CSRF check) and clears flag after password change', async () => {
    const user = await insertTestUser(testApp.db, {
      username: 'must.change',
      password: 'TempPassword#2026',
      must_change_password: true,
    });

    const loginRes = await awaitSensitiveRequest(
      'POST /auth/login',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: user.password }),
    );
    expect(loginRes.status).toBe(200);
    expect(
      (loginRes.body as { user?: { must_change_password?: unknown } } | null)?.user
        ?.must_change_password === true,
    ).toBe(true);
    const cookie = extractSessionCookie(loginRes.headers['set-cookie']);
    const csrf = (loginRes.body as { user: { csrf_token: string } }).user.csrf_token;

    // GET /me allowed
    const meRes = await request(testApp.app.getHttpServer())
      .get('/api/v1/me')
      .set('Cookie', cookie.cookiePair);
    expect(meRes.status).toBe(200);
    const changeRequired =
      (meRes.body as { must_change_password?: unknown } | null)?.must_change_password === true;
    expect(changeRequired).toBe(true);

    // K4 (3) runs before K4 (4): PUT /me without CSRF -> 403 CSRF_INVALID
    const putNoCsrf = await request(testApp.app.getHttpServer())
      .put('/api/v1/me')
      .set('Cookie', cookie.cookiePair)
      .send({ full_name: 'Blocked', email: null, phone: null, locale: 'vi' });
    expect(putNoCsrf.status).toBe(403);
    expectSafeErrorCode(putNoCsrf.body, 'CSRF_INVALID');

    // K4 (4): PUT /me with valid CSRF -> 403 PASSWORD_CHANGE_REQUIRED
    const putBlocked = await request(testApp.app.getHttpServer())
      .put('/api/v1/me')
      .set('Cookie', cookie.cookiePair)
      .set('X-CSRF-Token', csrf)
      .send({ full_name: 'Blocked', email: null, phone: null, locale: 'vi' });
    expect(putBlocked.status).toBe(403);
    expectSafeErrorCode(putBlocked.body, 'PASSWORD_CHANGE_REQUIRED');

    // GET /me/preferences also blocked until password is changed
    const prefBlocked = await request(testApp.app.getHttpServer())
      .get('/api/v1/me/preferences?screen_code=EQ-01')
      .set('Cookie', cookie.cookiePair);
    expect(prefBlocked.status).toBe(403);
    expectSafeErrorCode(prefBlocked.body, 'PASSWORD_CHANGE_REQUIRED');

    // Change password -> 204 and clears must_change_password to false
    const changeRes = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/password')
      .set('Cookie', cookie.cookiePair)
      .set('X-CSRF-Token', csrf)
      .send({
        current_password: user.password,
        new_password: 'PermanentPassword#2026',
      });
    expect(changeRes.status).toBe(204);

    const putAllowed = await request(testApp.app.getHttpServer())
      .put('/api/v1/me')
      .set('Cookie', cookie.cookiePair)
      .set('X-CSRF-Token', csrf)
      .send({ full_name: 'Đã Đổi Mật Khẩu', email: null, phone: null, locale: 'vi' });
    expect(putAllowed.status).toBe(200);
    const updated = putAllowed.body as {
      must_change_password?: unknown;
      full_name?: unknown;
    } | null;
    const profileMatches =
      updated?.must_change_password === false && updated.full_name === 'Đã Đổi Mật Khẩu';
    expect(profileMatches).toBe(true);
  });

  it('logs out (204), revokes session in DB, and rejects subsequent GET /me with 401 UNAUTHENTICATED', async () => {
    const user = await insertTestUser(testApp.db, {
      username: 'logout.user',
      password: 'LogoutPassword#2026',
      must_change_password: true, // logout must work even when must_change_password=true
    });

    const loginRes = await awaitSensitiveRequest(
      'POST /auth/login',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: user.password }),
    );
    expect(loginRes.status).toBe(200);
    const cookie = extractSessionCookie(loginRes.headers['set-cookie']);
    const csrf = (loginRes.body as { user: { csrf_token: string } }).user.csrf_token;

    const logoutRes = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/logout')
      .set('Cookie', cookie.cookiePair)
      .set('X-CSRF-Token', csrf);
    expect(logoutRes.status).toBe(204);
    const clearedCookie = extractSessionCookie(logoutRes.headers['set-cookie']);
    expect(clearedCookie.token === '').toBe(true);
    const clearedAttrs = parseCookieAttributes(clearedCookie.rawHeader);
    expectSafe(clearedAttrs.includes('HttpOnly'), 'session cookie must be HttpOnly');
    expectSafe(
      clearedAttrs.find((a) => a.toLowerCase().startsWith('path=')) === 'Path=/api',
      'session cookie must be limited to Path=/api',
    );
    expect(clearedAttrs.some((a) => a.toLowerCase() === 'samesite=strict')).toBe(true);

    const meAfterLogout = await request(testApp.app.getHttpServer())
      .get('/api/v1/me')
      .set('Cookie', cookie.cookiePair);
    expect(meAfterLogout.status).toBe(401);
    expectSafeErrorCode(meAfterLogout.body, 'UNAUTHENTICATED');

    // Confirm session token, token_hash, and csrf_token never leaked into logs or audit_log
    const tokenHash = createHash('sha256').update(cookie.token, 'utf8').digest('hex');
    // Positive control: intentional 500 proves capturedLogs actually records server error logs
    const boomLogStart = capturedLogs.length;
    const boomRes = await request(testApp.app.getHttpServer()).get('/api/v1/test-log-probe/boom');
    expect(boomRes.status).toBe(500);
    const boomBody = boomRes.body as Record<string, unknown> | null;
    expect(
      boomBody !== null &&
        typeof boomBody === 'object' &&
        Object.keys(boomBody).length === 2 &&
        boomBody['code'] === 'INTERNAL_ERROR' &&
        boomBody['message'] === 'Internal server error',
    ).toBe(true);
    expect(
      capturedLogs.slice(boomLogStart).join('\n').includes('IntentionalLogProbe500_Sentinel'),
    ).toBe(true);

    const allAudits = await testApp.db.select().from(auditLog).orderBy(asc(auditLog.id));
    const logsAndAudit = `${JSON.stringify(allAudits)}\n${capturedLogs.join('\n')}`;
    expect(logsAndAudit.includes(cookie.token)).toBe(false);
    expect(logsAndAudit.includes(tokenHash)).toBe(false);
    expect(logsAndAudit.includes(csrf)).toBe(false);
  });

  it('prevents concurrent POST /auth/password race with the same current_password and honors dynamic SettingsService auth thresholds', async () => {
    const user = await insertTestUser(testApp.db, {
      username: 'race.pw.user',
      password: 'RaceInitialPassword#1',
    });

    const loginRes = await awaitSensitiveRequest(
      'POST /auth/login',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: user.password }),
    );
    expect(loginRes.status).toBe(200);
    const cookie = extractSessionCookie(loginRes.headers['set-cookie']);
    const csrf = (loginRes.body as { user: { csrf_token: string } }).user.csrf_token;

    const [res1, res2] = await Promise.all([
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/password')
        .set('Cookie', cookie.cookiePair)
        .set('X-CSRF-Token', csrf)
        .send({
          current_password: user.password,
          new_password: 'RaceWinnerPassword#1',
        }),
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/password')
        .set('Cookie', cookie.cookiePair)
        .set('X-CSRF-Token', csrf)
        .send({
          current_password: user.password,
          new_password: 'RaceSecondPassword#2',
        }),
    ]);

    const statuses = [res1.status, res2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([204, 422]);
    const loser = res1.status === 422 ? res1 : res2;
    expectSafeErrorCode(loser.body, 'CURRENT_PASSWORD_INVALID');

    // Dynamic SettingsService check: lowering auth.max_failed_logins to 3 and auth.lockout_minutes to 5
    const customSettingsApp = await createTestApp();
    try {
      vi.useFakeTimers({ toFake: ['Date'] });
      const lockStart = new Date('2026-12-13T05:00:00.000Z'); // 12:00:00+07:00
      vi.setSystemTime(lockStart);

      const settings = customSettingsApp.app.get(SettingsService);
      await settings.setMany(
        { userId: null, source: 'SYSTEM' },
        { 'auth.max_failed_logins': 3, 'auth.lockout_minutes': 5 },
      );
      const u2 = await insertTestUser(customSettingsApp.db, {
        username: 'dynamic.lock',
        password: 'DynamicLockPassword#1',
      });
      for (let i = 1; i <= 2; i += 1) {
        const r = await awaitSensitiveRequest(
          'Dynamic settings wrong login',
          request(customSettingsApp.app.getHttpServer())
            .post('/api/v1/auth/login')
            .send({ username: u2.username, password: `WrongDyn#${i}` }),
        );
        expectUnifiedInvalidCredentials(r);
      }
      const third = await awaitSensitiveRequest(
        'Dynamic settings 3rd wrong login',
        request(customSettingsApp.app.getHttpServer())
          .post('/api/v1/auth/login')
          .send({ username: u2.username, password: 'WrongDyn#3' }),
      );
      expectUnifiedInvalidCredentials(third);

      const [u2LockedRow] = await customSettingsApp.db
        .select({
          failed_login_count: users.failed_login_count,
          locked_until: users.locked_until,
        })
        .from(users)
        .where(eq(users.id, u2.id));
      expect(u2LockedRow?.failed_login_count).toBe(0);
      expect(u2LockedRow?.locked_until?.toISOString()).toBe('2026-12-13T05:05:00.000Z');

      // At 4m 59s -> still locked even with the right password (unified INVALID_CREDENTIALS, no details)
      vi.setSystemTime(new Date(lockStart.getTime() + (4 * 60 + 59) * 1000));
      const at4m59s = await awaitSensitiveRequest(
        'Dynamic settings login at 4m59s',
        request(customSettingsApp.app.getHttpServer())
          .post('/api/v1/auth/login')
          .send({ username: u2.username, password: u2.password }),
      );
      expectUnifiedInvalidCredentials(at4m59s);

      // At 5m 01s -> unlocked and login succeeds
      vi.setSystemTime(new Date(lockStart.getTime() + (5 * 60 + 1) * 1000));
      const at5m01s = await awaitSensitiveRequest(
        'Dynamic settings login at 5m01s',
        request(customSettingsApp.app.getHttpServer())
          .post('/api/v1/auth/login')
          .send({ username: u2.username, password: u2.password }),
      );
      expect(at5m01s.status).toBe(200);
    } finally {
      await customSettingsApp.close();
    }
  });

  it('rejects login with 401 INVALID_CREDENTIALS and creates no session when password_hash changes between verify and login transaction', async () => {
    const user = await insertTestUser(testApp.db, {
      username: 'race.login.pw',
      password: 'OldLoginPassword#2026',
    });
    const replacementHash = await passwordModule.hashPassword('NewLoginPassword#2026');

    vi.spyOn(passwordModule, 'verifyPassword').mockImplementationOnce(async () => {
      await awaitSensitiveDb(
        'replace password_hash',
        testApp.db
          .update(users)
          .set({ password_hash: replacementHash })
          .where(eq(users.id, user.id)),
      );
      return true;
    });

    const res = await awaitSensitiveRequest(
      'POST /auth/login password_hash race',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: user.password }),
    );

    expectUnifiedInvalidCredentials(res);

    const sessions = await testApp.db
      .select()
      .from(userSessions)
      .where(eq(userSessions.user_id, user.id));
    expect(sessions.length).toBe(0);
  });

  it('rejects login with unified 401 INVALID_CREDENTIALS (no details) and creates no session when account is locked concurrently between verify and login transaction', async () => {
    const user = await insertTestUser(testApp.db, {
      username: 'race.login.locked',
      password: 'RaceLockPassword#2026',
    });

    vi.spyOn(passwordModule, 'verifyPassword').mockImplementationOnce(async () => {
      await testApp.db
        .update(users)
        .set({ locked_until: new Date(Date.now() + 15 * 60 * 1000) })
        .where(eq(users.id, user.id));
      return true;
    });

    const res = await awaitSensitiveRequest(
      'Concurrent lock login race',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: user.password }),
    );

    expectUnifiedInvalidCredentials(res);

    const sessions = await testApp.db
      .select({ id: userSessions.id })
      .from(userSessions)
      .where(eq(userSessions.user_id, user.id));
    expectSafeEqual(sessions, [], 'no user_session row must be created');
  });

  it('shares failed_login_count lockout on changePassword: locks on 5th wrong current_password, revokes all sessions, audits CURRENT_PASSWORD_INVALID and LOCKED, blocks locked user, and resets counter on success', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const t0 = new Date('2026-12-13T03:00:00.000Z');
    vi.setSystemTime(t0);

    const user = await insertTestUser(testApp.db, {
      username: 'pw.lockout.user',
      password: 'PwLockoutPassword#1',
    });

    const loginRes = await awaitSensitiveRequest(
      'POST /auth/login',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: user.password }),
    );
    expect(loginRes.status).toBe(200);
    const cookie = extractSessionCookie(loginRes.headers['set-cookie']);
    const csrf = (loginRes.body as { user: { csrf_token: string } }).user.csrf_token;

    // 2 wrong current_password attempts then 1 successful change -> resets failed_login_count to 0
    for (let i = 1; i <= 2; i += 1) {
      const r = await request(testApp.app.getHttpServer())
        .post('/api/v1/auth/password')
        .set('Cookie', cookie.cookiePair)
        .set('X-CSRF-Token', csrf)
        .send({ current_password: `WrongCur#${i}`, new_password: 'NextValidPassword#2' });
      expect(r.status).toBe(422);
      expectSafeErrorCode(r.body, 'CURRENT_PASSWORD_INVALID');
    }
    const [after2Wrong] = await testApp.db.select().from(users).where(eq(users.id, user.id));
    expect(after2Wrong?.failed_login_count).toBe(2);

    const resetChange = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/password')
      .set('Cookie', cookie.cookiePair)
      .set('X-CSRF-Token', csrf)
      .send({ current_password: user.password, new_password: 'PwLockoutPassword#2' });
    expect(resetChange.status).toBe(204);
    const [afterReset] = await testApp.db.select().from(users).where(eq(users.id, user.id));
    expect(afterReset?.failed_login_count).toBe(0);

    // Create a second active session before lockout so we verify ALL sessions are revoked on lock
    const otherLogin = await awaitSensitiveRequest(
      'POST /auth/login second active session',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: 'PwLockoutPassword#2' }),
    );
    expect(otherLogin.status).toBe(200);
    const otherCookie = extractSessionCookie(otherLogin.headers['set-cookie']);

    expect(
      (
        await request(testApp.app.getHttpServer())
          .get('/api/v1/me')
          .set('Cookie', cookie.cookiePair)
      ).status,
    ).toBe(200);
    expect(
      (
        await request(testApp.app.getHttpServer())
          .get('/api/v1/me')
          .set('Cookie', otherCookie.cookiePair)
      ).status,
    ).toBe(200);

    // Now 5 consecutive wrong current_password attempts -> 1..4 422 CURRENT_PASSWORD_INVALID, 5th -> 401 ACCOUNT_LOCKED
    for (let i = 1; i <= 4; i += 1) {
      const r = await request(testApp.app.getHttpServer())
        .post('/api/v1/auth/password')
        .set('Cookie', cookie.cookiePair)
        .set('X-CSRF-Token', csrf)
        .send({ current_password: `BadCurrent#${i}`, new_password: 'PwLockoutPassword#3' });
      expect(r.status).toBe(422);
      expectSafeErrorCode(r.body, 'CURRENT_PASSWORD_INVALID');
    }

    const fifth = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/password')
      .set('Cookie', cookie.cookiePair)
      .set('X-CSRF-Token', csrf)
      .send({ current_password: 'BadCurrent#5', new_password: 'PwLockoutPassword#3' });
    expect(fifth.status).toBe(401);
    expectSafeErrorCode(fifth.body, 'ACCOUNT_LOCKED');
    const fifthDetails = (fifth.body as { details?: { locked_until?: unknown } }).details;
    expectSafe(
      fifthDetails?.locked_until === '2026-12-13T10:15:00+07:00',
      'ACCOUNT_LOCKED response must carry the exact locked_until (body withheld)',
    );

    // Both the calling session AND the other active session were revoked immediately -> 401 UNAUTHENTICATED
    const meAfterLock = await request(testApp.app.getHttpServer())
      .get('/api/v1/me')
      .set('Cookie', cookie.cookiePair);
    expect(meAfterLock.status).toBe(401);
    expectSafeErrorCode(meAfterLock.body, 'UNAUTHENTICATED');

    const otherMeAfterLock = await request(testApp.app.getHttpServer())
      .get('/api/v1/me')
      .set('Cookie', otherCookie.cookiePair);
    expect(otherMeAfterLock.status).toBe(401);
    expectSafeErrorCode(otherMeAfterLock.body, 'UNAUTHENTICATED');

    // Audit recorded CURRENT_PASSWORD_INVALID and LOCKED
    const audits = await testApp.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entity_id, String(user.id)))
      .orderBy(asc(auditLog.id));
    expect(
      audits.some(
        (r) =>
          r.entity === 'auth' &&
          r.entity_id === String(user.id) &&
          r.field === 'CURRENT_PASSWORD_INVALID' &&
          r.new_value === '4',
      ),
    ).toBe(true);
    expect(
      audits.some(
        (r) => r.entity === 'auth' && r.entity_id === String(user.id) && r.field === 'LOCKED',
      ),
    ).toBe(true);

    // Login with right password while locked -> unified 401 INVALID_CREDENTIALS (no details)
    const loginWhileLocked = await awaitSensitiveRequest(
      'Login right password after changePassword lockout',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: 'PwLockoutPassword#2' }),
    );
    expectUnifiedInvalidCredentials(loginWhileLocked);

    // Advance past 15m -> login succeeds again
    vi.setSystemTime(new Date(t0.getTime() + 15 * 60 * 1000 + 1000));
    const loginAfterUnlock = await awaitSensitiveRequest(
      'POST /auth/login after changePassword lockout unlock',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: 'PwLockoutPassword#2' }),
    );
    expect(loginAfterUnlock.status).toBe(200);
    const cookie2 = extractSessionCookie(loginAfterUnlock.headers['set-cookie']);
    const csrf2 = (loginAfterUnlock.body as { user: { csrf_token: string } }).user.csrf_token;

    // Also verify temporarily locked account (locked externally / via login) cannot changePassword -> 401 ACCOUNT_LOCKED
    const lockedUntil = new Date(Date.now() + 15 * 60 * 1000);
    await testApp.db.update(users).set({ locked_until: lockedUntil }).where(eq(users.id, user.id));
    const pwWhileLocked = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/password')
      .set('Cookie', cookie2.cookiePair)
      .set('X-CSRF-Token', csrf2)
      .send({ current_password: 'PwLockoutPassword#2', new_password: 'PwLockoutPassword#4' });
    expect(pwWhileLocked.status).toBe(401);
    expectSafeErrorCode(pwWhileLocked.body, 'ACCOUNT_LOCKED');
  });

  it('rejects POST /auth/login with a 500,000-char unknown JSON key in < 1s without echoing the key', async () => {
    const hugeKey = `a@${'a.'.repeat(250_000)}`;
    const payload = JSON.stringify({
      username: 'any.user',
      password: 'SomePassword#2026',
      [hugeKey]: 'x',
    });

    const start = performance.now();
    const res = await awaitSensitiveRequest(
      'POST /auth/login huge unknown JSON key',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('Content-Type', 'application/json')
        .send(payload),
    );
    const elapsed = performance.now() - start;

    expect(res.status).toBe(400);
    expect(elapsed).toBeLessThan(1000);
    expect((res.body as { code?: unknown } | null)?.code === 'VALIDATION_FAILED').toBe(true);
    expect(JSON.stringify(res.body).includes(hugeKey)).toBe(false);
  });

  it('skips overwriting last_seen_at when a concurrent request already refreshed it within 60s', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const t0 = new Date('2026-12-13T04:00:00.000Z');
      vi.setSystemTime(t0);

      const user = await insertTestUser(testApp.db, {
        username: 'lastseen.race',
        password: 'LastSeenRacePass#1',
      });
      const loginRes = await awaitSensitiveRequest(
        'POST /auth/login lastseen race',
        request(testApp.app.getHttpServer())
          .post('/api/v1/auth/login')
          .send({ username: user.username, password: user.password }),
      );
      expect(loginRes.status).toBe(200);
      const cookie = extractSessionCookie(loginRes.headers['set-cookie']);

      // Advance to +61s so validate() reads stale last_seen_at (t0) in its single snapshot query
      // and enters the refresh transaction, while simulating another concurrent request having
      // already updated last_seen_at to t0 + 60.5s right before that refresh transaction begins.
      const t61s = new Date(t0.getTime() + 61_000);
      const concurrentSeenAt = new Date(t0.getTime() + 60_500);
      vi.setSystemTime(t61s);

      const origTransaction = testApp.db.transaction.bind(testApp.db);
      let bumped = false;
      vi.spyOn(testApp.db, 'transaction').mockImplementationOnce(async (fn, config) => {
        if (!bumped) {
          bumped = true;
          await testApp.db
            .update(userSessions)
            .set({ last_seen_at: concurrentSeenAt })
            .where(eq(userSessions.user_id, user.id));
        }
        return origTransaction(fn, config);
      });

      const meRes = await request(testApp.app.getHttpServer())
        .get('/api/v1/me')
        .set('Cookie', cookie.cookiePair);
      expect(meRes.status).toBe(200);
      expect(bumped).toBe(true);

      const [sessionRow] = await testApp.db
        .select()
        .from(userSessions)
        .where(eq(userSessions.user_id, user.id));
      expect(sessionRow?.last_seen_at.getTime()).toBe(concurrentSeenAt.getTime());
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it('rejects a password change if the idle deadline passes while the guard waits to refresh last_seen_at', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.now();
    const user = await insertTestUser(testApp.db, { username: 'idle.refresh.wait' });
    const login = await awaitSensitiveRequest(
      'POST /auth/login',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: user.password }),
    );
    expect(login.status).toBe(200);
    const cookie = extractSessionCookie(login.headers['set-cookie']);
    const csrf = (login.body as { user: { csrf_token: string } }).user.csrf_token;

    // The guard starts just before expiry. Advance the clock at the first DB write or lock.
    vi.setSystemTime(start + 30 * 60_000 - 1);
    const afterExpiry = start + 30 * 60_000 + 1;
    const db = testApp.db;
    const update = db.update.bind(db);
    const transaction = db.transaction.bind(db);
    vi.spyOn(db, 'update').mockImplementationOnce((table) => {
      vi.setSystemTime(afterExpiry);
      return update(table);
    });
    vi.spyOn(db, 'transaction').mockImplementationOnce((fn, config) => {
      vi.setSystemTime(afterExpiry);
      return transaction(fn, config);
    });
    const verify = vi.spyOn(passwordModule, 'verifyPassword');
    const res = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/password')
      .set('Cookie', cookie.cookiePair)
      .set('X-CSRF-Token', csrf)
      .send({ current_password: user.password, new_password: 'NewIdleRefreshPass#1' });

    expect(res.status).toBe(401);
    expectSafeErrorCode(res.body, 'UNAUTHENTICATED');
    expect(verify.mock.calls.length).toBe(0);
    const [session] = await db.select().from(userSessions).where(eq(userSessions.user_id, user.id));
    expect(session?.last_seen_at.getTime()).toBe(start);
  });

  it('changePassword race (i): returns ACCOUNT_LOCKED (and ACCOUNT_DISABLED) instead of PASSWORD_REUSED when account is locked between verify and transaction', async () => {
    const user = await insertTestUser(testApp.db, {
      username: 'race.chpw.lock',
      password: 'RaceChpwLockPass#1',
    });

    const loginRes = await awaitSensitiveRequest(
      'POST /auth/login',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: user.password }),
    );
    expect(loginRes.status).toBe(200);
    const cookie = extractSessionCookie(loginRes.headers['set-cookie']);
    const csrf = (loginRes.body as { user: { csrf_token: string } }).user.csrf_token;

    const lockedUntil = new Date(Date.now() + 15 * 60 * 1000);
    vi.spyOn(passwordModule, 'verifyPassword').mockImplementationOnce(async () => {
      await testApp.db
        .update(users)
        .set({ locked_until: lockedUntil })
        .where(eq(users.id, user.id));
      return true;
    });

    const res = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/password')
      .set('Cookie', cookie.cookiePair)
      .set('X-CSRF-Token', csrf)
      .send({
        current_password: user.password,
        new_password: user.password,
      });

    expect(res.status).toBe(401);
    expectSafeErrorCode(res.body, 'ACCOUNT_LOCKED');

    // Also verify permanent lock (locked=true) occurring between verify and tx returns ACCOUNT_DISABLED, not PASSWORD_REUSED
    await testApp.db.update(users).set({ locked_until: null }).where(eq(users.id, user.id));
    vi.spyOn(passwordModule, 'verifyPassword').mockImplementationOnce(async () => {
      await testApp.db.update(users).set({ locked: true }).where(eq(users.id, user.id));
      return true;
    });

    const disabledRes = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/password')
      .set('Cookie', cookie.cookiePair)
      .set('X-CSRF-Token', csrf)
      .send({
        current_password: user.password,
        new_password: user.password,
      });

    expect(disabledRes.status).toBe(401);
    expectSafeErrorCode(disabledRes.body, 'ACCOUNT_DISABLED');
  });

  it('changePassword race (ii): returns 401 UNAUTHENTICATED without incrementing failed_login_count or revoking other sessions when calling session is revoked between verify and transaction', async () => {
    const user = await insertTestUser(testApp.db, {
      username: 'race.chpw.revoked',
      password: 'RaceChpwRevokedPass#1',
    });

    const login1 = await awaitSensitiveRequest(
      'POST /auth/login session 1',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: user.password }),
    );
    expect(login1.status).toBe(200);
    const cookie1 = extractSessionCookie(login1.headers['set-cookie']);
    const csrf1 = (login1.body as { user: { csrf_token: string } }).user.csrf_token;

    const login2 = await awaitSensitiveRequest(
      'POST /auth/login session 2',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: user.password }),
    );
    expect(login2.status).toBe(200);
    const cookie2 = extractSessionCookie(login2.headers['set-cookie']);

    // Pre-set failed_login_count to 4 so an erroneous increment would trigger lockout + revoke session 2
    await testApp.db.update(users).set({ failed_login_count: 4 }).where(eq(users.id, user.id));
    const token1Hash = createHash('sha256').update(cookie1.token, 'utf8').digest('hex');

    vi.spyOn(passwordModule, 'verifyPassword').mockImplementationOnce(async () => {
      await awaitSensitiveDb(
        'revoke session by token_hash',
        testApp.db
          .update(userSessions)
          .set({ revoked_at: new Date() })
          .where(eq(userSessions.token_hash, token1Hash)),
      );
      return false;
    });

    const res = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/password')
      .set('Cookie', cookie1.cookiePair)
      .set('X-CSRF-Token', csrf1)
      .send({
        current_password: 'DefinitelyWrongPassword#1',
        new_password: 'BrandNewValidPassword#2',
      });

    expect(res.status).toBe(401);
    expectSafeErrorCode(res.body, 'UNAUTHENTICATED');

    const [freshUser] = await testApp.db.select().from(users).where(eq(users.id, user.id));
    expect(freshUser?.failed_login_count).toBe(4);
    expectSafe(
      Object.is(freshUser?.locked_until, null),
      'freshUser.locked_until must match the expected value (value withheld)',
    );

    // Other session must remain active
    const me2 = await request(testApp.app.getHttpServer())
      .get('/api/v1/me')
      .set('Cookie', cookie2.cookiePair);
    expect(me2.status).toBe(200);
  });

  it('changePassword race (iv): with correct current_password, a session revoked between verify and transaction returns 401 before any reuse check or new-password hashing runs', async () => {
    const user = await insertTestUser(testApp.db, {
      username: 'race.chpw.okrevoked',
      password: 'RaceChpwOkRevoked#1',
    });

    const login = await awaitSensitiveRequest(
      'POST /auth/login',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: user.password }),
    );
    expect(login.status).toBe(200);
    const cookie = extractSessionCookie(login.headers['set-cookie']);
    const csrf = (login.body as { user: { csrf_token: string } }).user.csrf_token;
    const tokenHash = createHash('sha256').update(cookie.token, 'utf8').digest('hex');
    const [before] = await testApp.db.select().from(users).where(eq(users.id, user.id));

    const verifySpy = vi
      .spyOn(passwordModule, 'verifyPassword')
      .mockImplementationOnce(async () => {
        await awaitSensitiveDb(
          'revoke session by token_hash',
          testApp.db
            .update(userSessions)
            .set({ revoked_at: new Date() })
            .where(eq(userSessions.token_hash, tokenHash)),
        );
        return true;
      });
    const hashSpy = vi.spyOn(passwordModule, 'hashPassword').mockRejectedValue(new Error('boom'));

    const res = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/password')
      .set('Cookie', cookie.cookiePair)
      .set('X-CSRF-Token', csrf)
      .send({ current_password: user.password, new_password: 'BrandNewValidPassword#4' });

    expect(res.status).toBe(401);
    expectSafeErrorCode(res.body, 'UNAUTHENTICATED');
    // Chỉ một lần verify (current_password); kiểm trùng và băm mật khẩu mới không được chạy.
    expect(verifySpy.mock.calls.length).toBe(1);
    expect(hashSpy.mock.calls.length).toBe(0);

    const [after] = await testApp.db.select().from(users).where(eq(users.id, user.id));
    expect(after?.password_hash === before?.password_hash).toBe(true);
    expect(after?.failed_login_count).toBe(0);
    hashSpy.mockRestore();
  });

  it('changePassword race (iii): returns 422 CURRENT_PASSWORD_INVALID without incrementing failed_login_count when password_hash changes between verify and transaction', async () => {
    const user = await insertTestUser(testApp.db, {
      username: 'race.chpw.hash',
      password: 'RaceChpwHashPass#1',
    });

    const loginRes = await awaitSensitiveRequest(
      'POST /auth/login',
      request(testApp.app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: user.password }),
    );
    expect(loginRes.status).toBe(200);
    const cookie = extractSessionCookie(loginRes.headers['set-cookie']);
    const csrf = (loginRes.body as { user: { csrf_token: string } }).user.csrf_token;

    const replacementHash1 = await passwordModule.hashPassword('ConcurrentUpdatedPass#1');
    vi.spyOn(passwordModule, 'verifyPassword').mockImplementationOnce(async () => {
      await awaitSensitiveDb(
        'replace password_hash',
        testApp.db
          .update(users)
          .set({ password_hash: replacementHash1 })
          .where(eq(users.id, user.id)),
      );
      return false;
    });

    const resFalse = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/password')
      .set('Cookie', cookie.cookiePair)
      .set('X-CSRF-Token', csrf)
      .send({
        current_password: 'WrongAgainstOldHash#1',
        new_password: 'AttemptedNewPassword#2',
      });

    expect(resFalse.status).toBe(422);
    expectSafeErrorCode(resFalse.body, 'CURRENT_PASSWORD_INVALID');

    const [afterFalse] = await testApp.db.select().from(users).where(eq(users.id, user.id));
    expect(afterFalse?.failed_login_count).toBe(0);
    expect(afterFalse?.password_hash === replacementHash1).toBe(true);

    // Also verify when verifyPassword returns true but password_hash changed concurrently
    const replacementHash2 = await passwordModule.hashPassword('ConcurrentUpdatedPass#2');
    vi.spyOn(passwordModule, 'verifyPassword').mockImplementationOnce(async () => {
      await awaitSensitiveDb(
        'replace password_hash',
        testApp.db
          .update(users)
          .set({ password_hash: replacementHash2 })
          .where(eq(users.id, user.id)),
      );
      return true;
    });

    const resTrue = await request(testApp.app.getHttpServer())
      .post('/api/v1/auth/password')
      .set('Cookie', cookie.cookiePair)
      .set('X-CSRF-Token', csrf)
      .send({
        current_password: 'ConcurrentUpdatedPass#1',
        new_password: 'AttemptedNewPassword#3',
      });

    expect(resTrue.status).toBe(422);
    expectSafeErrorCode(resTrue.body, 'CURRENT_PASSWORD_INVALID');

    const [afterTrue] = await testApp.db.select().from(users).where(eq(users.id, user.id));
    expect(afterTrue?.failed_login_count).toBe(0);
    expect(afterTrue?.password_hash === replacementHash2).toBe(true);
  });

  it('persists user_session.client_type at login (including APP header), uses session client_type for audit sources across PUT /me, password change, last_seen_at refresh, logout, and re-login', async () => {
    const server = testApp.app.getHttpServer();
    const user = await insertTestUser(testApp.db, {
      username: 'session.client.type',
      password: 'SessionClientPass#1',
      full_name: 'Client Type Initial',
    });

    // 0. Failed login with X-VPM-Client: app records LOGIN_FAIL with source='APP'
    const [maxBeforeFail] = await testApp.db
      .select({ maxId: sql<number>`COALESCE(MAX(${auditLog.id}), 0)::int` })
      .from(auditLog);
    const badLoginRes = await awaitSensitiveRequest(
      'Failed APP login',
      request(server)
        .post('/api/v1/auth/login')
        .set('X-VPM-Client', 'app')
        .send({ username: user.username, password: 'WrongPassword#99' }),
    );
    expectUnifiedInvalidCredentials(badLoginRes);
    const failAudits = await testApp.db
      .select()
      .from(auditLog)
      .where(gt(auditLog.id, maxBeforeFail?.maxId ?? 0));
    expect(
      failAudits.some(
        (r) =>
          r.entity === 'auth' &&
          r.entity_id === String(user.id) &&
          r.field === 'LOGIN_FAIL' &&
          r.source === 'APP',
      ),
    ).toBe(true);

    // 1. Login without header -> WEB session & LOGIN_OK source='WEB'
    const webLoginRes = await awaitSensitiveRequest(
      'WEB login',
      request(server)
        .post('/api/v1/auth/login')
        .send({ username: user.username, password: user.password }),
    );
    expect(webLoginRes.status).toBe(200);
    const webCookie = extractSessionCookie(webLoginRes.headers['set-cookie']);
    const webCsrf = (webLoginRes.body as { user: { csrf_token: string } }).user.csrf_token;
    const webTokenHash = createHash('sha256').update(webCookie.token, 'utf8').digest('hex');

    const webSessRows = await awaitSensitiveDb(
      'select web session by token_hash',
      testApp.db.select().from(userSessions).where(eq(userSessions.token_hash, webTokenHash)),
    );
    expect(webSessRows.length).toBe(1);
    expectSafe(
      Object.is(webSessRows[0]?.client_type, 'WEB'),
      'webSessRows[0].client_type must match the expected value (value withheld)',
    );
    expect(webSessRows[0]?.revoked_at).toBeNull();

    // PUT /me with opposite header X-VPM-Client: app on WEB session -> audit source='WEB'
    const [maxBeforeWebMe] = await testApp.db
      .select({ maxId: sql<number>`COALESCE(MAX(${auditLog.id}), 0)::int` })
      .from(auditLog);
    const webMeRes = await awaitSensitiveRequest(
      'WEB PUT /me with app header',
      request(server)
        .put('/api/v1/me')
        .set('Cookie', webCookie.cookiePair)
        .set('X-CSRF-Token', webCsrf)
        .set('X-VPM-Client', 'app')
        .send({
          full_name: 'Client Type Web Edit',
          email: null,
          phone: null,
          locale: 'vi',
        }),
    );
    expect(webMeRes.status).toBe(200);
    const webMeAudits = await testApp.db
      .select()
      .from(auditLog)
      .where(gt(auditLog.id, maxBeforeWebMe?.maxId ?? 0));
    expect(webMeAudits.length).toBeGreaterThan(0);
    expect(webMeAudits.every((r) => r.source === 'WEB')).toBe(true);

    // 2. Re-login sending old WEB cookie with X-VPM-Client: '  APP  ' -> new APP session, old cookie returns 401
    const [maxBeforeAppLogin] = await testApp.db
      .select({ maxId: sql<number>`COALESCE(MAX(${auditLog.id}), 0)::int` })
      .from(auditLog);
    const appLoginRes = await awaitSensitiveRequest(
      'APP relogin',
      request(server)
        .post('/api/v1/auth/login')
        .set('Cookie', webCookie.cookiePair)
        .set('X-VPM-Client', '  APP  ')
        .send({ username: user.username, password: user.password }),
    );
    expect(appLoginRes.status).toBe(200);
    const appCookie = extractSessionCookie(appLoginRes.headers['set-cookie']);
    const appCsrf = (appLoginRes.body as { user: { csrf_token: string } }).user.csrf_token;
    const appTokenHash = createHash('sha256').update(appCookie.token, 'utf8').digest('hex');

    // Old WEB cookie is revoked -> 401
    const oldCookieMe = await awaitSensitiveRequest(
      'Old WEB cookie GET /me',
      request(server).get('/api/v1/me').set('Cookie', webCookie.cookiePair),
    );
    expect(oldCookieMe.status).toBe(401);

    const appSessRows = await awaitSensitiveDb(
      'select app session by token_hash',
      testApp.db.select().from(userSessions).where(eq(userSessions.token_hash, appTokenHash)),
    );
    expect(appSessRows.length).toBe(1);
    expectSafe(
      Object.is(appSessRows[0]?.client_type, 'APP'),
      'appSessRows[0].client_type must match the expected value (value withheld)',
    );
    expect(appSessRows[0]?.revoked_at).toBeNull();
    const appSessionId = appSessRows[0]!.id;

    // LOGIN_OK audit source='APP'
    const appLoginAudits = await testApp.db
      .select()
      .from(auditLog)
      .where(gt(auditLog.id, maxBeforeAppLogin?.maxId ?? 0));
    expect(
      appLoginAudits.some(
        (r) =>
          r.entity === 'auth' &&
          r.entity_id === String(user.id) &&
          r.field === 'LOGIN_OK' &&
          r.source === 'APP',
      ),
    ).toBe(true);

    // 3. Trigger last_seen_at refresh on APP session with opposite header X-VPM-Client: web -> client_type stays 'APP'
    const staleLastSeen = new Date(Date.now() - 5 * 60 * 1000);
    await testApp.db
      .update(userSessions)
      .set({ last_seen_at: staleLastSeen })
      .where(eq(userSessions.id, appSessionId));

    const refreshedMe = await awaitSensitiveRequest(
      'APP GET /me refresh',
      request(server)
        .get('/api/v1/me')
        .set('Cookie', appCookie.cookiePair)
        .set('X-VPM-Client', 'web'),
    );
    expect(refreshedMe.status).toBe(200);

    const [afterRefresh] = await testApp.db
      .select()
      .from(userSessions)
      .where(eq(userSessions.id, appSessionId));
    expectSafe(
      Object.is(afterRefresh?.client_type, 'APP'),
      'afterRefresh.client_type must match the expected value (value withheld)',
    );
    expect(afterRefresh!.last_seen_at.getTime()).toBeGreaterThan(staleLastSeen.getTime());

    // 4. PUT /me on APP session with opposite header X-VPM-Client: web -> audit source='APP'
    const [maxBeforeAppMe] = await testApp.db
      .select({ maxId: sql<number>`COALESCE(MAX(${auditLog.id}), 0)::int` })
      .from(auditLog);
    const appMeRes = await awaitSensitiveRequest(
      'APP PUT /me with web header',
      request(server)
        .put('/api/v1/me')
        .set('Cookie', appCookie.cookiePair)
        .set('X-CSRF-Token', appCsrf)
        .set('X-VPM-Client', 'web')
        .send({
          full_name: 'Client Type App Edit',
          email: null,
          phone: null,
          locale: 'vi',
        }),
    );
    expect(appMeRes.status).toBe(200);
    const appMeAudits = await testApp.db
      .select()
      .from(auditLog)
      .where(gt(auditLog.id, maxBeforeAppMe?.maxId ?? 0));
    expect(appMeAudits.length).toBeGreaterThan(0);
    expect(appMeAudits.every((r) => r.source === 'APP')).toBe(true);

    // 5. POST /auth/password on APP session with opposite header X-VPM-Client: web -> client_type stays 'APP', audit source='APP'
    const [maxBeforeChpw] = await testApp.db
      .select({ maxId: sql<number>`COALESCE(MAX(${auditLog.id}), 0)::int` })
      .from(auditLog);
    const chpwRes = await awaitSensitiveRequest(
      'APP POST /auth/password',
      request(server)
        .post('/api/v1/auth/password')
        .set('Cookie', appCookie.cookiePair)
        .set('X-CSRF-Token', appCsrf)
        .set('X-VPM-Client', 'web')
        .send({
          current_password: user.password,
          new_password: 'SessionClientPass#2',
        }),
    );
    expect(chpwRes.status).toBe(204);
    const [afterChpw] = await testApp.db
      .select()
      .from(userSessions)
      .where(eq(userSessions.id, appSessionId));
    expectSafe(
      Object.is(afterChpw?.client_type, 'APP'),
      'afterChpw.client_type must match the expected value (value withheld)',
    );
    expect(afterChpw?.revoked_at).toBeNull();
    const chpwAudits = await testApp.db
      .select()
      .from(auditLog)
      .where(gt(auditLog.id, maxBeforeChpw?.maxId ?? 0));
    expect(chpwAudits.length).toBeGreaterThan(0);
    expect(chpwAudits.every((r) => r.source === 'APP')).toBe(true);

    // 6. POST /auth/logout on APP session with opposite header X-VPM-Client: web -> LOGOUT audit source='APP'
    const [maxBeforeLogout] = await testApp.db
      .select({ maxId: sql<number>`COALESCE(MAX(${auditLog.id}), 0)::int` })
      .from(auditLog);
    const logoutRes = await awaitSensitiveRequest(
      'APP POST /auth/logout',
      request(server)
        .post('/api/v1/auth/logout')
        .set('Cookie', appCookie.cookiePair)
        .set('X-CSRF-Token', appCsrf)
        .set('X-VPM-Client', 'web'),
    );
    expect(logoutRes.status).toBe(204);
    const logoutAudits = await testApp.db
      .select()
      .from(auditLog)
      .where(gt(auditLog.id, maxBeforeLogout?.maxId ?? 0));
    expect(
      logoutAudits.some(
        (r) =>
          r.entity === 'auth' &&
          r.entity_id === String(user.id) &&
          r.field === 'LOGOUT' &&
          r.source === 'APP',
      ),
    ).toBe(true);
  });
});
