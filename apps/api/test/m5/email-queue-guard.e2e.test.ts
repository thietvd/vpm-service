import { isDeepStrictEqual } from 'node:util';
import {
  API_ERROR_CODES,
  M5_EMAIL_ERROR_CODES,
  type EmailListItemDto,
  type Page,
  type ParsedEmailV1,
} from '@vpm/shared';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  TMS_SENDER,
  tmsTemplateDefinition,
} from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectExactIdSet, expectSafe } from '../../../web/e2e/helpers-core.js';
import type { AuditActor } from '../../src/common/request-context.js';
import type { Db } from '../../src/db/client.js';
import { ADVISORY_LOCKS } from '../../src/db/pg-utils.js';
import { EmailTemplateService } from '../../src/modules/m5-tickets/email/email-template.service.js';
import { emailMessages, type EmailMessageRow } from '../../src/modules/m5-tickets/email/schema.js';
import { emlKeyOf } from '../../src/storage/eml-store.js';
import { raceBlockerThenWaiterOnAdvisoryLock } from '../helpers/advisory-race.js';
import { TYPED, TYPED_NOTE } from '../helpers/email-fixtures.js';
import { MemoryEmlStore, tmsMailOf } from '../helpers/email-pipeline.js';
import { createAndLoginUser, insertTestCustomer, type LoggedInTestUser } from '../helpers/rbac.js';
import { sendJson, type ApiResult, type ApiSession } from '../helpers/record-version.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { getAuditRowsAfter, getMaxAuditId, HAS_POSTGRES } from '../helpers/writer-verification.js';

const SYSTEM: AuditActor = { userId: null, source: 'SYSTEM' };
const AT = new Date('2026-12-09T03:00:00Z');
const KNOWN_CODES: readonly string[] = [...API_ERROR_CODES, ...M5_EMAIL_ERROR_CODES];

const KW_SUBJECT = 'qksubject91';
const KW_SENDER = 'qksender92';
const KW_REF = 'INC990000000093';
const KW_TERM = '00990094';

const MANUAL_BODY_BASE = {
  equipment_id: null,
  reference_no: TYPED.reference_no,
  fault_start_time: TYPED.fault_start_time,
  fault_description: TYPED.fault_description,
  tower: 'RIGHT' as const,
  contact_name: TYPED.contact_name,
  contact_phone: TYPED.contact_phone,
};

const CONCURRENT_MANUAL = [
  {
    equipment_id: null,
    reference_no: 'INC000000000901',
    fault_start_time: '2026-12-09T08:15:00+07:00',
    fault_description: 'Concurrent manual description A',
    tower: 'LEFT' as const,
    contact_name: 'Concurrent Person A',
    contact_phone: '0900000021',
  },
  {
    equipment_id: null,
    reference_no: 'INC000000000902',
    fault_start_time: '2026-12-09T08:45:00+07:00',
    fault_description: 'Concurrent manual description B',
    tower: 'RIGHT' as const,
    contact_name: 'Concurrent Person B',
    contact_phone: '0900000022',
  },
] as const;

const CONCURRENT_NOTES = ['Concurrent ignore note A', 'Concurrent ignore note B'] as const;

const parsedWith = (terminal_no: string) => ({ v: 1, terminal_no }) as ParsedEmailV1;

function answerOf({ status, body }: ApiResult): string {
  if (status < 400) {
    return String(status);
  }
  const { code, details } = (body ?? {}) as {
    code?: string;
    details?: { current_version?: unknown };
  };
  const current = details?.current_version;
  return [
    status,
    KNOWN_CODES.find((known) => known === code) ?? '(unknown code)',
    ...(Number.isInteger(current) ? [`current=${String(current)}`] : []),
  ].join(' ');
}

