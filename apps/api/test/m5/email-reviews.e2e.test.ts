import { isDeepStrictEqual } from 'node:util';
import {
  API_ERROR_CODES,
  emailReviewSummaryQuerySchema,
  listEmailReviewsQuerySchema,
  M5_EMAIL_ERROR_CODES,
  REQUIRED_REVIEW_FIELDS,
  REVIEW_FIELDS,
  REVIEW_STATUSES,
  saveEmailReviewSchema,
  toVnIso,
  type EmailEquipmentDto,
  type EmailListItemDto,
  type EmailReviewItemDto,
  type EmailReviewSummaryDto,
  type Page,
  type ReviewField,
  type ReviewStatus,
} from '@vpm/shared';
import { and, asc, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { tmsTemplateDefinition } from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectExactIdSet, expectSafe } from '../../../web/e2e/helpers-core.js';
import { ApiError } from '../../src/common/errors.js';
import type { WriteCaller } from '../../src/common/request-context.js';
import { ENV, type Env } from '../../src/config/env.js';
import type { Db } from '../../src/db/client.js';
import { ADVISORY_LOCKS } from '../../src/db/pg-utils.js';
import {
  rolePermissions,
  roles,
  userRoles,
  userSessions,
  userStations,
} from '../../src/modules/m1-platform/schema.js';
import { EquipmentScopeService } from '../../src/modules/m3-equipment/equipment-scope.service.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { EmailIngestService } from '../../src/modules/m5-tickets/email/email-ingest.service.js';
import { EmailProcessService } from '../../src/modules/m5-tickets/email/email-process.service.js';
import {
  EmailReviewService,
  REVIEW_MAX_MAILS,
} from '../../src/modules/m5-tickets/email/email-review.service.js';
import { EmailTemplateService } from '../../src/modules/m5-tickets/email/email-template.service.js';
import {
  emailMessages,
  emailReviews,
  type EmailMessageRow,
} from '../../src/modules/m5-tickets/email/schema.js';
import {
  captureAdvisoryLocks,
  raceBlockerThenWaiterOnAdvisoryLock,
} from '../helpers/advisory-race.js';
import { MAIL_CONTACT, PROBLEM, TERMINAL } from '../helpers/email-fixtures.js';
import {
  createEmailModule,
  MemoryEmlStore,
  MemoryQueue,
  tmsMailOf,
} from '../helpers/email-pipeline.js';
import {
  answers,
  chosenByHand,
  expectedHash,
  expectedReading,
  ignoredByHand,
  OTHER_NOTE,
  PRIVATE_TEXTS,
  REVIEW_NOTE,
  reviewMailValues,
  withoutDevice,
  type ReviewMailSpec,
} from '../helpers/email-review-mails.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { sendJson, type ApiResult, type ApiSession } from '../helpers/record-version.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import {
  capturePerTxSql,
  expectWriterVerificationSql,
  getAuditRowsAfter,
  getMaxAuditId,
  HAS_POSTGRES,
  runRevokeFirstRace,
} from '../helpers/writer-verification.js';

const UNKNOWN_ID = 999_999;
const SOME_HASH = 'a'.repeat(64);
const DAY = 'from=2026-12-09&to=2026-12-09';
const KNOWN_CODES: readonly string[] = [...API_ERROR_CODES, ...M5_EMAIL_ERROR_CODES];

/** Status, code and version only: a failing test must not print a mail or a person. */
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

