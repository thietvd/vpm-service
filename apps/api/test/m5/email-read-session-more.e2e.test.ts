import { isDeepStrictEqual } from 'node:util';
import { asc, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  testSender,
  tmsTemplateDefinition,
} from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectExactIdSet, expectSafe } from '../../../web/e2e/helpers-core.js';
import type { Db } from '../../src/db/client.js';
import { PermissionGuard } from '../../src/modules/m1-platform/core/permission.guard.js';
import { userSessions } from '../../src/modules/m1-platform/schema.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { emlKeyOf } from '../../src/storage/eml-store.js';
import { reviewMailValues } from '../helpers/email-review-mails.js';
import { MemoryEmlStore } from '../helpers/memory-eml-store.js';
import { assignRolesToUser, insertTestCustomer, insertTestStation } from '../helpers/rbac.js';
import { insertEmailMessageSafe, insertEmailTemplateSafe } from '../helpers/sensitive-db.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { insertTestUser } from '../helpers/test-user.js';
import {
  awaitSensitiveRequest,
  createCustomRole,
  loginFresh,
  type FreshLoginSession,
} from '../helpers/writer-verification.js';

const MINUTE_MS = 60 * 1000;
const AT = new Date('2026-12-09T03:00:05Z');
const DAY = 'from=2026-12-09&to=2026-12-09';
const SOURCE_ID = 'file:sess-more-waiting.eml';
const ROLE_CODE = 'EMAIL_READ_SESS_MORE';

type Loss = 'revoked' | 'expired';
type Route =
  | 'GET /emails/:id'
  | 'GET /emails/:id/source'
  | 'GET /emails/queue'
  | 'GET /emails/queue/alert'
  | 'GET /emails/reviews'
  | 'GET /emails/reviews/summary'
  | 'GET /emails/templates/:id';

/** `email-read-session.e2e.test.ts` already revokes the session on the two routes left out here. */
const LOST: [Loss, Route][] = [
  ['revoked', 'GET /emails/:id'],
  ['revoked', 'GET /emails/:id/source'],
  ['revoked', 'GET /emails/queue'],
  ['revoked', 'GET /emails/reviews/summary'],
  ['revoked', 'GET /emails/templates/:id'],
  ['expired', 'GET /emails/:id'],
  ['expired', 'GET /emails/:id/source'],
  ['expired', 'GET /emails/queue'],
  ['expired', 'GET /emails/reviews/summary'],
  ['expired', 'GET /emails/templates/:id'],
  ['expired', 'GET /emails/queue/alert'],
  ['expired', 'GET /emails/reviews'],
];

function expectUnauthenticatedNoData(status: number, body: unknown): void {
  expect(status).toBe(401);
  expectSafe(
    isDeepStrictEqual(body, { code: 'UNAUTHENTICATED', message: 'Authentication required' }),
    'the 401 answer must hold the code and the message only',
  );
}