describe(
  'Manual queue filters, disallowed states and concurrent snapshot (#376)',
  { timeout: 30_000 },
  () => {
    const store = new MemoryEmlStore();
    let testApp: TestApp;
    let db: Db;
    let templates: EmailTemplateService;
    let coordA: LoggedInTestUser;
    let coordB: LoggedInTestUser;
    let customerId: number;
    let templateId: number;
    let serial = 0;

    beforeAll(async () => {
      testApp = await createTestApp({ emlStore: store });
      db = testApp.db;
      templates = testApp.app.get(EmailTemplateService, { strict: false });
      customerId = (await insertTestCustomer(db, { name: 'Queue Guard Bank' })).id;
      const server = testApp.app.getHttpServer();
      coordA = await createAndLoginUser(db, server, {
        username: 'queue.guard.coord.a',
        roleCodes: ['COORD'],
        all_stations: true,
      });
      coordB = await createAndLoginUser(db, server, {
        username: 'queue.guard.coord.b',
        roleCodes: ['COORD'],
        all_stations: true,
      });
      const created = await templates.create(SYSTEM, {
        customerId,
        code: 'queue-guard-tms',
        name: 'Queue Guard Template',
        definition: tmsTemplateDefinition([TMS_SENDER]),
      });
      templateId = (await templates.setMode(SYSTEM, created.id, 'CHAY_THU')).id;
    }, 30_000);

    afterAll(async () => {
      await testApp.close();
    });

    beforeEach(async () => {
      await db.delete(emailMessages);
      store.stored.clear();
    });

    const call = (
      session: ApiSession,
      method: 'get' | 'post' | 'put',
      path: string,
      body?: Record<string, unknown>,
    ) => sendJson(testApp.app.getHttpServer(), session, method, `/emails${path}`, body);

    const insertMail = async (
      values: Partial<typeof emailMessages.$inferInsert> = {},
      withStoredEml = false,
    ) => {
      serial += 1;
      const sourceId = `file:qguard-${serial}.eml`;
      const emlPath = withStoredEml ? emlKeyOf(sourceId, AT) : null;
      if (withStoredEml && emlPath !== null) {
        const raw = await tmsMailOf(sourceId, { inc: String(serial).padStart(12, '0') }).fetchRaw();
        store.stored.set(emlPath, raw);
      }
      const [row] = await awaitSensitiveDb(
        'insert queue guard mail',
        db
          .insert(emailMessages)
          .values({
            gmail_message_id: sourceId,
            sender: 'plain@example.com',
            subject: 'Plain queue subject',
            received_at: AT,
            customer_id: customerId,
            template_id: templateId,
            eml_path: emlPath,
            state: 'HANG_DOI_TAY',
            reason: 'KHONG_KHOP_MAU',
            ...values,
          })
          .returning({ id: emailMessages.id }),
      );
      return row!.id;
    };

    const allMailsSnapshot = () =>
      awaitSensitiveDb(
        'snapshot email_message',
        db.select().from(emailMessages).orderBy(asc(emailMessages.id)),
      );

    const rowOf = async (id: number): Promise<EmailMessageRow> => {
      const [row] = await awaitSensitiveDb(
        'read email_message',
        db.select().from(emailMessages).where(eq(emailMessages.id, id)),
      );
      return row!;
    };

    it('T376-106 GET /emails/queue filters q across subject, sender, reference_no and terminal_no while excluding non-queue mails', async () => {
      const qSubj = await insertMail({
        subject: `Alert ${KW_SUBJECT} text`,
        sender: 'plain1@example.com',
        reference_no: 'INC110000000001',
        parsed: parsedWith('00110001'),
      });
      const qSender = await insertMail({
        subject: 'Plain alert 2',
        sender: `${KW_SENDER}@example.com`,
        reference_no: 'INC110000000002',
        parsed: parsedWith('00110002'),
      });
      const qRef = await insertMail({
        subject: 'Plain alert 3',
        sender: 'plain3@example.com',
        reference_no: KW_REF,
        parsed: parsedWith('00110003'),
      });
      const qTerm = await insertMail({
        subject: 'Plain alert 4',
        sender: 'plain4@example.com',
        reference_no: 'INC110000000004',
        parsed: parsedWith(KW_TERM),
      });
      // Queued mail matching none of the four keywords.
      await insertMail({
        subject: 'Plain alert 5',
        sender: 'plain5@example.com',
        reference_no: 'INC110000000005',
        parsed: parsedWith('00110005'),
      });

      // Non-queue mails matching each of the four keywords must never appear in GET /emails/queue.
      await insertMail({
        state: 'DA_PHAN_TICH',
        reason: null,
        subject: `Alert ${KW_SUBJECT} text`,
      });
      await insertMail({
        state: 'MOI',
        reason: null,
        sender: `${KW_SENDER}@example.com`,
      });
      await insertMail({
        state: 'BO_QUA',
        reason: 'RE_FW',
        reference_no: KW_REF,
      });
      await insertMail({
        state: 'LOI',
        reason: null,
        parsed: parsedWith(KW_TERM),
      });

      const queryCases: [string, string, number[]][] = [
        ['subject', KW_SUBJECT.toUpperCase(), [qSubj]],
        ['sender', KW_SENDER.toUpperCase(), [qSender]],
        ['reference_no', KW_REF.toLowerCase(), [qRef]],
        ['terminal_no', KW_TERM, [qTerm]],
        ['no-match', 'qknomatch999', []],
      ];

      for (const [label, q, expectedIds] of queryCases) {
        const res = await call(coordA, 'get', `/queue?q=${encodeURIComponent(q)}`);
        expect(answerOf(res)).toBe('200');
        const page = res.body as Page<EmailListItemDto>;
        expectExactIdSet(
          page.items.map((item) => item.id),
          expectedIds,
          `T376-106 queue filter by ${label}`,
          { ordered: true },
        );
        expect(page.total).toBe(expectedIds.length);
      }
    });

    it('T376-107 disallowed GĐ2 action×state pairs return 422 EMAIL_STATE_NOT_ALLOWED with mail rows and audit log unchanged', async () => {
      const moiId = await insertMail({ state: 'MOI', reason: null }, true);
      const loiId = await insertMail({ state: 'LOI', reason: null }, true);
      const boQuaId = await insertMail({ state: 'BO_QUA', reason: 'RE_FW' }, true);
      // Decoy mail must stay unchanged across every rejected call.
      await insertMail({ state: 'HANG_DOI_TAY', reason: 'KHONG_KHOP_MAU' }, true);

      const rejectedPairs: [string, 'put' | 'post', string, Record<string, unknown>][] = [
        ['edit MOI', 'put', `/${moiId}/manual`, { base_version: 1, ...MANUAL_BODY_BASE }],
        ['edit LOI', 'put', `/${loiId}/manual`, { base_version: 1, ...MANUAL_BODY_BASE }],
        ['edit BO_QUA', 'put', `/${boQuaId}/manual`, { base_version: 1, ...MANUAL_BODY_BASE }],
        ['ignore MOI', 'post', `/${moiId}/ignore`, { base_version: 1, note: TYPED_NOTE }],
        ['ignore LOI', 'post', `/${loiId}/ignore`, { base_version: 1, note: TYPED_NOTE }],
        ['reprocess LOI', 'post', `/${loiId}/reprocess`, {}],
      ];

      for (const [label, method, path, body] of rejectedPairs) {
        const mailsBefore = await allMailsSnapshot();
        const auditBefore = await getMaxAuditId(db);

        const res = await call(coordA, method, path, body);
        expect(answerOf(res), `T376-107 ${label}`).toBe('422 EMAIL_STATE_NOT_ALLOWED');
        expectSafe(
          isDeepStrictEqual(await allMailsSnapshot(), mailsBefore),
          'T376-107: rejected action must not change any mail row',
        );
        expect(await getAuditRowsAfter(db, auditBefore)).toEqual([]);
      }

      // Control: the same caller and payloads succeed on HANG_DOI_TAY mails.
      const ctrlEdit = await insertMail({ state: 'HANG_DOI_TAY', reason: 'KHONG_KHOP_MAU' }, true);
      const ctrlIgnore = await insertMail(
        { state: 'HANG_DOI_TAY', reason: 'KHONG_KHOP_MAU' },
        true,
      );
      const ctrlReprocess = await insertMail(
        { state: 'HANG_DOI_TAY', reason: 'KHONG_KHOP_MAU' },
        true,
      );

      expect(
        answerOf(
          await call(coordA, 'put', `/${ctrlEdit}/manual`, {
            base_version: 1,
            ...MANUAL_BODY_BASE,
          }),
        ),
      ).toBe('200');
      expect(
        answerOf(
          await call(coordA, 'post', `/${ctrlIgnore}/ignore`, {
            base_version: 1,
            note: TYPED_NOTE,
          }),
        ),
      ).toBe('200');
      expect(answerOf(await call(coordA, 'post', `/${ctrlReprocess}/reprocess`, {}))).toBe('200');
    });

    describe.skipIf(!HAS_POSTGRES)('PostgreSQL concurrent version conflict snapshot', () => {
      const race = <TBlocker, TWaiter>(
        blocker: () => Promise<TBlocker>,
        waiter: () => Promise<TWaiter>,
      ) =>
        raceBlockerThenWaiterOnAdvisoryLock(
          { db, lockKey: [ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS, customerId] },
          blocker,
          waiter,
        );

      it('T376-108 two users racing with the same base_version produce one 200 and one 409 STALE_VERSION, keeping exact winner row columns and audit rows', async () => {
        // (a) Concurrent PUT /emails/:id/manual with two different users and two different payloads.
        const decoyId = await insertMail({ state: 'HANG_DOI_TAY', reason: 'KHONG_KHOP_MAU' });
        const decoyBefore = await rowOf(decoyId);
        const manualMailId = await insertMail({ state: 'HANG_DOI_TAY', reason: 'KHONG_KHOP_MAU' });
        const manualBefore = await rowOf(manualMailId);
        const auditBeforeManual = await getMaxAuditId(db);

        const { blockerResult: manualWinnerRes, waiterResult: manualLoserRes } = await race(
          () =>
            call(coordA, 'put', `/${manualMailId}/manual`, {
              base_version: 1,
              ...CONCURRENT_MANUAL[0],
            }),
          () =>
            call(coordB, 'put', `/${manualMailId}/manual`, {
              base_version: 1,
              ...CONCURRENT_MANUAL[1],
            }),
        );

        expect([answerOf(manualWinnerRes), answerOf(manualLoserRes)]).toEqual([
          '200',
          '409 STALE_VERSION current=2',
        ]);

        const manualWinnerPayload = CONCURRENT_MANUAL[0];
        const manualAfter = await rowOf(manualMailId);
        expectSafe(
          manualAfter.manual_edited_at !== null &&
            isDeepStrictEqual(manualAfter, {
              ...manualBefore,
              manual_equipment_id: null,
              manual_edit: {
                v: 1,
                reference_no: manualWinnerPayload.reference_no,
                fault_start_time: manualWinnerPayload.fault_start_time,
                fault_description: manualWinnerPayload.fault_description,
                tower: manualWinnerPayload.tower,
                contact_name: manualWinnerPayload.contact_name,
                contact_phone: manualWinnerPayload.contact_phone,
              },
              manual_edited_by: coordA.id,
              manual_edited_at: manualAfter.manual_edited_at,
              version: 2,
              updated_at: manualAfter.updated_at,
            }),
          'T376-108: stored row after concurrent updateManual must match exact winner snapshot',
        );
        expectSafe(
          isDeepStrictEqual(await rowOf(decoyId), decoyBefore),
          'T376-108: decoy mail must stay unchanged after concurrent updateManual',
        );

        const manualAudits = await getAuditRowsAfter(db, auditBeforeManual);
        expectSafe(
          isDeepStrictEqual(
            manualAudits.map(
              ({ entity, entity_id, field, old_value, new_value, user_id, source }) => ({
                entity,
                entity_id,
                field,
                old_value,
                new_value,
                user_id,
                source,
              }),
            ),
            [
              {
                entity: 'email_message',
                entity_id: String(manualMailId),
                field: 'reference_no',
                old_value: null,
                new_value: manualWinnerPayload.reference_no,
                user_id: coordA.id,
                source: 'WEB',
              },
              {
                entity: 'email_message',
                entity_id: String(manualMailId),
                field: 'fault_start_time',
                old_value: null,
                new_value: manualWinnerPayload.fault_start_time,
                user_id: coordA.id,
                source: 'WEB',
              },
              {
                entity: 'email_message',
                entity_id: String(manualMailId),
                field: 'fault_description',
                old_value: null,
                new_value: '***',
                user_id: coordA.id,
                source: 'WEB',
              },
              {
                entity: 'email_message',
                entity_id: String(manualMailId),
                field: 'tower',
                old_value: null,
                new_value: manualWinnerPayload.tower,
                user_id: coordA.id,
                source: 'WEB',
              },
              {
                entity: 'email_message',
                entity_id: String(manualMailId),
                field: 'contact_name',
                old_value: null,
                new_value: '***',
                user_id: coordA.id,
                source: 'WEB',
              },
              {
                entity: 'email_message',
                entity_id: String(manualMailId),
                field: 'contact_phone',
                old_value: null,
                new_value: '***',
                user_id: coordA.id,
                source: 'WEB',
              },
            ],
          ),
          'T376-108: audit rows after concurrent updateManual must match only the winner',
        );

        // (b) Concurrent POST /emails/:id/ignore with two different users and two different notes.
        const ignoreMailId = await insertMail({ state: 'HANG_DOI_TAY', reason: 'KHONG_KHOP_MAU' });
        const ignoreBefore = await rowOf(ignoreMailId);
        const auditBeforeIgnore = await getMaxAuditId(db);

        const { blockerResult: ignoreWinnerRes, waiterResult: ignoreLoserRes } = await race(
          () =>
            call(coordA, 'post', `/${ignoreMailId}/ignore`, {
              base_version: 1,
              note: CONCURRENT_NOTES[0],
            }),
          () =>
            call(coordB, 'post', `/${ignoreMailId}/ignore`, {
              base_version: 1,
              note: CONCURRENT_NOTES[1],
            }),
        );

        expect([answerOf(ignoreWinnerRes), answerOf(ignoreLoserRes)]).toEqual([
          '200',
          '409 STALE_VERSION current=2',
        ]);

        const ignoreAfter = await rowOf(ignoreMailId);
        expectSafe(
          ignoreAfter.ignored_at !== null &&
            isDeepStrictEqual(ignoreAfter, {
              ...ignoreBefore,
              state: 'BO_QUA',
              reason: 'TU_CHOI_THU_CONG',
              lifecycle: null,
              head_email_id: null,
              ignored_note: CONCURRENT_NOTES[0],
              ignored_by: coordA.id,
              ignored_at: ignoreAfter.ignored_at,
              version: 2,
              updated_at: ignoreAfter.updated_at,
            }),
          'T376-108: stored row after concurrent ignore must match exact winner snapshot',
        );
        expectSafe(
          isDeepStrictEqual(await rowOf(decoyId), decoyBefore),
          'T376-108: decoy mail must stay unchanged after concurrent ignore',
        );

        const ignoreAudits = await getAuditRowsAfter(db, auditBeforeIgnore);
        expectSafe(
          isDeepStrictEqual(
            ignoreAudits.map(
              ({ entity, entity_id, field, old_value, new_value, user_id, source }) => ({
                entity,
                entity_id,
                field,
                old_value,
                new_value,
                user_id,
                source,
              }),
            ),
            [
              {
                entity: 'email_message',
                entity_id: String(ignoreMailId),
                field: 'state',
                old_value: 'HANG_DOI_TAY',
                new_value: 'BO_QUA',
                user_id: coordA.id,
                source: 'WEB',
              },
              {
                entity: 'email_message',
                entity_id: String(ignoreMailId),
                field: 'reason',
                old_value: 'KHONG_KHOP_MAU',
                new_value: 'TU_CHOI_THU_CONG',
                user_id: coordA.id,
                source: 'WEB',
              },
              {
                entity: 'email_message',
                entity_id: String(ignoreMailId),
                field: 'ignored_note',
                old_value: null,
                new_value: '***',
                user_id: coordA.id,
                source: 'WEB',
              },
            ],
          ),
          'T376-108: audit rows after concurrent ignore must match only the winner',
        );
      });
    });
  },
);
