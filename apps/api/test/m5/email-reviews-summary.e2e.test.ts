import { isDeepStrictEqual } from 'node:util';
import type { TestingModule } from '@nestjs/testing';
import {
  API_ERROR_CODES,
  M5_EMAIL_ERROR_CODES,
  type EmailReviewItemDto,
  type EmailReviewSummaryDto,
  type Page,
  type ReviewField,
} from '@vpm/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  TMS_SENDER,
  tmsTemplateDefinition,
} from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectExactIdSet, expectSafe } from '../../../web/e2e/helpers-core.js';
import type { AuditActor } from '../../src/common/request-context.js';
import { ENV, type Env } from '../../src/config/env.js';
import type { Db } from '../../src/db/client.js';
import { catalogs } from '../../src/modules/m1-platform/schema.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { EmailIngestService } from '../../src/modules/m5-tickets/email/email-ingest.service.js';
import { EmailProcessService } from '../../src/modules/m5-tickets/email/email-process.service.js';
import { EmailTemplateService } from '../../src/modules/m5-tickets/email/email-template.service.js';
import {
  emailMessages,
  emailReviews,
  emailTemplates,
} from '../../src/modules/m5-tickets/email/schema.js';
import { TERMINAL } from '../helpers/email-fixtures.js';
import {
  createEmailModule,
  MemoryEmlStore,
  MemoryQueue,
  tmsMailOf,
} from '../helpers/email-pipeline.js';
import {
  answers,
  expectedHash,
  OTHER_NOTE,
  REVIEW_NOTE,
  reviewMailValues,
  type ReviewMailSpec,
} from '../helpers/email-review-mails.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { sendJson, type ApiResult } from '../helpers/record-version.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

const SYSTEM: AuditActor = { userId: null, source: 'SYSTEM' };
const CRS_MODEL = 'REVIEW_SUMMARY_CRS';
const KNOWN_CODES: readonly string[] = [...API_ERROR_CODES, ...M5_EMAIL_ERROR_CODES];

function answerOf({ status, body }: ApiResult): string {
  if (status < 400) {
    return String(status);
  }
  const { code } = (body ?? {}) as { code?: string };
  return `${status} ${KNOWN_CODES.find((known) => known === code) ?? '(unknown code)'}`;
}

