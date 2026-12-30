import { and, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  testSender,
  tmsTemplateDefinition,
} from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import type { Db } from '../../src/db/client.js';
import { PermissionGuard } from '../../src/modules/m1-platform/core/permission.guard.js';
import {
  rolePermissions,
  roles,
  userSessions,
  users,
} from '../../src/modules/m1-platform/schema.js';
import { emailMessages, emailTemplates } from '../../src/modules/m5-tickets/email/schema.js';
import { assignRolesToUser, insertTestCustomer } from '../helpers/rbac.js';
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
  'Task 11F: Email read APIs re-verify live session inside read tx (T11-17)',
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
      const [tpl] = await db
        .insert(emailTemplates)
        .values({
          customer_id: customerId,
          code: 'sess-read-tpl',
          name: 'Session Read Template',
          mode: 'CHAY_THU',
          ...tmsTemplateDefinition([testSender('sessread')]),
        })
        .returning({ id: emailTemplates.id });
      templateId = tpl!.id;

      await db.insert(emailMessages).values({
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
      // Ensure custom role always has both permissions before each test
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
    });

    async function createReader(): Promise<{ userId: number; session: FreshLoginSession }> {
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
      return { userId: user.id, session };
    }

    // eslint-disable-next-line @typescript-eslint/unbound-method
    const origCanActivate = PermissionGuard.prototype.canActivate;

    /**
     * Runs `mutateAfterGuards` strictly AFTER both AuthGuard and PermissionGuard have succeeded,
     * and BEFORE the controller calls into the read transaction.
     */
    function hookAfterGuards(mutateAfterGuards: () => Promise<void>): void {
      vi.spyOn(PermissionGuard.prototype, 'canActivate').mockImplementationOnce(async function (
        this: PermissionGuard,
        context,
      ) {
        const ok = await origCanActivate.call(this, context);
        if (ok) {
          await mutateAfterGuards();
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
      { label: 'EmailQueryService (GET /emails)', path: '/emails' },
      { label: 'EmailTemplateService (GET /emails/templates)', path: '/emails/templates' },
      { label: 'EmailHealthService (GET /emails/health)', path: '/emails/health' },
    ] as const;

    describe.each(THREE_SERVICES_ROUTES)('$label', ({ path }) => {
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

    it('T11-17 read-only: isLiveById executes inside read-only tx without acquiring row locks', async () => {
      const { session } = await createReader();
      const traces = await capturePerTxSql(db, async () => {
        const res = await getApi(session.cookie, '/emails');
        expect(res.status).toBe(200);
      });
      expect(traces).toHaveLength(1);
      expect(traces[0]!.config).toEqual({
        isolationLevel: 'repeatable read',
        accessMode: 'read only',
      });
      expect(traces[0]!.rowLocks).toEqual([]);
    });
  },
);