describe('Reviewing what the machine read (#294)', { timeout: 60_000 }, () => {
  const store = new MemoryEmlStore();
  let testApp: TestApp;
  let db: Db;
  let service: EmailReviewService;
  let customerId: number;
  let otherCustomerId: number;
  let stations: { A: number; B: number };
  let devices: { A: number; B: number };
  /** Sees station A only. */
  let coordA: LoggedInTestUser;
  let coordB: LoggedInTestUser;
  let coordBoth: LoggedInTestUser;
  let coordNone: LoggedInTestUser;
  /** Sees every station. */
  let all: LoggedInTestUser;
  let engineer: LoggedInTestUser;

  beforeAll(async () => {
    testApp = await createTestApp({ emlStore: store });
    db = testApp.db;
    service = testApp.app.get(EmailReviewService, { strict: false });
    customerId = (await insertTestCustomer(db, { name: 'Review Bank' })).id;
    otherCustomerId = (await insertTestCustomer(db, { name: 'Other Review Bank' })).id;
    stations = {
      A: (await insertTestStation(db, { name: 'Review A' })).id,
      B: (await insertTestStation(db, { name: 'Review B' })).id,
    };
    const addDevice = async (serial_no: string, station_id: number, terminal_no?: string) => {
      const [row] = await db
        .insert(equipment)
        .values({
          serial_no,
          terminal_no: terminal_no ?? null,
          equipment_type: 'CRS',
          customer_id: customerId,
          station_id,
        })
        .returning({ id: equipment.id });
      return row!.id;
    };
    // Far from the ids of the mails and stations, so that one used as another cannot pass.
    await testApp.owner!.db.execute(
      sql`SELECT setval(pg_get_serial_sequence('equipment', 'id'), 5000)`,
    );
    devices = {
      A: await addDevice('REVIEW-A', stations.A, TERMINAL),
      B: await addDevice('REVIEW-B', stations.B),
    };
    const server = testApp.app.getHttpServer();
    const login = (username: string, roleCode: string, scope: object) =>
      createAndLoginUser(db, server, { username, roleCodes: [roleCode], ...scope });
    coordA = await login('review.a', 'COORD', { stationIds: [stations.A] });
    coordB = await login('review.b', 'COORD', { stationIds: [stations.B] });
    coordBoth = await login('review.both', 'COORD', { stationIds: [stations.A, stations.B] });
    coordNone = await login('review.none', 'COORD', { stationIds: [] });
    all = await login('review.all', 'COORD', { all_stations: true });
    engineer = await login('review.eng', 'ENG', { all_stations: true });
  });

  afterAll(async () => {
    await testApp.close();
  });

  beforeEach(async () => {
    await db.delete(emailReviews);
    await db.delete(emailMessages);
    await moveDevice(devices.A, stations.A);
    await moveDevice(devices.B, stations.B);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    service.maxMails = REVIEW_MAX_MAILS;
  });

  const moveDevice = (id: number, station_id: number, tx: Db = db) =>
    tx.update(equipment).set({ station_id }).where(eq(equipment.id, id));

  /** A mail to review: line CRS, device and station A, unless `spec` says otherwise. */
  const specOf = (spec: Partial<ReviewMailSpec> = {}): ReviewMailSpec => ({
    customerId,
    deviceId: devices.A,
    stationThen: stations.A,
    line: 'CRS',
    ...spec,
  });
  const addMail = async (spec: Partial<ReviewMailSpec> = {}): Promise<number> => {
    const values = reviewMailValues(specOf(spec));
    const [row] = await awaitSensitiveDb(
      'insert a mail',
      db.insert(emailMessages).values(values).returning({ id: emailMessages.id }),
    );
    return row!.id;
  };
  const atB = () => ({ deviceId: devices.B, stationThen: stations.B });
  /** A mail that waits because no device was found. */
  const notFound = (values: ReviewMailSpec['values'] = {}): Partial<ReviewMailSpec> => ({
    deviceId: null,
    values: { state: 'HANG_DOI_TAY', reason: 'KHONG_TIM_THAY_THIET_BI', ...values },
  });
  const setMail = (id: number, values: Partial<EmailMessageRow>, tx: Db = db) =>
    awaitSensitiveDb(
      'change a mail',
      tx.update(emailMessages).set(values).where(eq(emailMessages.id, id)),
    );
  /** What `process` leaves in `parsed` when it reads the mail again, here with this result. */
  const readWith = (id: number, spec: Partial<ReviewMailSpec>, tx: Db = db) =>
    setMail(id, { parsed: reviewMailValues(specOf(spec)).parsed ?? null }, tx);
  const readAgain = (id: number, tower: 'LEFT' | 'RIGHT', tx: Db = db) =>
    readWith(id, { tower }, tx);

  const call = (
    session: ApiSession,
    method: 'get' | 'put',
    path: string,
    body?: Record<string, unknown>,
  ) => sendJson(testApp.app.getHttpServer(), session, method, `/emails/${path}`, body);

  const listOf = async (session: ApiSession, query = ''): Promise<Page<EmailReviewItemDto>> => {
    const res = await call(session, 'get', `reviews?${DAY}&${query}`);
    expect(answerOf(res)).toBe('200');
    return res.body as Page<EmailReviewItemDto>;
  };
  const idsOf = async (session: ApiSession, query = '') =>
    (await listOf(session, query)).items.map(({ email }) => email.id);
  const summaryOf = async (session: ApiSession, query = ''): Promise<EmailReviewSummaryDto> => {
    const res = await call(session, 'get', `reviews/summary?${DAY}&${query}`);
    expect(answerOf(res)).toBe('200');
    return res.body as EmailReviewSummaryDto;
  };
  /** Counts only, so an assertion may print them. */
  const countsOf = async (session: ApiSession, query = '') => {
    const { total, unmatched, unknown_line } = await summaryOf(session, query);
    return { total, unmatched, unknown_line };
  };
  /** Every mail of the three tabs, with the tab. */
  const tabsOf = async (session: ApiSession) => {
    const rows: { status: ReviewStatus; item: EmailReviewItemDto }[] = [];
    for (const status of REVIEW_STATUSES) {
      const { total, items } = await listOf(session, `status=${status}`);
      expect(total).toBe(items.length);
      rows.push(...items.map((item) => ({ status, item })));
    }
    return rows;
  };
  /**
   * The tabs show exactly these mails, in this order, and the summary counts them. A tab that is not
   * named must be empty.
   */
  const expectTabs = async (
    session: ApiSession,
    wanted: Partial<Record<ReviewStatus, readonly number[]>>,
  ): Promise<EmailReviewItemDto[]> => {
    const rows = await tabsOf(session);
    for (const status of REVIEW_STATUSES) {
      expectExactIdSet(
        rows.filter((row) => row.status === status).map(({ item }) => item.email.id),
        wanted[status] ?? [],
        `the tab ${status}`,
        { ordered: true },
      );
    }
    const { reviewed, stale, unreviewed } = await summaryOf(session);
    expect({ reviewed, stale, unreviewed }).toEqual({
      reviewed: wanted.DONE?.length ?? 0,
      stale: wanted.STALE?.length ?? 0,
      unreviewed: wanted.TODO?.length ?? 0,
    });
    return rows.map(({ item }) => item);
  };
  /** What the only tab with this mail shows to `all`. */
  const itemOf = async (id: number): Promise<EmailReviewItemDto> => {
    const found = (await tabsOf(all)).filter(({ item }) => item.email.id === id);
    expectSafe(found.length === 1, 'the mail must be in exactly one tab');
    return found[0]!.item;
  };
  const hashOf = async (id: number) => (await itemOf(id)).reading_hash;

  interface Change {
    base?: number;
    hash?: string;
    wrong?: ReviewField[];
    note?: string | null;
    session?: ApiSession;
  }
  const bodyOf = ({ base = 0, hash = SOME_HASH, wrong = [], note = null }: Change) => ({
    base_version: base,
    reading_hash: hash,
    correct: answers(...wrong),
    note,
  });
  const put = (id: number, change: Change = {}) =>
    call(change.session ?? coordA, 'put', `${id}/review`, bodyOf(change));
  /** Like `put`, with the hash that the list shows now. */
  const save = async (id: number, change: Change = {}) =>
    put(id, { hash: await hashOf(id), ...change });

  const capture = async () => ({
    reviews: await db.select().from(emailReviews).orderBy(asc(emailReviews.email_id)),
    mails: await db.select().from(emailMessages).orderBy(asc(emailMessages.id)),
    audit: await getMaxAuditId(db),
  });
  const expectNothingWritten = async (before: Awaited<ReturnType<typeof capture>>) => {
    expectSafe(isDeepStrictEqual(await capture(), before), 'a review, a mail or the log changed');
  };
  const versionOf = async (id: number) => {
    const [row] = await db
      .select({ version: emailReviews.version })
      .from(emailReviews)
      .where(eq(emailReviews.email_id, id));
    return row?.version ?? 0;
  };
  const expectAuditFields = async (afterId: number, wanted: string[]) => {
    const rows = await getAuditRowsAfter(db, afterId);
    expectSafe(
      isDeepStrictEqual(
        rows.map(({ entity, field }) => [entity, field]),
        wanted.map((field) => ['email_review', field]),
      ),
      'the log has other rows',
    );
  };

  /** No tab, no count, no version, no lock, and the same answer as for a mail that does not exist. */
  const expectHidden = async (session: ApiSession, id: number) => {
    await expectTabs(session, {});
    expect(await countsOf(session)).toEqual({ total: 0, unmatched: 0, unknown_line: 0 });
    const before = await capture();
    const locks = await captureAdvisoryLocks(async () => {
      expect(answerOf(await put(id, { session, base: 7 }))).toBe('404 NOT_FOUND');
    });
    expect(locks).toEqual([]);
    await expectNothingWritten(before);
  };

  const callerOf = async (user: LoggedInTestUser): Promise<WriteCaller> => {
    const [session] = await db
      .select({ id: userSessions.id })
      .from(userSessions)
      .where(eq(userSessions.user_id, user.id));
    return {
      userId: user.id,
      sessionId: session!.id,
      actor: { userId: user.id, source: 'WEB' },
    };
  };
  const errorOf = async (run: Promise<unknown>): Promise<string> => {
    try {
      await run;
      return 'no error';
    } catch (err) {
      return err instanceof ApiError ? answerOf({ status: err.status, body: err }) : 'other error';
    }
  };

  describe('which mails have to be reviewed', () => {
    it('T04-01: exactly the analysed assignments of the line and of the days', async () => {
      const dayStart = await addMail({ receivedAt: '2026-12-09T00:00:00+07:00' });
      const crs = await addMail();
      const inProgress = await addMail({
        step: 'In Progress',
        receivedAt: '2026-12-09T12:00:00+07:00',
      });
      const dayEnd = await addMail({ receivedAt: '2026-12-09T23:59:59+07:00' });
      const vtm = await addMail({ line: 'VTM' });
      const cdm = await addMail({ line: 'CDM' });
      // Each of these breaks one condition only.
      await addMail({ step: 'Arrived' });
      await addMail({ values: ignoredByHand });
      await addMail({ values: { state: 'HANG_DOI_TAY', reason: 'LOAI_LOI_CAN_DUYET' } });
      await addMail({ line: 'EKYC' });
      await addMail({ receivedAt: '2026-12-08T23:59:59+07:00' });
      await addMail({ receivedAt: '2026-12-10T00:00:00+07:00' });

      const crsIds = [dayEnd, inProgress, crs, dayStart];
      for (const [line, ids] of [
        ['CRS', crsIds],
        ['VTM', [vtm]],
        ['CDM', [cdm]],
      ] as const) {
        const page = await listOf(all, `line=${line}`);
        expect(page.total).toBe(ids.length);
        expectExactIdSet(
          page.items.map(({ email }) => email.id),
          ids,
          `T04-01 ${line}`,
          { ordered: true },
        );
        expect(await countsOf(all, `line=${line}`)).toEqual({
          total: ids.length,
          unmatched: 0,
          unknown_line: 0,
        });
      }
      expectExactIdSet(await idsOf(all), crsIds, 'T04-01 the default line', { ordered: true });
    });

    it('T04-01: unmatched counts the assignments without a device', async () => {
      for (const reason of [
        'KHONG_TIM_THAY_THIET_BI',
        'NHIEU_THIET_BI',
        'KHAC_KHACH_HANG',
      ] as const) {
        await addMail(notFound({ reason }));
      }
      // Each of these breaks one condition only.
      await addMail(notFound({ reason: 'THIEU_TRUONG_BAT_BUOC' }));
      await addMail({ ...notFound(), step: 'Arrived' });
      await addMail({ ...notFound(), receivedAt: '2026-12-08T23:59:59+07:00' });
      await addMail({ ...notFound(), receivedAt: '2026-12-10T00:00:00+07:00' });
      const wanted = { total: 0, unmatched: 3, unknown_line: 0 };
      expect(await countsOf(all)).toEqual(wanted);
      // The line is not known, so every line shows the same count.
      expect(await countsOf(all, 'line=VTM')).toEqual(wanted);
    });

    it('T04-01: unknown_line counts the matched assignments without a line', async () => {
      await addMail({ line: null });
      // Each of these breaks one condition only.
      await addMail({ line: 'EKYC' });
      await addMail({ line: null, step: 'Arrived' });
      await addMail({ line: null, values: ignoredByHand });
      await addMail({ deviceId: null });
      await addMail({ line: null, receivedAt: '2026-12-08T23:59:59+07:00' });
      await addMail({ line: null, receivedAt: '2026-12-10T00:00:00+07:00' });
      const wanted = { total: 0, unmatched: 0, unknown_line: 1 };
      expect(await countsOf(all)).toEqual(wanted);
      expect(await countsOf(all, 'line=CDM')).toEqual(wanted);
    });

    it('newest first, then the higher id; total is of the status, also over pages', async () => {
      const first = await addMail();
      const second = await addMail();
      const done = await addMail();
      const oldest = await addMail({ receivedAt: '2026-12-09T08:00:00+07:00' });
      expect(answerOf(await save(done))).toBe('200');
      const wanted = [second, first, oldest];
      expectExactIdSet(await idsOf(all), wanted, 'the first page', { ordered: true });
      const pages = await Promise.all(
        [1, 2, 3, 4].map((page) => listOf(all, `page_size=1&page=${page}`)),
      );
      expect(pages.map(({ total }) => total)).toEqual([3, 3, 3, 3]);
      expect(pages.map(({ items }) => items.length)).toEqual([1, 1, 1, 0]);
      expectExactIdSet(
        pages.flatMap(({ items }) => items.map(({ email }) => email.id)),
        wanted,
        'one mail per page',
        { ordered: true },
      );
      expectExactIdSet(await idsOf(all, 'status=DONE'), [done], 'DONE');
      expectExactIdSet(await idsOf(all, 'status=STALE'), [], 'STALE');
    });

    it('the last seven days at +07:00, today included, when no day is given', async () => {
      // 00:30 on 10 December at +07:00, which is still the 9th in UTC.
      const now = new Date('2026-12-09T17:30:00Z');
      const today = await addMail({ receivedAt: '2026-12-10T00:10:00+07:00' });
      const firstDay = await addMail({ receivedAt: '2026-12-04T00:00:00+07:00' });
      await addMail({ receivedAt: '2026-12-03T23:59:59+07:00' });
      await addMail({ receivedAt: '2026-12-11T00:00:00+07:00' });
      const caller = await callerOf(all);
      const page = await service.list(listEmailReviewsQuerySchema.parse({}), caller, now);
      expectExactIdSet(
        page.items.map(({ email }) => email.id),
        [today, firstDay],
        'the default period',
        { ordered: true },
      );
      const summary = await service.summary(emailReviewSummaryQuerySchema.parse({}), caller, now);
      expect([summary.line, summary.from, summary.to, summary.total]).toEqual([
        'CRS',
        '2026-12-04',
        '2026-12-10',
        2,
      ]);
    });
  });

  describe('T04-02: a mail of another station', () => {
    it('is in no list and in no count, and answers 404 like one that does not exist', async () => {
      const own = await addMail();
      const foreign = await addMail(atB());
      await addMail({ line: null });
      await addMail({ line: null, ...atB() });
      await addMail(notFound());
      await addMail(notFound(chosenByHand(devices.A)));
      await addMail(notFound(chosenByHand(devices.B)));

      for (const [session, ids, unmatched, unknown_line] of [
        [coordA, [own], 2, 1],
        [coordB, [foreign], 2, 1],
        [coordNone, [], 1, 0],
        [coordBoth, [foreign, own], 3, 2],
        [all, [foreign, own], 3, 2],
      ] as const) {
        await expectTabs(session, { TODO: ids });
        expect(await countsOf(session)).toEqual({ total: ids.length, unmatched, unknown_line });
      }

      const hash = await hashOf(foreign);
      const before = await capture();
      const locks = await captureAdvisoryLocks(async () => {
        const outside = await put(foreign, { hash });
        const unknown = await put(UNKNOWN_ID, { hash });
        expect([answerOf(outside), answerOf(unknown)]).toEqual(['404 NOT_FOUND', '404 NOT_FOUND']);
        expectSafe(isDeepStrictEqual(outside.body, unknown.body), 'the two answers differ');
        // Not even the version is told.
        expect(answerOf(await put(foreign, { base: 7 }))).toBe('404 NOT_FOUND');
      });
      // A wait for the lock would tell that the mail exists.
      expect(locks).toEqual([]);
      await expectNothingWritten(before);
      expect(answerOf(await put(foreign, { hash, session: all }))).toBe('200');
    });

    it('T04-18: needs the station of now and the one when the mail was read', async () => {
      const id = await addMail();
      await addMail({ line: null });
      await moveDevice(devices.A, stations.B);
      for (const session of [coordA, coordB, coordNone]) {
        await expectHidden(session, id);
      }
      for (const session of [coordBoth, all]) {
        await expectTabs(session, { TODO: [id] });
        expect(await countsOf(session)).toEqual({ total: 1, unmatched: 0, unknown_line: 1 });
      }
      expect(answerOf(await save(id, { session: coordBoth }))).toBe('200');
    });

    it.each<[string, null | undefined]>([
      ['null', null],
      ['missing', undefined],
    ])(
      'T04-18: when the station of that time is %s, only a person of every station sees it',
      async (_name, stationThen) => {
        const id = await addMail({ stationThen });
        await addMail({ stationThen, line: null });
        for (const session of [coordA, coordBoth]) {
          await expectHidden(session, id);
        }
        await expectTabs(all, { TODO: [id] });
        expect(await countsOf(all)).toEqual({ total: 1, unmatched: 0, unknown_line: 1 });
        expect(answerOf(await save(id, { session: all }))).toBe('200');
      },
    );

    it('T04-18: a device chosen by hand does not open the reading of the matched one', async () => {
      const id = await addMail({
        deviceId: devices.B,
        values: {
          ...chosenByHand(devices.A),
          state: 'HANG_DOI_TAY',
          reason: 'LOAI_LOI_CAN_DUYET',
        },
      });
      // The mail itself is visible at A.
      expect((await call(coordA, 'get', String(id))).status).toBe(200);
      await expectHidden(coordA, id);
      for (const session of [coordBoth, all]) {
        expect(answerOf(await put(id, { session, base: 7 }))).toBe('409 STALE_VERSION current=0');
        expect(answerOf(await put(id, { session }))).toBe('422 EMAIL_STATE_NOT_ALLOWED');
      }
    });

    it('T04-03: the device of the machine counts, not the one chosen by hand', async () => {
      const id = await addMail({ values: chosenByHand(devices.B) });
      const [item] = await expectTabs(coordA, { TODO: [id] });
      expectSafe(item!.reading.equipment?.id === devices.A, 'the reading has another device');
      await expectHidden(coordB, id);
      expect(answerOf(await save(id))).toBe('200');
    });
  });

  describe('PUT /emails/{id}/review', () => {
    it('T04-04: the first review, the same again, then another answer', async () => {
      const id = await addMail();
      const start = await getMaxAuditId(db);
      const first = await save(id, { wrong: ['tower'], note: REVIEW_NOTE });
      expect(answerOf(first)).toBe('200');
      expect(await versionOf(id)).toBe(1);
      await expectAuditFields(start, ['reading_hash', 'correct', 'note']);

      const before = await capture();
      const again = await save(id, { base: 1, wrong: ['tower'], note: ` ${REVIEW_NOTE} ` });
      expect(answerOf(again)).toBe('200');
      expectSafe(isDeepStrictEqual(again.body, first.body), 'the answer must be the same');
      // Also from someone else: the name of the first person stays.
      const byOther = await save(id, {
        base: 1,
        wrong: ['tower'],
        note: REVIEW_NOTE,
        session: all,
      });
      expectSafe(isDeepStrictEqual(byOther.body, first.body), 'the review has a new author');
      await expectNothingWritten(before);

      const middle = await getMaxAuditId(db);
      const second = await save(id, {
        base: 1,
        wrong: ['tower', 'contact'],
        note: REVIEW_NOTE,
        session: all,
      });
      expect(answerOf(second)).toBe('200');
      expect(await versionOf(id)).toBe(2);
      await expectAuditFields(middle, ['correct']);
      expect((second.body as EmailReviewItemDto).review!.reviewed_by?.id).toBe(all.id);
    });

    it('stores exactly the body, and answers with exactly the item of the list', async () => {
      const id = await addMail();
      const item = await itemOf(id);
      const from = Date.now();
      const res = await save(id, { wrong: ['equipment', 'lifecycle'], note: REVIEW_NOTE });
      const until = Date.now();
      expect(answerOf(res)).toBe('200');

      const [row] = await db.select().from(emailReviews).where(eq(emailReviews.email_id, id));
      const { reviewed_at: at, ...stored } = row!;
      expectSafe(
        isDeepStrictEqual(stored, {
          email_id: id,
          reading_hash: item.reading_hash,
          correct: answers('equipment', 'lifecycle'),
          note: REVIEW_NOTE,
          version: 1,
          reviewed_by: coordA.id,
          created_at: at,
          updated_at: at,
        }),
        'the stored review is different',
      );
      expect(at.getTime() >= from && at.getTime() <= until).toBe(true);

      const [listed] = await expectTabs(all, { DONE: [id] });
      expectSafe(isDeepStrictEqual(res.body, listed), 'the answer differs from the list');
      expectSafe(
        isDeepStrictEqual(listed, {
          ...item,
          review: {
            version: 1,
            stale: false,
            correct: answers('equipment', 'lifecycle'),
            note: REVIEW_NOTE,
            reviewed_by: { id: coordA.id, full_name: coordA.full_name },
            reviewed_at: toVnIso(at),
          },
        }),
        'the item of the list is different',
      );
      expectSafe(
        isDeepStrictEqual(Object.keys(listed!.review!.correct), [...REVIEW_FIELDS]),
        'the answers are in another order',
      );
    });

    it('an item holds the row of EM-01, the reading and its SHA-256, and nothing else', async () => {
      const id = await addMail({ enrichDeviceId: devices.B });
      const [item] = await expectTabs(all, { TODO: [id] });
      const device: EmailEquipmentDto = {
        id: devices.A,
        serial_no: 'REVIEW-A',
        terminal_no: TERMINAL,
        equipment_type: 'CRS',
        station: { id: stations.A, name: 'Review A' },
      };
      const { body } = await call(all, 'get', '');
      const row = (body as Page<EmailListItemDto>).items.find((mail) => mail.id === id);
      const { reading_hash: hash, ...rest } = item!;
      expectSafe(
        isDeepStrictEqual(rest, { email: row, reading: expectedReading(device), review: null }),
        'the item is different',
      );
      expectSafe(hash === expectedHash(devices.A), 'the hash is not the SHA-256 of the reading');
    });

    it('T04-07: 409 for an old hash, and an old version comes before it', async () => {
      const id = await addMail();
      const before = await capture();
      expect(answerOf(await put(id))).toBe('409 EMAIL_READING_CHANGED');
      expect(answerOf(await put(id, { base: 3 }))).toBe('409 STALE_VERSION current=0');
      await expectNothingWritten(before);

      expect(answerOf(await save(id))).toBe('200');
      const hash = await hashOf(id);
      await readAgain(id, 'RIGHT');
      const reviewed = await capture();
      expect(answerOf(await put(id, { base: 1, hash }))).toBe('409 EMAIL_READING_CHANGED');
      expect(answerOf(await put(id, { base: 0, hash }))).toBe('409 STALE_VERSION current=1');
      await setMail(id, { state: 'HANG_DOI_TAY', reason: 'LOAI_LOI_CAN_DUYET' });
      expect(answerOf(await put(id, { base: 0, hash }))).toBe('409 STALE_VERSION current=1');
      expect(answerOf(await put(id, { base: 1, hash }))).toBe('422 EMAIL_STATE_NOT_ALLOWED');
      // It is in no tab now, and its review counts nowhere.
      await expectTabs(all, {});
      expect(await countsOf(all)).toEqual({ total: 0, unmatched: 0, unknown_line: 0 });
      const after = await capture();
      expectSafe(isDeepStrictEqual(after.reviews, reviewed.reviews), 'the review has changed');
      expect(after.audit).toBe(reviewed.audit);
    });

    it('T04-07: a reviewed mail that is read again without a device counts in unmatched (Q10)', async () => {
      await addMail(notFound());
      const id = await addMail();
      expect(answerOf(await save(id))).toBe('200');
      await expectTabs(all, { DONE: [id] });
      expect(await countsOf(all)).toEqual({ total: 1, unmatched: 1, unknown_line: 0 });
      await setMail(id, withoutDevice(specOf()));
      await expectTabs(all, {});
      expect(await countsOf(all)).toEqual({ total: 0, unmatched: 2, unknown_line: 0 });
      await addMail(notFound());
      await expectTabs(all, {});
      expect(await countsOf(all)).toEqual({ total: 0, unmatched: 3, unknown_line: 0 });
    });

    it('T04-07: a reviewed mail that is read again without a line counts nowhere, any other mail does', async () => {
      await addMail({ line: null });
      const id = await addMail();
      expect(answerOf(await save(id))).toBe('200');
      await expectTabs(all, { DONE: [id] });
      expect(await countsOf(all)).toEqual({ total: 1, unmatched: 0, unknown_line: 1 });
      await readWith(id, { line: null });
      await expectTabs(all, {});
      expect(await countsOf(all)).toEqual({ total: 0, unmatched: 0, unknown_line: 1 });
      await addMail({ line: null });
      await expectTabs(all, {});
      expect(await countsOf(all)).toEqual({ total: 0, unmatched: 0, unknown_line: 2 });
    });

    it('T05-21: a reviewed mail read again without a device counts in unmatched only within scope', async () => {
      const id = await addMail();
      expect(answerOf(await save(id))).toBe('200');
      await setMail(id, withoutDevice(specOf()));
      await expectTabs(all, {});
      expect(await countsOf(all)).toEqual({ total: 0, unmatched: 1, unknown_line: 0 });
      expect(await countsOf(coordA)).toEqual({ total: 0, unmatched: 1, unknown_line: 0 });

      // Hand-picked device at station B moves the mail outside coordA's station scope.
      await setMail(id, chosenByHand(devices.B));
      expect(await countsOf(all)).toEqual({ total: 0, unmatched: 1, unknown_line: 0 });
      expect(await countsOf(coordB)).toEqual({ total: 0, unmatched: 1, unknown_line: 0 });
      expect(await countsOf(coordA)).toEqual({ total: 0, unmatched: 0, unknown_line: 0 });
    });

    it.each<[string, () => Partial<ReviewMailSpec>]>([
      ['Arrived', () => ({ step: 'Arrived' })],
      ['the line EKYC', () => ({ line: 'EKYC' })],
      ['a device without a line', () => ({ line: null })],
      ['a mail ignored by a person', () => ({ values: ignoredByHand })],
      ['a mail that waits', () => notFound()],
    ])('T04-16: %s: 409, then 422, and nothing is written', async (_name, spec) => {
      const id = await addMail(spec());
      const before = await capture();
      expect(answerOf(await put(id, { base: 1 }))).toBe('409 STALE_VERSION current=0');
      expect(answerOf(await put(id))).toBe('422 EMAIL_STATE_NOT_ALLOWED');
      await expectNothingWritten(before);
      expect(before.reviews.length).toBe(0);
    });

    it('T04-16: a mail without a customer: 409, then 422, and no lock is taken', async () => {
      const id = await addMail({
        customerId: null,
        deviceId: null,
        values: { state: 'BO_QUA', reason: 'NGUOI_GUI_LA', lifecycle: null, parsed: null },
      });
      const before = await capture();
      const locks = await captureAdvisoryLocks(async () => {
        expect(answerOf(await put(id, { base: 1 }))).toBe('409 STALE_VERSION current=0');
        expect(answerOf(await put(id))).toBe('422 EMAIL_STATE_NOT_ALLOWED');
      });
      expect(locks).toEqual([]);
      await expectNothingWritten(before);
    });

    it.each(['VTM', 'CDM'])('Q5: a mail of the line %s can be reviewed as well', async (line) => {
      const id = await addMail({ line });
      const [item] = (await listOf(coordA, `line=${line}`)).items;
      expect(answerOf(await put(id, { hash: item!.reading_hash }))).toBe('200');
      expect((await summaryOf(coordA, `line=${line}`)).reviewed).toBe(1);
      expect((await summaryOf(coordA)).total).toBe(0);
    });

    it('T04-06: only another result makes a review old', async () => {
      const id = await addMail();
      expect(answerOf(await save(id, { session: all }))).toBe('200');

      await readAgain(id, 'LEFT');
      await expectTabs(all, { DONE: [id] });
      await moveDevice(devices.A, stations.B);
      await expectTabs(all, { DONE: [id] });
      await moveDevice(devices.A, stations.A);

      await readAgain(id, 'RIGHT');
      const [item] = await expectTabs(all, { STALE: [id] });
      expect([item!.review!.stale, item!.review!.version]).toEqual([true, 1]);
      const { total, reviewed, stale, unreviewed, fields, meets_target } = await summaryOf(all);
      expect({ total, reviewed, stale, unreviewed, meets_target }).toEqual({
        total: 1,
        reviewed: 0,
        stale: 1,
        unreviewed: 0,
        meets_target: null,
      });
      expect(fields.map(({ correct, wrong }) => correct + wrong)).toEqual([0, 0, 0, 0, 0, 0, 0]);
    });

    it('T04-14: the same answers for the new result are a new review', async () => {
      const id = await addMail();
      expect(answerOf(await save(id, { wrong: ['tower'] }))).toBe('200');
      await readAgain(id, 'RIGHT');
      const start = await getMaxAuditId(db);
      expect(answerOf(await save(id, { base: 1, wrong: ['tower'] }))).toBe('200');
      expect(await versionOf(id)).toBe(2);
      await expectTabs(all, { DONE: [id] });
      await expectAuditFields(start, ['reading_hash']);
    });

    it('T04-17: only the note changes: the log has no row for the answers', async () => {
      const id = await addMail();
      expect(answerOf(await save(id, { wrong: ['contact'], note: REVIEW_NOTE }))).toBe('200');
      const start = await getMaxAuditId(db);
      const change = { base: 1, wrong: ['contact'] as ReviewField[], note: OTHER_NOTE };
      expect(answerOf(await save(id, change))).toBe('200');
      await expectAuditFields(start, ['note']);
      expect(await versionOf(id)).toBe(2);
    });

    it('T04-12: the log hides the note and the hash, and holds no contact', async () => {
      const id = await addMail();
      const start = await getMaxAuditId(db);
      expect(answerOf(await save(id, { wrong: ['contact'], note: REVIEW_NOTE }))).toBe('200');
      const second = await save(id, { base: 1, note: OTHER_NOTE });
      expect(answerOf(second)).toBe('200');
      const rows = (await getAuditRowsAfter(db, start)).map((row) => [
        row.entity,
        row.entity_id,
        row.field,
        row.old_value,
        row.new_value,
        row.user_id,
        row.source,
      ]);
      const entry = (field: string, before: string | null, after: string) => [
        'email_review',
        String(id),
        field,
        before,
        after,
        coordA.id,
        'WEB',
      ];
      expectSafe(
        isDeepStrictEqual(rows, [
          entry('reading_hash', null, '***'),
          entry('correct', null, JSON.stringify(answers('contact'))),
          entry('note', null, '***'),
          entry('correct', JSON.stringify(answers('contact')), JSON.stringify(answers())),
          entry('note', '***', '***'),
        ]),
        'the audit rows are different',
      );
      const text = JSON.stringify(rows);
      expectSafe(!PRIVATE_TEXTS.some((secret) => text.includes(secret)), 'the log holds a secret');
    });

    it('T04-13: the mail itself does not change', async () => {
      const id = await addMail({ values: chosenByHand(devices.B) });
      const { mails } = await capture();
      expect(answerOf(await save(id, { note: REVIEW_NOTE }))).toBe('200');
      expect(answerOf(await save(id, { base: 1, wrong: ['tower'] }))).toBe('200');
      expectSafe(isDeepStrictEqual((await capture()).mails, mails), 'the mail has changed');
    });

    it('T04-10: refuses a wrong body', async () => {
      const id = await addMail();
      const body = bodyOf({ hash: await hashOf(id) });
      const missing = Object.fromEntries(
        Object.entries(body.correct).filter(([field]) => field !== 'tower'),
      );
      const before = await capture();
      for (const change of [
        { correct: missing },
        { correct: { ...body.correct, address: true } },
        { note: 'x'.repeat(501) },
        { note: `${REVIEW_NOTE}\0` },
        { note: `${REVIEW_NOTE}\ud800` },
        { version: 1 },
      ]) {
        const res = await call(coordA, 'put', `${id}/review`, { ...body, ...change });
        expect(answerOf(res)).toBe('400 VALIDATION_FAILED');
      }
      await expectNothingWritten(before);
    });
  });

  describe('GET /emails/reviews/summary', () => {
    /** Reviews 100 mails. `right` is how many of them are right, by field; the others are all right. */
    const reviewHundred = async (right: Partial<Record<ReviewField, number>>) => {
      await awaitSensitiveDb(
        'insert the mails',
        db
          .insert(emailMessages)
          .values(Array.from({ length: 100 }, () => reviewMailValues(specOf()))),
      );
      const { items } = await listOf(all, 'page_size=200');
      expect(items.length).toBe(100);
      const at = new Date('2026-12-10T03:00:00Z');
      await awaitSensitiveDb(
        'insert the reviews',
        db.insert(emailReviews).values(
          items.map(({ email, reading_hash }, index) => ({
            email_id: email.id,
            reading_hash,
            correct: answers(...REVIEW_FIELDS.filter((field) => index >= (right[field] ?? 100))),
            note: null,
            reviewed_by: all.id,
            reviewed_at: at,
          })),
        ),
      );
    };

    it('T04-08: every required field at 97 of 100 is enough, whatever the others are', async () => {
      await reviewHundred({
        ...Object.fromEntries(REQUIRED_REVIEW_FIELDS.map((field) => [field, 97])),
        contact: 50,
        lifecycle: 50,
      });
      const row = (field: ReviewField, required: boolean, correct: number) => ({
        field,
        required,
        correct,
        wrong: 100 - correct,
        rate: correct / 100,
      });
      const summary = await summaryOf(all);
      expect(summary.meets_target).toBe(true);
      expectSafe(
        isDeepStrictEqual(summary, {
          line: 'CRS',
          from: '2026-12-09',
          to: '2026-12-09',
          total: 100,
          reviewed: 100,
          stale: 0,
          unreviewed: 0,
          unmatched: 0,
          unknown_line: 0,
          fields: [
            row('reference_no', true, 97),
            row('equipment', true, 97),
            row('fault_start_time', true, 97),
            row('fault_description', true, 97),
            row('tower', true, 97),
            row('contact', false, 50),
            row('lifecycle', false, 50),
          ],
          meets_target: true,
        }),
        'the summary is different',
      );
    });

    it.each(REQUIRED_REVIEW_FIELDS)('T04-08: only %s at 96 of 100 is not', async (field) => {
      await reviewHundred({ [field]: 96 });
      const { meets_target, fields } = await summaryOf(all);
      expect(meets_target).toBe(false);
      expect(fields.map(({ rate }) => rate)).toEqual(
        REVIEW_FIELDS.map((one) => (one === field ? 0.96 : 1)),
      );
    });

    it('T04-09: no rate and no result while nothing is reviewed', async () => {
      await addMail();
      const { total, reviewed, stale, unreviewed, fields, meets_target } = await summaryOf(all);
      expect({ total, reviewed, stale, unreviewed, meets_target }).toEqual({
        total: 1,
        reviewed: 0,
        stale: 0,
        unreviewed: 1,
        meets_target: null,
      });
      expectSafe(
        isDeepStrictEqual(
          fields,
          REVIEW_FIELDS.map((field) => ({
            field,
            required: (REQUIRED_REVIEW_FIELDS as readonly string[]).includes(field),
            correct: 0,
            wrong: 0,
            rate: null,
          })),
        ),
        'the fields are different',
      );
      // JSON writes NaN as null, so the answer over HTTP does not show a division by zero.
      const query = emailReviewSummaryQuerySchema.parse({ from: '2026-12-09', to: '2026-12-09' });
      const direct = await service.summary(query, await callerOf(all));
      expect(direct.meets_target).toBe(null);
      expect(direct.fields.map(({ rate }) => rate)).toEqual(REVIEW_FIELDS.map(() => null));
    });
  });

  describe('T04-10: the queries', () => {
    it.each(['reviews', 'reviews/summary'])(
      'GET /emails/%s refuses a wrong period',
      async (path) => {
        for (const query of [
          'from=2026-01-01&to=2027-01-02',
          'from=2026-12-10&to=2026-12-09',
          'from=2026-12-09',
          'to=2026-12-09',
          'line=EKYC',
        ]) {
          const res = await call(all, 'get', `${path}?${query}`);
          expect(answerOf(res), query).toBe('400 VALIDATION_FAILED');
        }
        const longest = await call(all, 'get', `${path}?from=2026-01-01&to=2027-01-01`);
        expect(answerOf(longest)).toBe('200');
      },
    );

    it('422 when the period has more mails than the limit, whatever their status', async () => {
      expect(service.maxMails).toBe(5_000);
      service.maxMails = 2;
      const id = await addMail();
      await addMail();
      expect(answerOf(await save(id))).toBe('200');
      const statuses = async () => [
        answerOf(await call(coordA, 'get', `reviews?${DAY}`)),
        answerOf(await call(coordA, 'get', `reviews/summary?${DAY}`)),
      ];
      expect(await statuses()).toEqual(['200', '200']);
      // Mails of another station or line do not count.
      await addMail(atB());
      await addMail({ line: 'VTM' });
      expect(await statuses()).toEqual(['200', '200']);
      await addMail();
      const tooLarge = '422 EMAIL_REVIEW_RANGE_TOO_LARGE';
      expect(await statuses()).toEqual([tooLarge, tooLarge]);
    });
  });

  describe('T04-11: rights and locks', () => {
    const three = async (session: ApiSession, id: number, hash: string) => [
      answerOf(await call(session, 'get', 'reviews')),
      answerOf(await call(session, 'get', 'reviews/summary')),
      answerOf(await put(id, { session, hash })),
    ];
    const FORBIDDEN = ['403 FORBIDDEN', '403 FORBIDDEN', '403 FORBIDDEN'];

    const withoutRole = async <T>(userId: number, run: () => Promise<T>): Promise<T> => {
      const removed = await db.delete(userRoles).where(eq(userRoles.user_id, userId)).returning();
      try {
        return await run();
      } finally {
        await db.insert(userRoles).values(removed);
      }
    };

    it('ENG, a person who lost the role, and a request without the CSRF token', async () => {
      const id = await addMail();
      const hash = await hashOf(id);
      const before = await capture();
      expect(await three(engineer, id, hash)).toEqual(FORBIDDEN);
      expect(await withoutRole(coordA.id, () => three(coordA, id, hash))).toEqual(FORBIDDEN);
      const noCsrf = { cookie: coordA.cookie, csrfToken: '' };
      expect(answerOf(await put(id, { session: noCsrf, hash }))).toBe('403 CSRF_INVALID');
      await expectNothingWritten(before);
      // Without a parameter as well, and `reviews` is not read as an id.
      expect(await three(coordA, id, hash)).toEqual(['200', '200', '200']);
    });

    it('the service checks the right again in its own transaction', async () => {
      const id = await addMail();
      const hash = await hashOf(id);
      const caller = await callerOf(coordA);
      const before = await capture();
      const errors = await withoutRole(coordA.id, async () => [
        await errorOf(service.list(listEmailReviewsQuerySchema.parse({}), caller)),
        await errorOf(service.summary(emailReviewSummaryQuerySchema.parse({}), caller)),
        await errorOf(service.save(id, saveEmailReviewSchema.parse(bodyOf({ hash })), caller)),
      ]);
      expect(errors).toEqual(FORBIDDEN);
      await expectNothingWritten(before);
    });

    it('checks the rights before its only lock, the one of the customer', async () => {
      const id = await addMail();
      const hash = await hashOf(id);
      let locks: number[][] = [];
      const traces = await capturePerTxSql(db, async () => {
        locks = await captureAdvisoryLocks(async () => {
          expect(answerOf(await put(id, { hash }))).toBe('200');
        });
      });
      expect(locks).toEqual([[ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS, customerId]]);
      const writing = traces.filter(({ queries }) =>
        queries.some((text) => /^insert into "email_review"/i.test(text)),
      );
      expect(writing.length).toBe(1);
      expectWriterVerificationSql(writing[0]!, {
        beforeSql: /pg_advisory_xact_lock\(/i,
        expectedCount: 1,
      });
      expect(writing[0]!.queries.filter((text) => /"email_message".* for /is.test(text))).toEqual(
        [],
      );
    });

    it('reads in one snapshot, without the whole content of a mail', async () => {
      await addMail();
      const traces = await capturePerTxSql(db, async () => {
        await listOf(coordA);
        await summaryOf(coordA);
      });
      const reads = traces.filter(({ queries }) =>
        queries.some((text) => /left join "email_review"/i.test(text)),
      );
      expect(reads.map(({ config }) => config)).toEqual(
        Array.from({ length: 2 }, () => ({
          isolationLevel: 'repeatable read',
          accessMode: 'read only',
        })),
      );
      const whole = reads
        .flatMap(({ queries }) => queries)
        .filter((text) => /"parsed"\s*(?:,|from)/i.test(text));
      expect(whole).toEqual([]);
    });
  });

  describe('what changed while the request waited for the lock', () => {
    interface Internals {
      requireInScope(id: number, scope: unknown, tx: Db): Promise<unknown>;
      write(row: unknown, input: unknown, caller: unknown, tx: Db): Promise<unknown>;
    }
    const internals = () => service as unknown as Internals;

    /** Runs `change` right after the first read of the mail, in the same transaction. */
    const afterFirstRead = (change: (tx: Db) => Promise<unknown>) => {
      const read = internals().requireInScope.bind(service);
      vi.spyOn(internals(), 'requireInScope').mockImplementationOnce(async (id, scope, tx) => {
        const found = await read(id, scope, tx);
        await change(tx);
        return found;
      });
    };

    it.each<[string, (tx: Db, id: number) => Promise<unknown>, number, string]>([
      [
        'the device moved to another station',
        (tx) => moveDevice(devices.A, stations.B, tx),
        7,
        '404 NOT_FOUND',
      ],
      [
        'the person lost the station',
        (tx) => tx.delete(userStations).where(eq(userStations.user_id, coordA.id)),
        7,
        '404 NOT_FOUND',
      ],
      [
        'the mail was read again with a device that was at another station',
        (tx, id) => readWith(id, { stationThen: stations.B }, tx),
        7,
        '404 NOT_FOUND',
      ],
      [
        'another customer, and an old version',
        (tx, id) => setMail(id, { customer_id: otherCustomerId }, tx),
        7,
        '409 STALE_VERSION current=0',
      ],
      [
        'another customer',
        (tx, id) => setMail(id, { customer_id: otherCustomerId }, tx),
        0,
        '422 EMAIL_STATE_NOT_ALLOWED',
      ],
      [
        'the mail waits for a person now',
        (tx, id) => setMail(id, { state: 'HANG_DOI_TAY', reason: 'LOAI_LOI_CAN_DUYET' }, tx),
        0,
        '422 EMAIL_STATE_NOT_ALLOWED',
      ],
      [
        'the mail was read again',
        (tx, id) => readAgain(id, 'RIGHT', tx),
        0,
        '409 EMAIL_READING_CHANGED',
      ],
      [
        'someone else reviewed it',
        (tx, id) =>
          awaitSensitiveDb(
            'insert a review',
            tx.insert(emailReviews).values({
              email_id: id,
              reading_hash: SOME_HASH,
              correct: answers(),
              reviewed_by: all.id,
              reviewed_at: new Date(),
            }),
          ),
        0,
        '409 STALE_VERSION current=1',
      ],
    ])('%s', async (_name, change, base, answer) => {
      const id = await addMail();
      const hash = await hashOf(id);
      const before = await capture();
      afterFirstRead((tx) => change(tx, id));
      expect(answerOf(await put(id, { base, hash }))).toBe(answer);
      // The change was in the same transaction, so it is gone as well.
      await expectNothingWritten(before);
      expect(answerOf(await put(id, { hash }))).toBe('200');
    });

    it('the device leaves the scope after the write: 404, and the review is undone', async () => {
      const id = await addMail();
      const hash = await hashOf(id);
      const before = await capture();
      const write = internals().write.bind(service);
      vi.spyOn(internals(), 'write').mockImplementationOnce(async (row, input, caller, tx) => {
        const saved = await write(row, input, caller, tx);
        await moveDevice(devices.A, stations.B, tx);
        return saved;
      });
      expect(answerOf(await put(id, { hash }))).toBe('404 NOT_FOUND');
      await expectNothingWritten(before);
    });

    it('the device moves right after it was read: the answer names one station', async () => {
      const id = await addMail();
      const hash = await hashOf(id);
      const scopes = testApp.app.get(EquipmentScopeService, { strict: false });
      const read = scopes.findSummariesByIds.bind(scopes);
      vi.spyOn(scopes, 'findSummariesByIds').mockImplementationOnce(async (ids, tx) => {
        const summaries = await read(ids, tx);
        await moveDevice(devices.A, stations.B, tx);
        return summaries;
      });
      const res = await put(id, { hash, session: coordBoth });
      expect(answerOf(res)).toBe('200');
      const { email, reading } = res.body as EmailReviewItemDto;
      expect([email.equipment?.station.id, reading.equipment?.station.id]).toEqual([
        stations.A,
        stations.A,
      ]);
    });
  });

  it('a mail from the pipeline: read, reviewed, processed again, still reviewed', async () => {
    const queue = new MemoryQueue(db);
    const module = await createEmailModule(
      db,
      testApp.app.get<Env>(ENV),
      {
        store: () => store,
        queue: () => queue,
      },
      testApp.owner,
    );
    try {
      const templates = module.get(EmailTemplateService);
      const system = { userId: null, source: 'SYSTEM' } as const;
      const { id: templateId } = await templates.create(system, {
        customerId,
        code: 'tms',
        name: 'Template',
        definition: tmsTemplateDefinition(),
      });
      await templates.setMode(system, templateId, 'CHAY_THU');
      const { emailId: id } = await awaitSensitiveDb(
        'ingest a mail',
        module.get(EmailIngestService).ingest(tmsMailOf('gm-review')),
      );
      const processor = testApp.app.get(EmailProcessService, { strict: false });
      await awaitSensitiveDb('process a mail', processor.process(id));

      const [item] = await expectTabs(all, { TODO: [id] });
      const { equipment: device, ...reading } = item!.reading;
      expectSafe(device?.id === devices.A, 'the reading has another device');
      expectSafe(
        isDeepStrictEqual(reading, {
          reference_no: 'INC000000000001',
          fault_start_time: '2026-12-09T09:00:00+07:00',
          fault_description: PROBLEM,
          tower: 'LEFT',
          tower_inferred: false,
          contact: MAIL_CONTACT,
          lifecycle: 'TAO_MOI',
        }),
        'the reading of the mail is different',
      );
      expect(answerOf(await save(id))).toBe('200');
      await awaitSensitiveDb('process the mail again', processor.process(id));
      await expectTabs(all, { DONE: [id] });
    } finally {
      await module.close();
    }
  });

  // PGlite has one connection, so only the api-postgres job can prove that one request waits.
  describe.runIf(HAS_POSTGRES)('PostgreSQL', () => {
    it('T04-05: two people review the same mail for the first time', async () => {
      const id = await addMail();
      const hash = await hashOf(id);
      const { blockerResult, waiterResult } = await raceBlockerThenWaiterOnAdvisoryLock(
        { db, lockKey: [ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS, customerId] },
        () => put(id, { hash }),
        () => put(id, { hash, wrong: ['tower'], session: all }),
      );
      expect([answerOf(blockerResult), answerOf(waiterResult)]).toEqual([
        '200',
        '409 STALE_VERSION current=1',
      ]);
      const rows = await db.select().from(emailReviews);
      expect(rows.map((row) => [row.email_id, row.version, row.reviewed_by])).toEqual([
        [id, 1, coordA.id],
      ]);
    });

    it('T04-11: the role loses the permission while the request waits for it', async () => {
      const id = await addMail();
      const hash = await hashOf(id);
      const before = await capture();
      const [coord] = await db.select().from(roles).where(eq(roles.code, 'COORD'));
      const grant = and(
        eq(rolePermissions.role_id, coord!.id),
        eq(rolePermissions.permission, 'email.handle'),
      );
      const [removed] = await db.select().from(rolePermissions).where(grant);
      try {
        const { res } = await runRevokeFirstRace({
          db,
          holdAndMutate: async (tx) => {
            await tx.select().from(roles).where(eq(roles.id, coord!.id)).for('update');
            await tx.delete(rolePermissions).where(grant);
          },
          sendRequest: () => put(id, { hash }),
        });
        expect(answerOf(res)).toBe('403 FORBIDDEN');
      } finally {
        await db.insert(rolePermissions).values(removed!).onConflictDoNothing();
      }
      await expectNothingWritten(before);
    });

    it('list and summary of 2 000 mails (time only)', async () => {
      for (let part = 0; part < 4; part += 1) {
        await awaitSensitiveDb(
          'insert the mails',
          db
            .insert(emailMessages)
            .values(Array.from({ length: 500 }, () => reviewMailValues(specOf()))),
        );
      }
      const timeOf = async (run: () => Promise<{ total: number }>) => {
        const start = performance.now();
        expect((await run()).total).toBe(2_000);
        return Math.round(performance.now() - start);
      };
      const listMs = await timeOf(() => listOf(coordA));
      const summaryMs = await timeOf(() => summaryOf(coordA));
      process.stdout.write(`2 000 mails: list ${listMs} ms, summary ${summaryMs} ms\n`);
    });
  });
});
