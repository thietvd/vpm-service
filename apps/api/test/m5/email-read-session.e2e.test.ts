import { and, eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ZodError } from 'zod';
import {
  testSender,
  tmsTemplateDefinition,
} from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import type { RequestWithActor } from '../../src/common/request-context.js';
import type { Db } from '../../src/db/client.js';
import { PermissionGuard } from '../../src/modules/m1-platform/core/permission.guard.js';
import { SessionService } from '../../src/modules/m1-platform/core/session.service.js';
import {
  rolePermissions,
  roles,
  systemSettings,
  userSessions,
  users,
} from '../../src/modules/m1-platform/schema.js';
import { assignRolesToUser, insertTestCustomer } from '../helpers/rbac.js';
import { insertEmailMessageSafe, insertEmailTemplateSafe } from '../helpers/sensitive-db.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { insertTestUser } from '../helpers/test-user.js';
import {
  awaitSensitiveRequest,
  capturePerTxSql,
  createCustomRole,
  loginFresh,
  type FreshLoginSession,
} from '../helpers/writer-verification.js';

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const BASE_NOW = new Date('2026-06-15T08:00:00.000Z');

function expectUnauthenticatedNoData(status: number, body: unknown): void {
  expect(status).toBe(401);
  const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  expectSafe(
    Object.keys(record).sort().join(',') === 'code,message',
    '401 response must contain only code and message with no leaked data',
  );
  expectSafe(record['code'] === 'UNAUTHENTICATED', '401 response code must be UNAUTHENTICATED');
  expectSafe(
    record['message'] === 'Authentication required',
    '401 response message must be Authentication required',
  );
}

