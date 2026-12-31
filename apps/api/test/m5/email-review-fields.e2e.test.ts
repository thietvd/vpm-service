import { isDeepStrictEqual } from 'node:util';
import type {
  EmailReviewItemDto,
  EmailReviewSummaryDto,
  Page,
  ReviewField,
  ReviewStatus,
} from '@vpm/shared';
import { asc } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import type { Db } from '../../src/db/client.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { emailMessages, emailReviews } from '../../src/modules/m5-tickets/email/schema.js';
import { TERMINAL } from '../helpers/email-fixtures.js';
import { reviewMailValues } from '../helpers/email-review-mails.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { sendJson } from '../helpers/record-version.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

type Correct = Record<ReviewField, boolean>;

const PERIOD = 'from=2026-12-09&to=2026-12-09';
const NOTE = 'Field note';
/** The review of the other mail. No case below sends these answers. */
const OTHER_NOTE = 'Other field note';
const OTHER_CORRECT: Correct = {
  reference_no: false,
  equipment: false,
  fault_start_time: false,
  fault_description: true,
  tower: true,
  contact: true,
  lifecycle: true,
};

/** Written out for each field, so that no loop or constant of the product decides what is expected. */
const ONLY_ONE_WRONG: [ReviewField, Correct][] = [
  [
    'reference_no',
    {
      reference_no: false,
      equipment: true,
      fault_start_time: true,
      fault_description: true,
      tower: true,
      contact: true,
      lifecycle: true,
    },
  ],
  [
    'equipment',
    {
      reference_no: true,
      equipment: false,
      fault_start_time: true,
      fault_description: true,
      tower: true,
      contact: true,
      lifecycle: true,
    },
  ],
  [
    'fault_start_time',
    {
      reference_no: true,
      equipment: true,
      fault_start_time: false,
      fault_description: true,
      tower: true,
      contact: true,
      lifecycle: true,
    },
  ],
  [
    'fault_description',
    {
      reference_no: true,
      equipment: true,
      fault_start_time: true,
      fault_description: false,
      tower: true,
      contact: true,
      lifecycle: true,
    },
  ],
  [
    'tower',
    {
      reference_no: true,
      equipment: true,
      fault_start_time: true,
      fault_description: true,
      tower: false,
      contact: true,
      lifecycle: true,
    },
  ],
  [
    'contact',
    {
      reference_no: true,
      equipment: true,
      fault_start_time: true,
      fault_description: true,
      tower: true,
      contact: false,
      lifecycle: true,
    },
  ],
  [
    'lifecycle',
    {
      reference_no: true,
      equipment: true,
      fault_start_time: true,
      fault_description: true,
      tower: true,
      contact: true,
      lifecycle: false,
    },
  ],
];

describe('Saving the answer of one field of a review (#376)', { timeout: 30_000 }, () => {
  let testApp: TestApp;
  let db: Db;
  let coordinator: LoggedInTestUser;
  let customerId: number;
  let stationId: number;
  let deviceId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    db = testApp.db;
    customerId = (await insertTestCustomer(db, { name: 'Field Review Bank' })).id;
    stationId = (await insertTestStation(db, { name: 'Field Review Station' })).id;
    const [device] = await db
      .insert(equipment)
      .values({
        serial_no: 'REVIEW-FIELD',
        terminal_no: TERMINAL,
        equipment_type: 'CRS',
        customer_id: customerId,
        station_id: stationId,
      })
      .returning({ id: equipment.id });
    deviceId = device!.id;
    coordinator = await createAndLoginUser(db, testApp.app.getHttpServer(), {
      username: 'review.fields',
      roleCodes: ['COORD'],
      stationIds: [stationId],
    });
  }, 30_000);

  afterAll(async () => {
    await testApp?.close();
  });

  beforeEach(async () => {
    await db.delete(emailReviews);
    await db.delete(emailMessages);
  });

  const addMail = async (): Promise<number> => {
    const [row] = await awaitSensitiveDb(
      'insert a mail',
      db
        .insert(emailMessages)
        .values(reviewMailValues({ customerId, deviceId, stationThen: stationId, line: 'CRS' }))
        .returning({ id: emailMessages.id }),
    );
    return row!.id;
  };
  const get = async <T>(path: string): Promise<T> => {
    const res = await sendJson(testApp.app.getHttpServer(), coordinator, 'get', `/emails/${path}`);
    expect(res.status).toBe(200);
    return res.body as T;
  };
  const itemsOf = async (status: ReviewStatus) =>
    (await get<Page<EmailReviewItemDto>>(`reviews?${PERIOD}&status=${status}`)).items;
  const save = async (id: number, correct: Correct, note: string): Promise<EmailReviewItemDto> => {
    const item = (await itemsOf('TODO')).find(({ email }) => email.id === id);
    const res = await sendJson(
      testApp.app.getHttpServer(),
      coordinator,
      'put',
      `/emails/${id}/review`,
      { base_version: 0, reading_hash: item!.reading_hash, correct, note },
    );
    expect(res.status).toBe(200);
    return res.body as EmailReviewItemDto;
  };

  it.each(ONLY_ONE_WRONG)(
    'T376-116: only %s is wrong: the row, the answer, the list and the summary keep every field',
    async (wrongField, correct) => {
      const other = await addMail();
      const id = await addMail();
      await save(other, OTHER_CORRECT, OTHER_NOTE);
      const answer = await save(id, correct, NOTE);

      expectSafe(isDeepStrictEqual(answer.review?.correct, correct), 'the answer has other fields');
      const rows = await db
        .select({
          email_id: emailReviews.email_id,
          correct: emailReviews.correct,
          note: emailReviews.note,
          version: emailReviews.version,
        })
        .from(emailReviews)
        .orderBy(asc(emailReviews.email_id));
      expectSafe(
        isDeepStrictEqual(rows, [
          { email_id: other, correct: OTHER_CORRECT, note: OTHER_NOTE, version: 1 },
          { email_id: id, correct, note: NOTE, version: 1 },
        ]),
        'the stored reviews are different',
      );

      const listed = (await itemsOf('DONE')).map(({ email, review }) => ({
        id: email.id,
        correct: review?.correct,
        note: review?.note,
      }));
      expectSafe(
        isDeepStrictEqual(listed, [
          { id, correct, note: NOTE },
          { id: other, correct: OTHER_CORRECT, note: OTHER_NOTE },
        ]),
        'the list has other reviews',
      );

      const { fields } = await get<EmailReviewSummaryDto>(`reviews/summary?${PERIOD}`);
      const counts = fields.map(({ field, correct: right, wrong }) => [field, right, wrong]);
      const wrongOf = (field: ReviewField, inOther: 0 | 1) => {
        const wrong = inOther + (field === wrongField ? 1 : 0);
        return [field, 2 - wrong, wrong];
      };
      expect(counts).toEqual([
        wrongOf('reference_no', 1),
        wrongOf('equipment', 1),
        wrongOf('fault_start_time', 1),
        wrongOf('fault_description', 0),
        wrongOf('tower', 0),
        wrongOf('contact', 0),
        wrongOf('lifecycle', 0),
      ]);
    },
  );
});