describe('T376-76: a session lost between the guards and the read', { timeout: 30_000 }, () => {
  const store = new MemoryEmlStore();
  let testApp: TestApp;
  let db: Db;
  let waitingId: number;
  let reviewId: number;
  let templateId: number;
  let userSeq = 0;

  beforeAll(async () => {
    testApp = await createTestApp({ emlStore: store });
    db = testApp.db;
    const customerId = (await insertTestCustomer(db, { name: 'Session More Bank' })).id;
    const stationId = (await insertTestStation(db, { name: 'Session More' })).id;
    const [device] = await db
      .insert(equipment)
      .values({
        serial_no: 'SESSION-MORE',
        equipment_type: 'CRS',
        customer_id: customerId,
        station_id: stationId,
      })
      .returning({ id: equipment.id });
    const addTemplate = (code: string) =>
      insertEmailTemplateSafe(db, {
        customer_id: customerId,
        code,
        name: code,
        mode: 'CHAY_THU',
        ...tmsTemplateDefinition([testSender(code)]),
      });
    await addTemplate('sess-more-other');
    templateId = (await addTemplate('sess-more')).id;

    reviewId = (
      await insertEmailMessageSafe(
        db,
        reviewMailValues({
          customerId,
          deviceId: device!.id,
          stationThen: stationId,
          line: 'CRS',
        }),
      )
    ).id;
    const key = emlKeyOf(SOURCE_ID, AT);
    store.stored.set(key, Buffer.from('Content-Type: text/plain\r\n\r\nSession more body'));
    waitingId = (
      await insertEmailMessageSafe(db, {
        gmail_message_id: SOURCE_ID,
        sender: testSender('sess-more'),
        subject: 'Alert Subject',
        received_at: AT,
        state: 'HANG_DOI_TAY',
        reason: 'KHONG_TIM_THAY_THIET_BI',
        customer_id: customerId,
        template_id: templateId,
        eml_path: key,
      })
    ).id;
    await createCustomRole(db, {
      code: ROLE_CODE,
      permissions: ['email.handle', 'email_template.manage'],
    });
    // Somebody else stays logged in during every case.
    await createReader();
  }, 30_000);

  afterAll(async () => {
    await testApp.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function createReader(): Promise<FreshLoginSession> {
    userSeq += 1;
    const user = await insertTestUser(db, {
      username: `email.sess.more.${userSeq}`,
      all_stations: true,
    });
    await assignRolesToUser(db, user.id, [ROLE_CODE]);
    return loginFresh(db, testApp.app.getHttpServer(), user.username, user.password);
  }

  // eslint-disable-next-line @typescript-eslint/unbound-method
  const origCanActivate = PermissionGuard.prototype.canActivate;

  /** Runs `lose` once, after both guards let the request in and before the controller runs. */
  function hookAfterGuards(lose: () => Promise<unknown>) {
    const ran = vi.fn(lose);
    vi.spyOn(PermissionGuard.prototype, 'canActivate').mockImplementationOnce(async function (
      this: PermissionGuard,
      context,
    ) {
      const ok = await origCanActivate.call(this, context);
      if (ok) {
        await ran();
      }
      return ok;
    });
    return ran;
  }

  const LOSE: Record<Loss, () => Partial<typeof userSessions.$inferInsert>> = {
    revoked: () => ({ revoked_at: new Date() }),
    expired: () => ({ expires_at: new Date(Date.now() - MINUTE_MS) }),
  };

  const idsOf = (body: unknown) => (body as { items: { id: number }[] }).items.map(({ id }) => id);

  /** The path of each route, and what a live session must get from it. */
  const ROUTES: Record<Route, { path: () => string; expectData: (body: unknown) => void }> = {
    'GET /emails/:id': {
      path: () => `/emails/${waitingId}`,
      expectData: (body) => expect((body as { id: number }).id).toBe(waitingId),
    },
    'GET /emails/:id/source': {
      path: () => `/emails/${waitingId}/source`,
      expectData: (body) =>
        expectSafe(
          JSON.stringify(body).includes('Session more body'),
          'the source must hold the text of the mail',
        ),
    },
    'GET /emails/queue': {
      path: () => '/emails/queue',
      expectData: (body) => expectExactIdSet(idsOf(body), [waitingId], 'T376-76 the queue'),
    },
    'GET /emails/queue/alert': {
      path: () => '/emails/queue/alert',
      expectData: (body) => expect((body as { waiting: number }).waiting).toBe(1),
    },
    'GET /emails/reviews': {
      path: () => `/emails/reviews?${DAY}`,
      expectData: (body) =>
        expectExactIdSet(
          (body as { items: { email: { id: number } }[] }).items.map(({ email }) => email.id),
          [reviewId],
          'T376-76 the reviews',
        ),
    },
    'GET /emails/reviews/summary': {
      path: () => `/emails/reviews/summary?${DAY}`,
      expectData: (body) => {
        const { total, unreviewed } = body as { total: number; unreviewed: number };
        expect({ total, unreviewed }).toEqual({ total: 1, unreviewed: 1 });
      },
    },
    'GET /emails/templates/:id': {
      path: () => `/emails/templates/${templateId}`,
      expectData: (body) => expect((body as { id: number }).id).toBe(templateId),
    },
  };

  it.each(LOST)(
    'T376-76 a session that is %s after the guards gets 401 and no data: %s',
    async (loss, route) => {
      const { path, expectData } = ROUTES[route];
      const { cookie, sessionId } = await createReader();
      const get = () =>
        awaitSensitiveRequest(
          route,
          request(testApp.app.getHttpServer())
            .get(`/api/v1${path()}`)
            .set('Connection', 'close')
            .set('Cookie', cookie),
        );

      const live = await get();
      expect(live.status).toBe(200);
      expectData(live.body);

      const sessions = () =>
        db
          .select({ id: userSessions.id, revoked: userSessions.revoked_at })
          .from(userSessions)
          .orderBy(asc(userSessions.id));
      const lose = hookAfterGuards(() =>
        db.update(userSessions).set(LOSE[loss]()).where(eq(userSessions.id, sessionId)),
      );
      const before = (await sessions()).filter(({ id }) => id !== sessionId);
      const lost = await get();
      expect(lose).toHaveBeenCalledTimes(1);
      expectUnauthenticatedNoData(lost.status, lost.body);
      expectSafe(
        isDeepStrictEqual(
          (await sessions()).filter(({ id }) => id !== sessionId),
          before,
        ),
        'the session of somebody else has changed',
      );
    },
  );
});