describe(
  'Task 11F & S9: Email read APIs re-verify live session inside read tx (T11-17)',
  { timeout: 30_000 },
  () => {
    let testApp: TestApp;
    let db: Db;
    let customerId: number;
    let templateId: number;
    let roleCode: string;
    let roleId: number;
    let userSeq = 0;

    beforeAll(async () => {
      testApp = await createTestApp();
      db = testApp.db;

      customerId = (await insertTestCustomer(db, { name: 'Session Read Bank' })).id;
      const tpl = await insertEmailTemplateSafe(db, {
        customer_id: customerId,
        code: 'sess-read-tpl',
        name: 'Session Read Template',
        mode: 'CHAY_THU',
        ...tmsTemplateDefinition([testSender('sessread')]),
      });
      templateId = tpl.id;

      await insertEmailMessageSafe(db, {
        gmail_message_id: 'file:sess-read-mail-1',
        sender: 'sender@example.com',
        subject: 'Alert Subject',
        received_at: new Date(),
        state: 'HANG_DOI_TAY',
        reason: 'KHONG_TIM_THAY_THIET_BI',
        customer_id: customerId,
        template_id: templateId,
      });

      const customRole = await createCustomRole(db, {
        code: 'EMAIL_READ_SESS_TEST',
        permissions: ['email.handle', 'email_template.manage'],
      });
      roleCode = customRole.code;
      roleId = customRole.id;
    });

    afterAll(async () => {
      await testApp.close();
    });

    beforeEach(async () => {
      await db.delete(systemSettings);
      const existing = await db
        .select({ permission: rolePermissions.permission })
        .from(rolePermissions)
        .where(eq(rolePermissions.role_id, roleId));
      const have = new Set(existing.map((r) => r.permission));
      for (const perm of ['email.handle', 'email_template.manage'] as const) {
        if (!have.has(perm)) {
          await db.insert(rolePermissions).values({ role_id: roleId, permission: perm });
        }
      }
    });

    afterEach(() => {
      vi.restoreAllMocks();
      vi.useRealTimers();
    });

    async function createReader(): Promise<{
      userId: number;
      username: string;
      password: string;
      session: FreshLoginSession;
    }> {
      userSeq += 1;
      const user = await insertTestUser(db, {
        username: `email.read.sess.${userSeq}`,
        all_stations: true,
      });
      await assignRolesToUser(db, user.id, [roleCode]);
      const session = await loginFresh(
        db,
        testApp.app.getHttpServer(),
        user.username,
        user.password,
      );
      return { userId: user.id, username: user.username, password: user.password, session };
    }

    // eslint-disable-next-line @typescript-eslint/unbound-method
    const origCanActivate = PermissionGuard.prototype.canActivate;

    /**
     * Runs `mutateAfterGuards` strictly AFTER both AuthGuard and PermissionGuard have succeeded,
     * and BEFORE the controller calls into the read transaction.
     */
    function hookAfterGuards(
      mutateAfterGuards: (req: RequestWithActor) => Promise<void> | void,
    ): void {
      vi.spyOn(PermissionGuard.prototype, 'canActivate').mockImplementationOnce(async function (
        this: PermissionGuard,
        context,
      ) {
        const ok = await origCanActivate.call(this, context);
        if (ok) {
          const req = context.switchToHttp().getRequest<RequestWithActor>();
          await mutateAfterGuards(req);
        }
        return ok;
      });
    }

    async function getApi(cookie: string, path: string) {
      return awaitSensitiveRequest(
        `GET ${path}`,
        request(testApp.app.getHttpServer())
          .get(`/api/v1${path}`)
          .set('Connection', 'close')
          .set('Cookie', cookie),
      );
    }

    const THREE_SERVICES_ROUTES = [
      {
        label: 'EmailQueryService (GET /emails)',
        path: '/emails',
        dataTablePattern: /from\s+"email_message"(?:\s|$)/i,
      },
      {
        label: 'EmailTemplateService (GET /emails/templates)',
        path: '/emails/templates',
        dataTablePattern: /from\s+"email_template"(?:\s|$)/i,
      },
      {
        label: 'EmailHealthService (GET /emails/health)',
        path: '/emails/health',
        dataTablePattern: /from\s+"mail_source_state"(?:\s|$)/i,
      },
    ] as const;

    describe.each(THREE_SERVICES_ROUTES)('$label', ({ path, dataTablePattern }) => {
      it('S9: executes single-query session+limits check INSIDE the read-only tx before permission and data queries', async () => {
        const { session } = await createReader();
        const traces = await capturePerTxSql(db, async () => {
          const res = await getApi(session.cookie, path);
          expect(res.status).toBe(200);
        });

        expect(traces).toHaveLength(1);
        const trace = traces[0]!;
        expect(trace.config).toEqual({
          isolationLevel: 'repeatable read',
          accessMode: 'read only',
        });
        expect(trace.rowLocks).toEqual([]);

        const sessionQueries = trace.queries
          .map((q, idx) => ({ q, idx }))
          .filter(
            ({ q }) =>
              /from\s+"user_session"(?:\s|$)/i.test(q) &&
              /join\s+"user"(?:\s|$)/i.test(q) &&
              /from\s+"system_setting"(?:\s|$)/i.test(q) &&
              /auth\.session_idle_minutes/i.test(q) &&
              /auth\.session_absolute_hours/i.test(q),
          );
        expect(sessionQueries.length).toBe(1);
        const sessionIdx = sessionQueries[0]!.idx;

        const permIdx = trace.queries.findIndex((q) => /"role_permission"|"user_role"/i.test(q));
        const dataIdx = trace.queries.findIndex((q) => dataTablePattern.test(q));

        expect(permIdx).toBeGreaterThan(sessionIdx);
        expect(dataIdx).toBeGreaterThan(permIdx);
      });

      it('returns 401 with no data when session is revoked after guards and before read tx', async () => {
        const { session } = await createReader();
        hookAfterGuards(async () => {
          await db
            .update(userSessions)
            .set({ revoked_at: new Date() })
            .where(eq(userSessions.id, session.sessionId));
        });

        const res = await getApi(session.cookie, path);
        expectUnauthenticatedNoData(res.status, res.body);
      });

      it('S9 (multi-session): revoking one session returns 401 even while the same user has another active session, and the active session still returns 200', async () => {
        const reader = await createReader();
        const sessionB = await loginFresh(
          db,
          testApp.app.getHttpServer(),
          reader.username,
          reader.password,
        );

        // Revoke session A (first) after guards while session B remains active
        hookAfterGuards(async () => {
          await db
            .update(userSessions)
            .set({ revoked_at: new Date() })
            .where(eq(userSessions.id, reader.session.sessionId));
        });
        const resA = await getApi(reader.session.cookie, path);
        expectUnauthenticatedNoData(resA.status, resA.body);

        // Session B of the same user is still live -> 200
        const resB = await getApi(sessionB.cookie, path);
        expect(resB.status).toBe(200);

        // Also test the reverse order: create session C, revoke C (newer) while B (older) stays active
        const sessionC = await loginFresh(
          db,
          testApp.app.getHttpServer(),
          reader.username,
          reader.password,
        );
        hookAfterGuards(async () => {
          await db
            .update(userSessions)
            .set({ revoked_at: new Date() })
            .where(eq(userSessions.id, sessionC.sessionId));
        });
        const resC = await getApi(sessionC.cookie, path);
        expectUnauthenticatedNoData(resC.status, resC.body);
      });

      it('S9 (mismatched pair): returns 401 when active sessionId belongs to a different active userId', async () => {
        const reader1 = await createReader();
        const reader2 = await createReader();

        // After guards succeed for reader1, point caller.sessionId to reader2's active session while keeping reader1's userId
        hookAfterGuards((req) => {
          req.user = {
            id: reader1.userId,
            sessionId: reader2.session.sessionId,
          };
          req.authSession = {
            ...req.authSession!,
            sessionId: reader2.session.sessionId,
            userId: reader1.userId,
          };
        });

        const res = await getApi(reader1.session.cookie, path);
        expectUnauthenticatedNoData(res.status, res.body);
      });

      it('S9 (non-default limits): returns 401 when session exceeds custom idle (10m) or absolute (2h) setting despite being within defaults (30m/12h)', async () => {
        const readerIdle = await createReader();
        const readerAbs = await createReader();
        const now = new Date();
        await db.insert(systemSettings).values([
          {
            key: 'auth.session_idle_minutes',
            value: 10,
            created_at: now,
            created_by: readerIdle.userId,
            updated_at: now,
            updated_by: readerIdle.userId,
          },
          {
            key: 'auth.session_absolute_hours',
            value: 2,
            created_at: now,
            created_by: readerIdle.userId,
            updated_at: now,
            updated_by: readerIdle.userId,
          },
        ]);

        // 15m idle: valid under default 30m, invalid under custom 10m
        hookAfterGuards(async () => {
          await db
            .update(userSessions)
            .set({ last_seen_at: new Date(Date.now() - 15 * MINUTE_MS) })
            .where(eq(userSessions.id, readerIdle.session.sessionId));
        });
        const resIdle = await getApi(readerIdle.session.cookie, path);
        expectUnauthenticatedNoData(resIdle.status, resIdle.body);

        // 3h absolute: valid under default 12h, invalid under custom 2h
        hookAfterGuards(async () => {
          await db
            .update(userSessions)
            .set({ created_at: new Date(Date.now() - 3 * HOUR_MS) })
            .where(eq(userSessions.id, readerAbs.session.sessionId));
        });
        const resAbs = await getApi(readerAbs.session.cookie, path);
        expectUnauthenticatedNoData(resAbs.status, resAbs.body);
      });

      it('returns 401 with no data when user is locked after guards and before read tx', async () => {
        const { userId, session } = await createReader();
        hookAfterGuards(async () => {
          await db.update(users).set({ locked: true }).where(eq(users.id, userId));
        });

        const res = await getApi(session.cookie, path);
        expectUnauthenticatedNoData(res.status, res.body);
      });

      it('returns 401 with no data when session exceeds idle limit after guards and before read tx', async () => {
        const { session } = await createReader();
        hookAfterGuards(async () => {
          await db
            .update(userSessions)
            .set({ last_seen_at: new Date(Date.now() - 31 * MINUTE_MS) })
            .where(eq(userSessions.id, session.sessionId));
        });

        const res = await getApi(session.cookie, path);
        expectUnauthenticatedNoData(res.status, res.body);
      });

      it('returns 401 with no data when session exceeds absolute limit (created_at) after guards and before read tx', async () => {
        const { session } = await createReader();
        hookAfterGuards(async () => {
          await db
            .update(userSessions)
            .set({ created_at: new Date(Date.now() - 13 * HOUR_MS) })
            .where(eq(userSessions.id, session.sessionId));
        });

        const res = await getApi(session.cookie, path);
        expectUnauthenticatedNoData(res.status, res.body);
      });

      it('returns 401 with no data when session exceeds expires_at after guards and before read tx', async () => {
        const { session } = await createReader();
        hookAfterGuards(async () => {
          await db
            .update(userSessions)
            .set({ expires_at: new Date(Date.now() - 1 * MINUTE_MS) })
            .where(eq(userSessions.id, session.sessionId));
        });

        const res = await getApi(session.cookie, path);
        expectUnauthenticatedNoData(res.status, res.body);
      });

      it('returns 401 (not 403) when both session AND permission are lost after guards', async () => {
        const { session } = await createReader();
        const [roleRow] = await db
          .select({ id: roles.id })
          .from(roles)
          .where(eq(roles.code, roleCode));
        expect(roleRow).toBeDefined();

        hookAfterGuards(async () => {
          await db
            .update(userSessions)
            .set({ revoked_at: new Date() })
            .where(eq(userSessions.id, session.sessionId));
          await db
            .delete(rolePermissions)
            .where(
              and(
                eq(rolePermissions.role_id, roleRow!.id),
                eq(
                  rolePermissions.permission,
                  path === '/emails' ? 'email.handle' : 'email_template.manage',
                ),
              ),
            );
        });

        const res = await getApi(session.cookie, path);
        expectUnauthenticatedNoData(res.status, res.body);
      });
    });

    it('T11-17 extra: GET /emails/queue/alert returns 401 with no data when session is revoked after guards', async () => {
      const { session } = await createReader();
      hookAfterGuards(async () => {
        await db
          .update(userSessions)
          .set({ revoked_at: new Date() })
          .where(eq(userSessions.id, session.sessionId));
      });

      const res = await getApi(session.cookie, '/emails/queue/alert');
      expectUnauthenticatedNoData(res.status, res.body);
    });

    it('T11-17 extra: GET /emails/reviews returns 401 with no data when session is revoked after guards', async () => {
      const { session } = await createReader();
      hookAfterGuards(async () => {
        await db
          .update(userSessions)
          .set({ revoked_at: new Date() })
          .where(eq(userSessions.id, session.sessionId));
      });

      const res = await getApi(session.cookie, '/emails/reviews');
      expectUnauthenticatedNoData(res.status, res.body);
    });

    it('T11-17 ordering: returns 401 before 404 on missing email or template id when session is revoked after guards', async () => {
      const { session: s1 } = await createReader();
      hookAfterGuards(async () => {
        await db
          .update(userSessions)
          .set({ revoked_at: new Date() })
          .where(eq(userSessions.id, s1.sessionId));
      });
      const resMail = await getApi(s1.cookie, '/emails/999999');
      expectUnauthenticatedNoData(resMail.status, resMail.body);

      const { session: s2 } = await createReader();
      hookAfterGuards(async () => {
        await db
          .update(userSessions)
          .set({ revoked_at: new Date() })
          .where(eq(userSessions.id, s2.sessionId));
      });
      const resTpl = await getApi(s2.cookie, '/emails/templates/999999');
      expectUnauthenticatedNoData(resTpl.status, resTpl.body);
    });

    it('B3 (isLiveById): missing setting rows enforce exact default boundaries (30m idle, 12h absolute) with far expires_at', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: BASE_NOW });
      const reader = await createReader();
      const sessionService = testApp.app.get(SessionService);
      const farExpires = new Date(BASE_NOW.getTime() + 48 * HOUR_MS);

      expect(await db.select({ key: systemSettings.key }).from(systemSettings)).toEqual([]);

      // Idle default = 30 minutes: live at exact 30m, expired at 30m + 1ms
      await db
        .update(userSessions)
        .set({
          created_at: BASE_NOW,
          last_seen_at: BASE_NOW,
          expires_at: farExpires,
        })
        .where(eq(userSessions.id, reader.session.sessionId));
      vi.setSystemTime(new Date(BASE_NOW.getTime() + 30 * MINUTE_MS));
      expect(await sessionService.isLiveById(reader.session.sessionId, reader.userId, db)).toBe(
        true,
      );
      vi.setSystemTime(new Date(BASE_NOW.getTime() + 30 * MINUTE_MS + 1));
      expect(await sessionService.isLiveById(reader.session.sessionId, reader.userId, db)).toBe(
        false,
      );

      // Absolute default = 12 hours: live at exact 12h (with fresh last_seen_at), expired at 12h + 1ms
      await db
        .update(userSessions)
        .set({
          created_at: BASE_NOW,
          last_seen_at: new Date(BASE_NOW.getTime() + 12 * HOUR_MS),
          expires_at: farExpires,
        })
        .where(eq(userSessions.id, reader.session.sessionId));
      vi.setSystemTime(new Date(BASE_NOW.getTime() + 12 * HOUR_MS));
      expect(await sessionService.isLiveById(reader.session.sessionId, reader.userId, db)).toBe(
        true,
      );
      vi.setSystemTime(new Date(BASE_NOW.getTime() + 12 * HOUR_MS + 1));
      expect(await sessionService.isLiveById(reader.session.sessionId, reader.userId, db)).toBe(
        false,
      );
    });

    it.each(['auth.session_idle_minutes', 'auth.session_absolute_hours'] as const)(
      'B3 (isLiveById): JSON null in %s fails schema validation instead of falling back to defaults',
      async (settingKey) => {
        const reader = await createReader();
        const sessionService = testApp.app.get(SessionService);

        // Seed corrupted JSON null value in jsonb NOT NULL column
        await db.execute(sql`
          INSERT INTO system_setting (key, value, created_at, created_by, updated_at, updated_by)
          VALUES (${settingKey}, 'null'::jsonb, NOW(), ${reader.userId}, NOW(), ${reader.userId})
        `);

        let caught: unknown;
        try {
          await sessionService.isLiveById(reader.session.sessionId, reader.userId, db);
        } catch (err) {
          caught = err;
        }
        expectSafe(
          caught instanceof ZodError,
          'isLiveById must reject JSON null session limit with ZodError',
        );

        const httpRes = await getApi(reader.session.cookie, '/emails');
        expect(httpRes.status).toBe(400);
        const body = httpRes.body as { code?: unknown } | null;
        expectSafe(
          body?.code === 'VALIDATION_FAILED',
          'corrupted JSON null setting must fail validation and never accept session',
        );
      },
    );
  },
);
