import { isDeepStrictEqual } from 'node:util';
import {
  API_ERROR_CODES,
  M5_EMAIL_ERROR_CODES,
  type EmailMode,
  type EmailTemplateDto,
} from '@vpm/shared';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  testSender,
  tmsTemplateDefinition,
} from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectExactIdSet, expectSafe } from '../../../web/e2e/helpers-core.js';
import type { AuditActor } from '../../src/common/request-context.js';
import type { Db } from '../../src/db/client.js';
import { extractRows } from '../../src/db/pg-utils.js';
import { BossService } from '../../src/jobs/boss.service.js';
import { QUEUES } from '../../src/jobs/job-queue.js';
import { EmailTemplateService } from '../../src/modules/m5-tickets/email/email-template.service.js';
import { emailMessages, emailTemplates } from '../../src/modules/m5-tickets/email/schema.js';
import { emlKeyOf } from '../../src/storage/eml-store.js';
import { createAndLoginUser, insertTestCustomer, type LoggedInTestUser } from '../helpers/rbac.js';
import { sendJson, type ApiResult } from '../helpers/record-version.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';
import { getAuditRowsAfter, getMaxAuditId } from '../helpers/writer-verification.js';

const SYSTEM: AuditActor = { userId: null, source: 'SYSTEM' };
const KNOWN_CODES: readonly string[] = [...API_ERROR_CODES, ...M5_EMAIL_ERROR_CODES];

function answerOf({ status, body }: ApiResult): string {
  if (status < 400) {
    return String(status);
  }
  const { code } = (body ?? {}) as { code?: string };
  return `${status} ${KNOWN_CODES.find((known) => known === code) ?? '(unknown code)'}`;
}