describe(
  'Email reviews summary, step exclusion and identical reprocess (#376)',
  { timeout: 30_000 },
  () => {
    const store = new MemoryEmlStore();
    let testApp: TestApp;
    let db: Db;
    let mailModule: TestingModule;
    let queue: MemoryQueue;
    let ingest: EmailIngestService;
    let processor: EmailProcessService;
    let templates: EmailTemplateService;
    let reviewer: LoggedInTestUser;
    let customerId: number;
    let stationId: number;
    let deviceId: number;

    beforeAll(async () => {
      testApp = await createTestApp({ emlStore: store });
      db = testApp.db;
      queue = new MemoryQueue(db);
      mailModule = await createEmailModule(
        db,
        testApp.app.get<Env>(ENV),
        { store: () => store, queue: () => queue },
        testApp.owner,
      );
      ingest = mailModule.get(EmailIngestService);
      processor = testApp.app.get(EmailProcessService, { strict: false });
      templates = testApp.app.get(EmailTemplateService, { strict: false });
      customerId = (await insertTestCustomer(db, { name: 'Review Summary Bank' })).id;
      stationId = (await insertTestStation(db, { name: 'Review Summary Station' })).id;
      await db.insert(catalogs).values({
        group: 'EQUIPMENT_TYPE',
        code: CRS_MODEL,
        parent_code: 'CRS',
        label_vi: 'CRS Model',
        label_en: 'CRS Model',
        sort: 905,
      });
      const [dev] = await db
        .insert(equipment)
        .values({
          serial_no: 'REVSUM-1',
          terminal_no: TERMINAL,
          equipment_type: CRS_MODEL,
          customer_id: customerId,
          station_id: stationId,
        })
        .returning({ id: equipment.id });
      deviceId = dev!.id;
      reviewer = await createAndLoginUser(db, testApp.app.getHttpServer(), {
        username: 'review.summary.coord',
        roleCodes: ['COORD'],
        all_stations: true,
      });
    }, 30_000);

    afterAll(async () => {
      await mailModule.close();
      await testApp.close();
    });

    beforeEach(async () => {
      await db.delete(emailReviews);
      await db.delete(emailMessages);
      await db.delete(emailTemplates);
      store.stored.clear();
    });

    const call = (method: 'get' | 'put', path: string, body?: Record<string, unknown>) =>
      sendJson(testApp.app.getHttpServer(), reviewer, method, `/emails/${path}`, body);

    const specOf = (spec: Partial<ReviewMailSpec> = {}): ReviewMailSpec => ({
      customerId,
      deviceId,
      stationThen: stationId,
      line: 'CRS',
      ...spec,
    });

    const addMail = async (spec: Partial<ReviewMailSpec> = {}): Promise<number> => {
      const [row] = await awaitSensitiveDb(
        'insert a review mail',
        db
          .insert(emailMessages)
          .values(reviewMailValues(specOf(spec)))
          .returning({ id: emailMessages.id }),
      );
      return row!.id;
    };

    const makeStale = (id: number, spec: Partial<ReviewMailSpec> = {}) =>
      awaitSensitiveDb(
        'change mail reading to make review stale',
        db
          .update(emailMessages)
          .set({ parsed: reviewMailValues(specOf({ tower: 'RIGHT', ...spec })).parsed ?? null })
          .where(eq(emailMessages.id, id)),
      );

    const summaryOf = async (day: string, line = 'CRS'): Promise<EmailReviewSummaryDto> => {
      const res = await call('get', `reviews/summary?line=${line}&from=${day}&to=${day}`);
      expect(answerOf(res)).toBe('200');
      return res.body as EmailReviewSummaryDto;
    };

    const listOf = async (day: string, status: 'TODO' | 'DONE' | 'STALE', line = 'CRS') => {
      const res = await call(
        'get',
        `reviews?line=${line}&status=${status}&from=${day}&to=${day}&page_size=50`,
      );
      expect(answerOf(res)).toBe('200');
      return res.body as Page<EmailReviewItemDto>;
    };

    const saveReview = async (
      id: number,
      opts: { wrong?: ReviewField[]; note?: string | null; base?: number } = {},
    ) => {
      const listRes = await call(
        'get',
        `reviews?line=CRS&status=TODO&from=2026-12-09&to=2026-12-10&page_size=50`,
      );
      expect(answerOf(listRes)).toBe('200');
      const item = (listRes.body as Page<EmailReviewItemDto>).items.find((x) => x.email.id === id);
      expect(item !== undefined).toBe(true);
      const res = await call('put', `${id}/review`, {
        base_version: opts.base ?? 0,
        reading_hash: item!.reading_hash,
        correct: answers(...(opts.wrong ?? [])),
        note: opts.note ?? null,
      });
      expect(answerOf(res)).toBe('200');
      return res.body as EmailReviewItemDto;
    };

    it('T376-102 summary denominator counts only DONE, distinguishes contact from lifecycle, and returns null rate when only STALE exists', async () => {
      // Decoy mail of another line (VTM) on the same day must not affect CRS summary.
      await addMail({ line: 'VTM', receivedAt: '2026-12-09T10:00:00+07:00' });

      // Day 1 (2026-12-09): mixed 4 DONE + 2 TODO + 2 STALE.
      // Among the 4 DONE: contact is right in 3/4 (0.75), lifecycle is right in 1/4 (0.25).
      const done1 = await addMail({ receivedAt: '2026-12-09T10:00:00+07:00' });
      const done2 = await addMail({ receivedAt: '2026-12-09T10:05:00+07:00' });
      const done3 = await addMail({ receivedAt: '2026-12-09T10:10:00+07:00' });
      const done4 = await addMail({ receivedAt: '2026-12-09T10:15:00+07:00' });
      await addMail({ receivedAt: '2026-12-09T10:20:00+07:00' }); // TODO 1
      await addMail({ receivedAt: '2026-12-09T10:25:00+07:00' }); // TODO 2
      const stale1 = await addMail({ receivedAt: '2026-12-09T10:30:00+07:00' });
      const stale2 = await addMail({ receivedAt: '2026-12-09T10:35:00+07:00' });

      await saveReview(done1, { wrong: ['lifecycle'] });
      await saveReview(done2, { wrong: ['lifecycle'] });
      await saveReview(done3, { wrong: ['lifecycle'] });
      await saveReview(done4, { wrong: ['contact'] });
      await saveReview(stale1, { wrong: ['contact', 'tower'] });
      await saveReview(stale2, { wrong: ['reference_no'] });
      await makeStale(stale1);
      await makeStale(stale2);

      const mixed = await summaryOf('2026-12-09');
      expect({
        total: mixed.total,
        reviewed: mixed.reviewed,
        stale: mixed.stale,
        unreviewed: mixed.unreviewed,
        unmatched: mixed.unmatched,
        unknown_line: mixed.unknown_line,
        meets_target: mixed.meets_target,
      }).toEqual({
        total: 8,
        reviewed: 4,
        stale: 2,
        unreviewed: 2,
        unmatched: 0,
        unknown_line: 0,
        meets_target: true,
      });
      expect(mixed.fields).toEqual([
        { field: 'reference_no', required: true, correct: 4, wrong: 0, rate: 1 },
        { field: 'equipment', required: true, correct: 4, wrong: 0, rate: 1 },
        { field: 'fault_start_time', required: true, correct: 4, wrong: 0, rate: 1 },
        { field: 'fault_description', required: true, correct: 4, wrong: 0, rate: 1 },
        { field: 'tower', required: true, correct: 4, wrong: 0, rate: 1 },
        { field: 'contact', required: false, correct: 3, wrong: 1, rate: 0.75 },
        { field: 'lifecycle', required: false, correct: 1, wrong: 3, rate: 0.25 },
      ]);

      // Day 2 (2026-12-10): ONLY STALE reviews (+ 1 TODO), zero DONE -> every field rate must be null (never 0).
      const onlyStale1 = await addMail({ receivedAt: '2026-12-10T10:00:00+07:00' });
      const onlyStale2 = await addMail({ receivedAt: '2026-12-10T10:05:00+07:00' });
      await addMail({ receivedAt: '2026-12-10T10:10:00+07:00' }); // TODO
      await saveReview(onlyStale1, { wrong: [] });
      await saveReview(onlyStale2, { wrong: ['tower'] });
      await makeStale(onlyStale1, { receivedAt: '2026-12-10T10:00:00+07:00' });
      await makeStale(onlyStale2, { receivedAt: '2026-12-10T10:05:00+07:00' });

      const staleOnly = await summaryOf('2026-12-10');
      expect({
        total: staleOnly.total,
        reviewed: staleOnly.reviewed,
        stale: staleOnly.stale,
        unreviewed: staleOnly.unreviewed,
        meets_target: staleOnly.meets_target,
      }).toEqual({
        total: 3,
        reviewed: 0,
        stale: 2,
        unreviewed: 1,
        meets_target: null,
      });
      for (const f of staleOnly.fields) {
        expect({ correct: f.correct, wrong: f.wrong, rate: f.rate }).toEqual({
          correct: 0,
          wrong: 0,
          rate: null,
        });
      }
    });

    it('T376-103 rate just below 97% (32/33 = 96.969%) returns meets_target=false while exact 97/100 returns meets_target=true', async () => {
      const hash = expectedHash(deviceId, 'LEFT');
      const now = new Date('2026-12-09T04:00:00Z');

      const seedBatch = async (day: string, total: number, wrongCount: number) => {
        const mailRows = await awaitSensitiveDb(
          'insert review batch mails',
          db
            .insert(emailMessages)
            .values(
              Array.from({ length: total }, () =>
                reviewMailValues(specOf({ receivedAt: `${day}T10:00:00+07:00` })),
              ),
            )
            .returning({ id: emailMessages.id }),
        );
        await awaitSensitiveDb(
          'insert review batch rows',
          db.insert(emailReviews).values(
            mailRows.map(({ id }, index) => ({
              email_id: id,
              reading_hash: hash,
              correct: index < wrongCount ? answers('tower') : answers(),
              note: null,
              version: 1,
              reviewed_by: reviewer.id,
              reviewed_at: now,
              created_at: now,
              updated_at: now,
            })),
          ),
        );
      };

      // 32 / 33 = 0.969696... -> rounds to 0.97 / 97.0% if rounded before comparing, must still be false.
      await seedBatch('2026-12-09', 33, 1);
      const nearMiss = await summaryOf('2026-12-09');
      const nearTower = nearMiss.fields.find((f) => f.field === 'tower')!;
      expect(nearMiss.reviewed).toBe(33);
      expect(nearTower).toEqual({
        field: 'tower',
        required: true,
        correct: 32,
        wrong: 1,
        rate: 32 / 33,
      });
      expect(nearMiss.meets_target).toBe(false);

      // Exact 97 / 100 = 0.97 -> meets_target must be true.
      await seedBatch('2026-12-10', 100, 3);
      const exactPass = await summaryOf('2026-12-10');
      const passTower = exactPass.fields.find((f) => f.field === 'tower')!;
      expect(exactPass.reviewed).toBe(100);
      expect(passTower).toEqual({
        field: 'tower',
        required: true,
        correct: 97,
        wrong: 3,
        rate: 0.97,
      });
      expect(exactPass.meets_target).toBe(true);
    });

    it('T376-104 Arrived, Close and Pending Arrival are excluded from review list, unreviewed, unmatched and unknown_line', async () => {
      const day = '2026-12-09';
      const receivedAt = '2026-12-09T10:00:00+07:00';

      // One Assigned of each kind so every metric is non-zero (1).
      const assignedReviewable = await addMail({ step: 'Assigned', receivedAt });
      await addMail({
        step: 'Assigned',
        deviceId: null,
        receivedAt,
        values: { state: 'HANG_DOI_TAY', reason: 'KHONG_TIM_THAY_THIET_BI' },
      });
      await addMail({ step: 'Assigned', line: null, receivedAt });

      // For every non-assignment step, insert all three shapes (reviewable, unmatched, unknown_line).
      for (const step of ['Arrived', 'Close', 'Pending Arrival'] as const) {
        await addMail({ step, receivedAt });
        await addMail({
          step,
          deviceId: null,
          receivedAt,
          values: { state: 'HANG_DOI_TAY', reason: 'KHONG_TIM_THAY_THIET_BI' },
        });
        await addMail({ step, line: null, receivedAt });
      }

      const todoPage = await listOf(day, 'TODO');
      expectExactIdSet(
        todoPage.items.map((item) => item.email.id),
        [assignedReviewable],
        'T376-104 TODO list must hold only the Assigned mail',
        { ordered: true },
      );
      expect(todoPage.total).toBe(1);
      expect((await listOf(day, 'DONE')).total).toBe(0);
      expect((await listOf(day, 'STALE')).total).toBe(0);

      const summary = await summaryOf(day);
      expect({
        total: summary.total,
        reviewed: summary.reviewed,
        stale: summary.stale,
        unreviewed: summary.unreviewed,
        unmatched: summary.unmatched,
        unknown_line: summary.unknown_line,
      }).toEqual({
        total: 1,
        reviewed: 0,
        stale: 0,
        unreviewed: 1,
        unmatched: 1,
        unknown_line: 1,
      });
    });

    it('T376-105 reprocessing a mail with identical output leaves correct, note, version, reviewed_by and reviewed_at unchanged', async () => {
      const created = await templates.create(SYSTEM, {
        customerId,
        code: 'review-reprocess-tms',
        name: 'Review Reprocess Template',
        definition: tmsTemplateDefinition([TMS_SENDER]),
      });
      await templates.setMode(SYSTEM, created.id, 'CHAY_THU');

      const ingestAndProcess = async (name: string, inc: string) => {
        const mail = tmsMailOf(`gm-revsum-${name}`, {
          inc,
          terminal: TERMINAL,
          receivedAt: new Date('2026-12-09T10:00:00+07:00'),
        });
        const res = await awaitSensitiveDb('ingest review mail', ingest.ingest(mail));
        expect(res.outcome).toBe('DA_LUU');
        await awaitSensitiveDb('process review mail', processor.process(res.emailId));
        return res.emailId;
      };

      const targetId = await ingestAndProcess('target', '000000000501');
      const decoyId = await ingestAndProcess('decoy', '000000000502');

      await saveReview(targetId, { wrong: ['tower', 'contact'], note: REVIEW_NOTE });
      await saveReview(decoyId, { wrong: ['equipment'], note: OTHER_NOTE });

      // Pin reviewed_at to a fixed earlier timestamp so any overwrite with now() is detected.
      const fixedReviewedAt = new Date('2026-12-09T02:00:00.000Z');
      await awaitSensitiveDb(
        'pin email_review reviewed_at',
        db
          .update(emailReviews)
          .set({ reviewed_at: fixedReviewedAt, updated_at: fixedReviewedAt })
          .where(eq(emailReviews.email_id, targetId)),
      );

      const reviewRowOf = async (emailId: number) => {
        const [row] = await awaitSensitiveDb(
          'read email_review',
          db.select().from(emailReviews).where(eq(emailReviews.email_id, emailId)),
        );
        return row;
      };

      const targetRowBefore = await reviewRowOf(targetId);
      const decoyRowBefore = await reviewRowOf(decoyId);
      const doneBefore = await listOf('2026-12-09', 'DONE');
      const targetItemBefore = doneBefore.items.find((x) => x.email.id === targetId)!;

      // Reprocess targetId: produces the exact same reading and must actually write (return true).
      expect(await awaitSensitiveDb('reprocess target mail', processor.process(targetId))).toBe(
        true,
      );

      const targetRowAfter = await reviewRowOf(targetId);
      const decoyRowAfter = await reviewRowOf(decoyId);

      expectSafe(targetRowAfter !== undefined, 'T376-105: review row must not be deleted');
      expectSafe(
        isDeepStrictEqual(targetRowAfter, targetRowBefore),
        'T376-105: review row (correct, note, version, reviewed_by, reviewed_at) must not change',
      );
      expectSafe(
        isDeepStrictEqual(decoyRowAfter, decoyRowBefore),
        'T376-105: decoy review row must stay unchanged',
      );

      const doneAfter = await listOf('2026-12-09', 'DONE');
      expectExactIdSet(
        doneAfter.items.map((x) => x.email.id),
        [decoyId, targetId],
        'T376-105 DONE list after identical reprocess',
      );
      expect((await listOf('2026-12-09', 'STALE')).total).toBe(0);
      const targetItemAfter = doneAfter.items.find((x) => x.email.id === targetId)!;
      expectSafe(
        isDeepStrictEqual(targetItemAfter.review, targetItemBefore.review),
        'T376-105: API review fields must stay identical after identical reprocess',
      );
      expect(targetItemAfter.review?.stale).toBe(false);
      expect(targetItemAfter.review?.version).toBe(1);
      expect(targetItemAfter.review?.reviewed_by?.id).toBe(reviewer.id);
    });
  },
);