describe('Email template rerun on MOI and 366-day boundary (#376)', { timeout: 30_000 }, () => {
  let testDb: TestDb;
  let testApp: TestApp;
  let db: Db;
  let boss: BossService;
  let admin: LoggedInTestUser;
  let customerA: number;
  let customerB: number;
  let serial = 0;

  beforeAll(async () => {
    testDb = await createTestDb();
    testApp = await createTestApp({ testDb, useRealHandle: true });
    db = testApp.db;
    boss = new BossService(testDb.handle!);
    await boss.start();
    const server = testApp.app.getHttpServer();
    admin = await createAndLoginUser(db, server, {
      username: 'rerun.range.admin',
      roleCodes: ['ADMIN'],
      all_stations: true,
    });
    customerA = (await insertTestCustomer(db, { name: 'Rerun Bank A' })).id;
    customerB = (await insertTestCustomer(db, { name: 'Rerun Bank B' })).id;
  }, 30_000);

  afterAll(async () => {
    await boss.stop();
    await testApp.close();
  });

  beforeEach(async () => {
    await db.execute(sql`DELETE FROM pgboss.job WHERE name = ${QUEUES.EMAIL_PROCESS}`);
    await db.delete(emailMessages);
    await db.delete(emailTemplates);
  });

  const call = (method: 'get' | 'post' | 'put', path: string, body?: Record<string, unknown>) =>
    sendJson(testApp.app.getHttpServer(), admin, method, `/emails${path}`, body);

  const service = () => testApp.app.get(EmailTemplateService, { strict: false });

  const addTemplate = async (code: string, customerId: number, mode: EmailMode = 'OFF') => {
    const { id } = await awaitSensitiveDb(
      'create a template',
      service().create(SYSTEM, {
        customerId,
        code,
        name: `Template ${code}`,
        definition: tmsTemplateDefinition([testSender(code)]),
      }),
    );
    if (mode !== 'OFF') {
      await service().setMode(SYSTEM, id, mode);
    }
    const res = await call('get', `/templates/${id}`);
    expect(answerOf(res)).toBe('200');
    return res.body as EmailTemplateDto;
  };

  const addMail = async (
    dto: EmailTemplateDto,
    receivedAtIso: string,
    state: 'MOI' | 'DA_PHAN_TICH' = 'MOI',
  ) => {
    serial += 1;
    const sourceId = `file:rerun-${serial}.eml`;
    const received_at = new Date(receivedAtIso);
    const [row] = await awaitSensitiveDb(
      'insert a mail',
      db
        .insert(emailMessages)
        .values({
          gmail_message_id: sourceId,
          sender: '',
          subject: 'Rerun test',
          received_at,
          eml_path: emlKeyOf(sourceId, received_at),
          state,
          customer_id: dto.customer.id,
          template_id: dto.id,
        })
        .returning({ id: emailMessages.id }),
    );
    return row!.id;
  };

  const queuedIds = async () =>
    extractRows<{ id: number }>(
      await db.execute(sql`
        SELECT (data ->> 'email_id')::int AS id FROM pgboss.job
        WHERE name = ${QUEUES.EMAIL_PROCESS} ORDER BY 1
      `),
    ).map(({ id }) => id);

  const allMailsSnapshot = () =>
    awaitSensitiveDb(
      'snapshot email_message',
      db.select().from(emailMessages).orderBy(asc(emailMessages.id)),
    );

  const templateRowOf = async (id: number) => {
    const [row] = await awaitSensitiveDb(
      'read email_template',
      db.select().from(emailTemplates).where(eq(emailTemplates.id, id)),
    );
    return row!;
  };

  it('T376-100 turning a template from OFF to CHAY_THU via API then calling POST /emails/templates/:id/reprocess queues its MOI mails without touching another template', async () => {
    const target = await addTemplate('rerun-off-a', customerA, 'OFF');
    const other = await addTemplate('rerun-off-b', customerB, 'CHAY_THU');

    const moiIn1 = await addMail(target, '2026-12-21T00:00:00+07:00', 'MOI');
    const moiIn2 = await addMail(target, '2026-12-21T23:59:59+07:00', 'MOI');
    const moiOut = await addMail(target, '2026-12-20T23:59:59+07:00', 'MOI');
    const otherMoi = await addMail(other, '2026-12-21T12:00:00+07:00', 'MOI');

    const otherTemplateBefore = await templateRowOf(other.id);
    const mailsBefore = await allMailsSnapshot();

    // Still OFF -> refused.
    const refused = await call('post', `/templates/${target.id}/reprocess`, {
      from: '2026-12-21',
      to: '2026-12-21',
    });
    expect(answerOf(refused)).toBe('422 EMAIL_TEMPLATE_OFF');
    expect(await queuedIds()).toEqual([]);

    // Switch OFF -> CHAY_THU through real API.
    const modeRes = await call('put', `/templates/${target.id}/mode`, {
      base_version: target.version,
      mode: 'CHAY_THU',
    });
    expect(answerOf(modeRes)).toBe('200');
    expect((modeRes.body as EmailTemplateDto).mode).toBe('CHAY_THU');
    expect(await queuedIds()).toEqual([]);

    const auditBefore = await getMaxAuditId(db);
    const rerunRes = await call('post', `/templates/${target.id}/reprocess`, {
      from: '2026-12-21',
      to: '2026-12-21',
    });
    expect(answerOf(rerunRes)).toBe('200');
    expectSafe(
      isDeepStrictEqual(rerunRes.body, { queued: 2 }),
      'T376-100: expected 2 MOI mails to be queued',
    );
    expectExactIdSet(await queuedIds(), [moiIn1, moiIn2], 'T376-100 queued MOI ids', {
      ordered: true,
    });

    const audits = await getAuditRowsAfter(db, auditBefore);
    expectSafe(
      isDeepStrictEqual(
        audits.map(({ entity, entity_id, field, old_value, new_value, user_id, source }) => ({
          entity,
          entity_id,
          field,
          old_value,
          new_value,
          user_id,
          source,
        })),
        [
          {
            entity: 'email_template',
            entity_id: String(target.id),
            field: 'reprocess',
            old_value: null,
            new_value: JSON.stringify({ from: '2026-12-21', to: '2026-12-21', queued: 2 }),
            user_id: admin.id,
            source: 'WEB',
          },
        ],
      ),
      'T376-100: reprocess audit row mismatch',
    );

    // Other template and all mail rows (including moiOut and otherMoi) stay untouched.
    expectSafe(
      isDeepStrictEqual(await templateRowOf(other.id), otherTemplateBefore),
      'T376-100: other template must not change',
    );
    expectSafe(
      isDeepStrictEqual(await allMailsSnapshot(), mailsBefore),
      'T376-100: queuing reprocess must not mutate stored mail rows',
    );
    // Verify moiOut and otherMoi were never queued.
    expect((await queuedIds()).includes(moiOut)).toBe(false);
    expect((await queuedIds()).includes(otherMoi)).toBe(false);
  });

  it('T376-101 template reprocess accepts an exact 366-day range and rejects 367 days without changing any mail', async () => {
    const target = await addTemplate('rerun-366-a', customerA, 'CHAY_THU');
    const other = await addTemplate('rerun-366-b', customerB, 'CHAY_THU');

    const beforeDay1 = await addMail(target, '2025-12-31T23:59:59+07:00', 'DA_PHAN_TICH');
    const onDay1 = await addMail(target, '2026-01-01T00:00:00+07:00', 'DA_PHAN_TICH');
    const onDay366 = await addMail(target, '2027-01-01T23:59:59+07:00', 'MOI');
    const onDay367 = await addMail(target, '2027-01-02T00:00:00+07:00', 'MOI');
    const otherMail = await addMail(other, '2026-06-15T12:00:00+07:00', 'MOI');

    const mailsBefore = await allMailsSnapshot();
    const auditBeforeReject = await getMaxAuditId(db);

    // 367 days (2026-01-01 through 2027-01-02 inclusive): rejected, no jobs, no audit, no mail change.
    const rejected = await call('post', `/templates/${target.id}/reprocess`, {
      from: '2026-01-01',
      to: '2027-01-02',
    });
    expect(answerOf(rejected)).toBe('400 VALIDATION_FAILED');
    expect(await queuedIds()).toEqual([]);
    expect(await getMaxAuditId(db)).toBe(auditBeforeReject);
    expectSafe(
      isDeepStrictEqual(await allMailsSnapshot(), mailsBefore),
      'T376-101: rejected 367-day range must not change any mail',
    );

    // Exact 366 days (2026-01-01 through 2027-01-01 inclusive): accepted.
    const accepted = await call('post', `/templates/${target.id}/reprocess`, {
      from: '2026-01-01',
      to: '2027-01-01',
    });
    expect(answerOf(accepted)).toBe('200');
    expectSafe(
      isDeepStrictEqual(accepted.body, { queued: 2 }),
      'T376-101: exact 366-day range must queue both boundary mails',
    );
    expectExactIdSet(await queuedIds(), [onDay1, onDay366], 'T376-101 exact 366-day queued ids', {
      ordered: true,
    });
    expect((await queuedIds()).includes(beforeDay1)).toBe(false);
    expect((await queuedIds()).includes(onDay367)).toBe(false);
    expect((await queuedIds()).includes(otherMail)).toBe(false);

    const audits = await getAuditRowsAfter(db, auditBeforeReject);
    expectSafe(
      isDeepStrictEqual(
        audits.map(({ entity, entity_id, field, old_value, new_value, user_id, source }) => ({
          entity,
          entity_id,
          field,
          old_value,
          new_value,
          user_id,
          source,
        })),
        [
          {
            entity: 'email_template',
            entity_id: String(target.id),
            field: 'reprocess',
            old_value: null,
            new_value: JSON.stringify({ from: '2026-01-01', to: '2027-01-01', queued: 2 }),
            user_id: admin.id,
            source: 'WEB',
          },
        ],
      ),
      'T376-101: exact 366-day reprocess audit row mismatch',
    );
    expectSafe(
      isDeepStrictEqual(await allMailsSnapshot(), mailsBefore),
      'T376-101: stored mail rows must stay unchanged after enqueue',
    );
  });
});
