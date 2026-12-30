import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { TestingModule } from '@nestjs/testing';
import {
  API_ERROR_CODES,
  M5_EMAIL_ERROR_CODES,
  type EmailActionResultDto,
  type EmailDetailDto,
} from '@vpm/shared';
import { asc, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { tmsTemplateDefinition } from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { createDeferred } from '../../../web/test/helpers/deferred.js';
import type { AuditActor } from '../../src/common/request-context.js';
import { ENV, type Env } from '../../src/config/env.js';
import type { Db } from '../../src/db/client.js';
import { acquireAdvisoryXactLock, ADVISORY_LOCKS } from '../../src/db/pg-utils.js';
import { stations, userRoles, userStations } from '../../src/modules/m1-platform/schema.js';
import { EquipmentScopeService } from '../../src/modules/m3-equipment/equipment-scope.service.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { EmailChainService } from '../../src/modules/m5-tickets/email/email-chain.service.js';
import { EmailIngestService } from '../../src/modules/m5-tickets/email/email-ingest.service.js';
import { EmailProcessService } from '../../src/modules/m5-tickets/email/email-process.service.js';
import { EmailQueryService } from '../../src/modules/m5-tickets/email/email-query.service.js';
import { EmailRetentionService } from '../../src/modules/m5-tickets/email/email-retention.service.js';
import { EmailTemplateService } from '../../src/modules/m5-tickets/email/email-template.service.js';
import { emailMessages, type EmailMessageRow } from '../../src/modules/m5-tickets/email/schema.js';
import { FileBlobStore } from '../../src/storage/file-blob.js';
import {
  captureAdvisoryLocks,
  raceBlockerThenWaiterOnAdvisoryLock,
  waitForRefusedTryLock,
} from '../helpers/advisory-race.js';
import {
  RENAMED_TERMINAL,
  SAME_START_IN_UTC,
  SECOND_TERMINAL,
  TERMINAL,
  TYPED,
  TYPED_NOTE,
  TYPED_PHONES,
} from '../helpers/email-fixtures.js';
import { captureOutput, errorCodeOf } from '../helpers/email-log.js';
import {
  createEmailModule,
  MemoryEmlStore,
  MemoryQueue,
  tmsMailOf,
  type TmsMailOptions,
} from '../helpers/email-pipeline.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { sendJson, versionOf, type ApiResult, type ApiSession } from '../helpers/record-version.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import {
  capturePerTxSql,
  expectWriterVerificationSql,
  getAuditRowsAfter,
  getBackendPid,
  getMaxAuditId,
  HAS_POSTGRES,
  waitForBlockedByPid,
  waitForRowLockWaiter,
} from '../helpers/writer-verification.js';

/** `error` makes the parser fail. */
const parser = vi.hoisted(() => ({ error: null as Error | null }));
vi.mock('@vpm/email-parser', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@vpm/email-parser')>();
  return {
    ...actual,
    parseTableFields: (...args: Parameters<typeof actual.parseTableFields>) => {
      if (parser.error) {
        throw parser.error;
      }
      return actual.parseTableFields(...args);
    },
  };
});

const SYSTEM: AuditActor = { userId: null, source: 'SYSTEM' };
const INC_A = '000000000001';
const INC_B = '000000000002';
const UNKNOWN_ID = 999_999;
const NOT_FOUND_DEVICE = 'KHONG_TIM_THAY_THIET_BI';

const NO_VALUES = {
  reference_no: null,
  fault_start_time: null,
  fault_description: null,
  tower: null,
  contact_name: null,
  contact_phone: null,
};
/** A complete body of `PUT /manual`, without `base_version`, that corrects nothing. */
const NOTHING = { equipment_id: null, ...NO_VALUES };
const EVERYTHING = { ...TYPED, tower: 'RIGHT' };

const KNOWN = {
  codes: [...API_ERROR_CODES, ...M5_EMAIL_ERROR_CODES] as readonly string[],
  fields: [...Object.keys(NOTHING), 'note'],
  reasons: ['EML_READ_FAILED', 'PARSE_FAILED', 'PROCESS_FAILED', 'LOCK_TIMEOUT'],
};

/** Status, code and the known details only: a failing test must not print a mail or a person. */
function answerOf({ status, body }: ApiResult): string {
  if (status < 400) {
    return String(status);
  }
  const error = (body ?? {}) as { code?: string; details?: Record<string, unknown> | null };
  const { code, details } = error;
  const known = {
    field: KNOWN.fields.find((name) => name === details?.['field']),
    reason: KNOWN.reasons.find((name) => name === details?.['reason']),
    current: Number.isInteger(details?.['current_version'])
      ? Number(details!['current_version'])
      : undefined,
  };
  const shown = Object.entries(known).flatMap(([key, value]) =>
    value === undefined ? [] : [`${key}=${value}`],
  );
  const isComplete = Object.hasOwn(error, 'details')
    ? shown.length > 0 && Object.keys(details!).length === shown.length
    : true;
  return [
    status,
    KNOWN.codes.find((name) => name === code) ?? '(unknown code)',
    ...shown,
    // `{}` and null as well: an answer without details must not have the key.
    ...(isComplete ? [] : ['(other details)']),
  ].join(' ');
}

/** A time on 9 December 2026, `+07:00`. */
const at = (time: string) => new Date(`2026-12-09T${time}:00+07:00`);

describe('Handling a mail through the API (#246)', { timeout: 60_000 }, () => {
  const store = new MemoryEmlStore();
  let testApp: TestApp;
  let db: Db;
  let mailModule: TestingModule;
  let queue: MemoryQueue;
  let templates: EmailTemplateService;
  /** The one that the API uses. */
  let processor: EmailProcessService;
  let query: EmailQueryService;
  let chain: EmailChainService;
  let equipmentScope: EquipmentScopeService;
  let templateId: number;
  let customerId: number;
  let otherCustomerId: number;
  let stationA: number;
  let stationB: number;
  let childOfA: number;
  /** Sees station A only. */
  let coord: LoggedInTestUser;
  /** Sees every station. */
  let second: LoggedInTestUser;
  let engineer: LoggedInTestUser;
  let admin: LoggedInTestUser;
  let serial = 0;

  beforeAll(async () => {
    testApp = await createTestApp({ emlStore: store });
    db = testApp.db;
    queue = new MemoryQueue(db);
    mailModule = await createEmailModule(
      db,
      testApp.app.get<Env>(ENV),
      {
        store: () => store,
        queue: () => queue,
      },
      testApp.owner,
    );
    templates = mailModule.get(EmailTemplateService);
    processor = testApp.app.get(EmailProcessService, { strict: false });
    query = testApp.app.get(EmailQueryService, { strict: false });
    chain = testApp.app.get(EmailChainService, { strict: false });
    equipmentScope = testApp.app.get(EquipmentScopeService, { strict: false });
    customerId = (await insertTestCustomer(db, { name: 'Action Bank' })).id;
    otherCustomerId = (await insertTestCustomer(db, { name: 'Other Bank' })).id;
    stationA = (await insertTestStation(db, { name: 'Action A' })).id;
    stationB = (await insertTestStation(db, { name: 'Action B' })).id;
    childOfA = (await insertTestStation(db, { name: 'Action A1', parent_id: stationA })).id;
    const server = testApp.app.getHttpServer();
    coord = await createAndLoginUser(db, server, {
      username: 'action.coord',
      roleCodes: ['COORD'],
      stationIds: [stationA],
    });
    second = await createAndLoginUser(db, server, {
      username: 'action.second',
      roleCodes: ['COORD'],
      all_stations: true,
    });
    engineer = await createAndLoginUser(db, server, {
      username: 'action.eng',
      roleCodes: ['ENG'],
      all_stations: true,
    });
    admin = await createAndLoginUser(db, server, {
      username: 'action.admin',
      roleCodes: ['ADMIN'],
      all_stations: true,
    });
    templateId = (
      await templates.create(SYSTEM, {
        customerId,
        code: 'tms',
        name: 'Template',
        definition: tmsTemplateDefinition(),
      })
    ).id;
  });

  afterAll(async () => {
    await mailModule.close();
    await testApp.close();
  });

  beforeEach(async () => {
    await db.delete(emailMessages);
    await db.delete(equipment);
    await templates.setMode(SYSTEM, templateId, 'CHAY_THU');
    queue = new MemoryQueue(db);
    store.stored.clear();
    store.failing = false;
    store.duringGet = null;
    parser.error = null;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const call = (
    session: ApiSession,
    method: 'get' | 'post' | 'put',
    path: string,
    body?: Record<string, unknown>,
  ) => sendJson(testApp.app.getHttpServer(), session, method, `/emails/${path}`, body);
  const updateManual = (id: number, change: object, version = 1, session: ApiSession = coord) =>
    call(session, 'put', `${id}/manual`, { base_version: version, ...NOTHING, ...change });
  const ignore = (id: number, version = 1, session: ApiSession = coord) =>
    call(session, 'post', `${id}/ignore`, { base_version: version, note: TYPED_NOTE });
  const reprocess = (id: number, session: ApiSession = coord, body?: Record<string, unknown>) =>
    call(session, 'post', `${id}/reprocess`, body);
  const emailOf = (res: ApiResult) => (res.body as EmailActionResultDto).email;
  /** Ids in the list of handled mails, then in the list of mails that wait. */
  const queues = async () => {
    const idsOf = async (path: string) =>
      ((await call(coord, 'get', path)).body as { items: EmailDetailDto[] }).items.map(
        (mail) => mail.id,
      );
    return [await idsOf('queue?handled=true'), await idsOf('queue')];
  };

  const addDevice = async (values: Partial<typeof equipment.$inferInsert> = {}) => {
    serial += 1;
    const [device] = await awaitSensitiveDb(
      'insert a device',
      db
        .insert(equipment)
        .values({
          serial_no: `ACTION-${serial}`,
          terminal_no: TERMINAL,
          equipment_type: 'I60XL',
          customer_id: customerId,
          station_id: stationA,
          ...values,
        })
        .returning({ id: equipment.id }),
    );
    return device!.id;
  };
  const moveDevice = (id: number, station_id: number, tx: Db = db) =>
    tx.update(equipment).set({ station_id }).where(eq(equipment.id, id));
  const moveStation = (id: number, parent_id: number, tx: Db = db) =>
    tx.update(stations).set({ parent_id }).where(eq(stations.id, id));

  const addMail = async (name: string, opts: TmsMailOptions = {}) => {
    const { outcome, emailId } = await awaitSensitiveDb(
      'ingest a mail',
      mailModule.get(EmailIngestService).ingest(tmsMailOf(`gm-${name}`, opts)),
    );
    expect(outcome).toBe('DA_LUU');
    return emailId;
  };
  const processMail = (id: number) => awaitSensitiveDb('process a mail', processor.process(id));
  const purgeFiles = (now: Date) =>
    awaitSensitiveDb('purge', mailModule.get(EmailRetentionService).purge(now));
  const addAndProcess = async (name: string, opts: TmsMailOptions = {}) => {
    const id = await addMail(name, opts);
    await processMail(id);
    return id;
  };
  /** Its device is not known yet, so it waits for a person and everybody sees it. */
  const addWaiting = async (name = 'waiting', opts: TmsMailOptions = {}) => {
    const id = await addAndProcess(name, opts);
    expect(await resultOf(id)).toEqual(['HANG_DOI_TAY', NOT_FOUND_DEVICE, 'TAO_MOI', id]);
    return id;
  };
  /** A mail that waits although its device, at station A, is known. */
  const addMatched = async () => {
    const deviceId = await addDevice();
    const id = await addAndProcess('matched');
    await setMail(id, { state: 'HANG_DOI_TAY', reason: 'LOAI_LOI_CAN_DUYET' });
    return { id, deviceId };
  };

  const setMail = (id: number, values: Partial<EmailMessageRow>, tx: Db = db) =>
    awaitSensitiveDb(
      'change a mail',
      tx.update(emailMessages).set(values).where(eq(emailMessages.id, id)),
    );
  const rowOf = async (id: number): Promise<EmailMessageRow> => {
    const [row] = await db.select().from(emailMessages).where(eq(emailMessages.id, id));
    return row!;
  };
  /** Codes only, so an assertion may print it: state, reason, lifecycle, id of the head. */
  const resultOf = async (id: number) => {
    const row = await rowOf(id);
    return [row.state, row.reason, row.lifecycle, row.head_email_id];
  };
  const expectNoCorrection = async (id: number) => {
    const row = await rowOf(id);
    const columns = [
      'manual_equipment_id',
      'manual_edit',
      'manual_edited_by',
      'manual_edited_at',
    ] as const;
    expect(columns.filter((column) => row[column] !== null)).toEqual([]);
  };

  /** Everything the API may change. Two equal results mean that nothing was written. */
  const capture = async () => ({
    mails: await db.select().from(emailMessages).orderBy(asc(emailMessages.id)),
    audit: await getMaxAuditId(db),
  });
  const expectNothingWritten = async (before: Awaited<ReturnType<typeof capture>>) => {
    expectSafe(isDeepStrictEqual(await capture(), before), 'a mail or the audit log has changed');
  };
  const auditsAfter = async (afterId: number, id: number) =>
    (await getAuditRowsAfter(db, afterId, { entity: 'email_message', entityId: String(id) })).map(
      ({ field, old_value, new_value, user_id, source }) => [
        field,
        old_value,
        new_value,
        user_id,
        source,
      ],
    );
  /** `[field, old, new]` of every audit row after `afterId`, in this order, all by `coord`. */
  const expectAudits = async (
    afterId: number,
    id: number,
    wanted: [string, string | null, string | null][],
  ) => {
    const rows = wanted.map((row) => [...row, coord.id, 'WEB']);
    expectSafe(
      isDeepStrictEqual(await auditsAfter(afterId, id), rows),
      'the audit rows are different',
    );
  };
  /** The answer must be what `GET /emails/{id}` gives the same person. */
  const expectCurrentDetail = async (res: ApiResult, id: number) => {
    expect(answerOf(res)).toBe('200');
    const { body } = await call(coord, 'get', String(id));
    expectSafe(isDeepStrictEqual(res.body, { email: body }), 'the answer is not up to date');
  };
  const expectGone = (res: ApiResult) => {
    expect(answerOf(res)).toBe('200');
    expectSafe(isDeepStrictEqual(res.body, { email: null }), 'the answer must hold no mail');
  };

  const withoutRole = async <T>(userId: number, run: () => Promise<T>): Promise<T> => {
    const removed = await db.delete(userRoles).where(eq(userRoles.user_id, userId)).returning();
    try {
      return await run();
    } finally {
      await db.insert(userRoles).values(removed);
    }
  };
  const removeStations = (tx: Db) =>
    tx.delete(userStations).where(eq(userStations.user_id, coord.id));
  const restoreStations = () =>
    db
      .insert(userStations)
      .values({ user_id: coord.id, station_id: stationA })
      .onConflictDoNothing();

  describe('PUT /emails/{id}/manual', () => {
    it('T03-02: stores the seven values and leaves what the machine read, and the other mails', async () => {
      const id = await addWaiting('first', { receivedAt: at('10:00') });
      await addAndProcess('resent', { receivedAt: at('10:05') });
      const deviceId = await addDevice({ terminal_no: SECOND_TERMINAL });
      const before = await capture();

      const res = await updateManual(id, { ...EVERYTHING, equipment_id: deviceId });
      await expectCurrentDetail(res, id);
      const { mails } = await capture();
      const changed = mails.find((mail) => mail.id === id)!;
      const { manual_edited_at: editedAt, updated_at: updatedAt } = changed;
      expectSafe(isDeepStrictEqual(editedAt, updatedAt), 'the time of the edit is wrong');
      const wanted = before.mails.map((mail) =>
        mail.id === id
          ? {
              ...mail,
              manual_equipment_id: deviceId,
              manual_edit: { v: 1, ...EVERYTHING },
              manual_edited_by: coord.id,
              manual_edited_at: editedAt,
              updated_at: updatedAt,
              version: 2,
            }
          : mail,
      );
      expectSafe(isDeepStrictEqual(mails, wanted), 'something else has changed');

      const { manual, equipment: shown, equipment_from: from } = emailOf(res)!;
      expect([shown?.id, from, manual?.equipment?.id]).toEqual([deviceId, 'MANUAL', deviceId]);
    });

    it('T03-03: the same content writes nothing; seven nulls remove the correction', async () => {
      const id = await addWaiting();
      const deviceId = await addDevice({ terminal_no: SECOND_TERMINAL });
      const content = { ...EVERYTHING, equipment_id: deviceId };
      expect(answerOf(await updateManual(id, content))).toBe('200');

      const before = await capture();
      await expectCurrentDetail(await updateManual(id, content, 2), id);
      await expectNothingWritten(before);
      expect(await queues()).toEqual([[id], []]);

      const cleared = await updateManual(id, {}, 2);
      await expectCurrentDetail(cleared, id);
      await expectNoCorrection(id);
      const row = await rowOf(id);
      expect([row.version, row.state]).toEqual([3, 'HANG_DOI_TAY']);
      expect(emailOf(cleared)?.has_manual_edit).toBe(false);
      expect(await queues()).toEqual([[], [id]]);
    });

    it('T03-03: the same content from another person writes nothing', async () => {
      const id = await addWaiting();
      expect(answerOf(await updateManual(id, EVERYTHING))).toBe('200');
      const before = await capture();
      expect(answerOf(await updateManual(id, EVERYTHING, 2, second))).toBe('200');
      await expectNothingWritten(before);
    });

    it('T03-04: every device that cannot be chosen gets the same answer', async () => {
      const id = await addWaiting();
      const devices = [
        UNKNOWN_ID,
        await addDevice({ terminal_no: SECOND_TERMINAL, station_id: stationB }),
        await addDevice({ terminal_no: SECOND_TERMINAL, customer_id: otherCustomerId }),
      ];
      const before = await capture();
      const bodies: unknown[] = [];
      for (const equipment_id of devices) {
        const res = await updateManual(id, { equipment_id });
        expect(answerOf(res)).toBe('422 EMAIL_EQUIPMENT_INVALID field=equipment_id');
        bodies.push(res.body);
      }
      expectSafe(
        bodies.every((body) => isDeepStrictEqual(body, bodies[0])),
        'the answers must not tell the devices apart',
      );
      await expectNothingWritten(before);
    });

    it('T03-04: the device is checked again when it stays the same', async () => {
      const id = await addWaiting();
      const deviceId = await addDevice({ terminal_no: SECOND_TERMINAL });
      const other = await addDevice({ terminal_no: SECOND_TERMINAL });
      expect(answerOf(await updateManual(id, { equipment_id: deviceId }))).toBe('200');
      await db
        .update(equipment)
        .set({ customer_id: otherCustomerId })
        .where(eq(equipment.id, deviceId));
      const before = await capture();
      expect(answerOf(await updateManual(id, { equipment_id: deviceId }, 2))).toBe(
        '422 EMAIL_EQUIPMENT_INVALID field=equipment_id',
      );
      await expectNothingWritten(before);
      expect(answerOf(await updateManual(id, { equipment_id: other }, 2))).toBe('200');
    });

    it('T03-21: only a device, also one that is no longer in use', async () => {
      const id = await addWaiting();
      const deviceId = await addDevice({
        terminal_no: SECOND_TERMINAL,
        equipment_status: 'RETIRED',
      });
      const res = await updateManual(id, { equipment_id: deviceId });
      await expectCurrentDetail(res, id);
      expect(emailOf(res)?.manual?.equipment?.id).toBe(deviceId);
      expectSafe(
        isDeepStrictEqual((await rowOf(id)).manual_edit, { v: 1, ...NO_VALUES }),
        'every key must be stored',
      );
      expect(await queues()).toEqual([[id], []]);
    });

    it('T03-20: the same instant in another time zone is the same content', async () => {
      const id = await addWaiting();
      const { fault_start_time } = TYPED;
      expect(answerOf(await updateManual(id, { fault_start_time }))).toBe('200');
      const before = await capture();
      const res = await updateManual(id, { fault_start_time: SAME_START_IN_UTC }, 2);
      expect(answerOf(res)).toBe('200');
      await expectNothingWritten(before);
    });

    it('T03-16: a mail that leaves the scope is saved, and nothing of it is answered', async () => {
      const id = await addWaiting();
      const chosen = await addDevice({ terminal_no: SECOND_TERMINAL });
      const own = await addDevice({ station_id: stationB });
      expect(answerOf(await updateManual(id, { equipment_id: chosen }))).toBe('200');
      await setMail(id, { equipment_id: own, reason: 'LOAI_LOI_CAN_DUYET' });

      expectGone(await updateManual(id, {}, 2));
      await expectNoCorrection(id);
      expect((await rowOf(id)).version).toBe(3);
      expect(answerOf(await call(coord, 'get', String(id)))).toBe('404 NOT_FOUND');
    });

    // [Hồi quy] The schema is from #228.
    it('T03-15: the phone number is stored without spaces and dots', async () => {
      const id = await addWaiting();
      const { international, spaced, stored, withoutZero } = TYPED_PHONES;
      expect(answerOf(await updateManual(id, { contact_phone: international }))).toBe('200');
      const isStored = async () => (await rowOf(id)).manual_edit?.contact_phone === stored;
      expectSafe(await isStored(), 'the number with +84 is stored differently');
      expect(answerOf(await updateManual(id, {}, 2))).toBe('200');
      expect(answerOf(await updateManual(id, { contact_phone: spaced }, 3))).toBe('200');
      expectSafe(await isStored(), 'the number with spaces is stored differently');
      for (const contact_phone of [withoutZero, 'N/A']) {
        expect((await updateManual(id, { contact_phone }, 4)).status).toBe(400);
      }
    });
  });

  describe('POST /emails/{id}/ignore', () => {
    it('T03-06: the incident goes on as if the mail had never come', async () => {
      const first = await addWaiting('first', { receivedAt: at('10:00') });
      const resent = await addAndProcess('resent', { receivedAt: at('10:05') });
      const arrived = await addAndProcess('arrived', { step: 'Arrived', receivedAt: at('10:10') });
      expect(await resultOf(resent)).toEqual(['DA_PHAN_TICH', null, 'GAN_CHO', first]);
      expect(await resultOf(arrived)).toEqual(['DA_PHAN_TICH', null, 'GAN_CHO', first]);
      expect(answerOf(await updateManual(first, EVERYTHING))).toBe('200');
      const parsed = (await rowOf(first)).parsed!;
      await setMail(first, { parsed: { ...parsed, repeat: { repeat: true, same_problem: true } } });
      const before = await rowOf(first);

      const res = await ignore(first, 2);
      await expectCurrentDetail(res, first);
      const after = await rowOf(first);
      const wanted = {
        ...before,
        parsed: { ...parsed, repeat: { repeat: false, same_problem: null } },
        state: 'BO_QUA',
        reason: 'TU_CHOI_THU_CONG',
        lifecycle: null,
        head_email_id: null,
        ignored_note: TYPED_NOTE,
        ignored_by: coord.id,
        ignored_at: after.ignored_at,
        updated_at: after.updated_at,
        version: 3,
      };
      expectSafe(after.ignored_at !== null, 'the time is missing');
      expectSafe(isDeepStrictEqual(after, wanted), 'the rest of the mail must stay');
      expect(await resultOf(resent)).toEqual(['HANG_DOI_TAY', NOT_FOUND_DEVICE, 'TAO_MOI', resent]);
      expect(await resultOf(arrived)).toEqual(['DA_PHAN_TICH', null, 'GAN_CHO', resent]);

      expect(answerOf(await ignore(resent))).toBe('200');
      expect(await resultOf(arrived)).toEqual(['DA_PHAN_TICH', null, 'TMS_KHONG_KHOP', null]);
      expect(await resultOf(first)).toEqual(['BO_QUA', 'TU_CHOI_THU_CONG', null, null]);
    });

    it('T03-07: the repeat warning of another incident follows', async () => {
      await addDevice();
      const first = await addWaiting('first', {
        inc: INC_A,
        terminal: RENAMED_TERMINAL,
        receivedAt: at('10:00'),
        start: '09-Dec-2026 09:00:00',
      });
      const resent = await addAndProcess('resent', {
        inc: INC_A,
        receivedAt: at('10:05'),
        start: '09-Dec-2026 09:00:00',
      });
      const later = await addAndProcess('later', {
        inc: INC_B,
        receivedAt: at('11:00'),
        start: '09-Dec-2026 10:00:00',
      });
      const warningOf = async (id: number) => (await rowOf(id)).parsed?.repeat;
      expect(await warningOf(later)).toEqual({ repeat: false, same_problem: null });
      expect(answerOf(await ignore(first))).toBe('200');
      expect(await resultOf(resent)).toEqual(['DA_PHAN_TICH', null, 'TAO_MOI', resent]);
      expect(await warningOf(later)).toEqual({ repeat: true, same_problem: true });
    });

    // [Hồi quy] T08-21, for a mail that was refused through the API.
    it('T03-08: a refused mail is never processed again', async () => {
      const id = await addWaiting();
      expect(answerOf(await ignore(id))).toBe('200');
      await addDevice();
      const before = await capture();
      await processMail(id);
      const days = { from: new Date('2026-01-01T00:00:00Z'), to: new Date('2027-01-01T00:00:00Z') };
      queue = new MemoryQueue(db);
      const queued = await mailModule.get(EmailProcessService).reprocess({ templateId, ...days });
      expect([queued, queue.ids.length]).toEqual([0, 0]);
      await expectNothingWritten(before);
    });

    it('T03-17: a mail that was never parsed keeps null and can still be read', async () => {
      const id = await addMail('broken');
      store.failing = true;
      expect(await errorCodeOf(() => processor.process(id))).toBe('EML_READ_FAILED');
      await processor.markExhausted(id);
      expect(await resultOf(id)).toEqual(['HANG_DOI_TAY', 'LOI_HE_THONG', null, null]);
      await expectCurrentDetail(await ignore(id), id);
      expect(await resultOf(id)).toEqual(['BO_QUA', 'TU_CHOI_THU_CONG', null, null]);
      expectSafe((await rowOf(id)).parsed === null, 'parsed must stay null');
    });
  });

  describe('a mail without a customer', () => {
    /** The parser refuses more than 1 MiB of headers, so nobody knows who sent it. */
    const addUnreadable = (name = 'unreadable') =>
      addMail(name, { headers: [`X-Filler: ${'a'.repeat(1_100_000)}`] });
    const WAITS = ['HANG_DOI_TAY', 'LOI_HE_THONG', null, null];
    const REFUSED = ['BO_QUA', 'TU_CHOI_THU_CONG', null, null];

    /** Runs `change` right before the row is read again, in the same transaction. */
    const beforeSecondRead = (change: (tx: Db) => Promise<unknown>) => {
      const requireVisible = query.requireVisible.bind(query);
      vi.spyOn(query, 'requireVisible')
        .mockImplementationOnce(requireVisible)
        .mockImplementationOnce(async (id, scope, tx) => {
          await change(tx);
          return requireVisible(id, scope, tx);
        });
    };

    it('a person without a station is offered only to ignore it, and can', async () => {
      const id = await addUnreadable();
      const actions = async () =>
        ((await call(coord, 'get', String(id))).body as EmailDetailDto).allowed_actions;
      await removeStations(db);
      try {
        expect(await actions()).toEqual(['IGNORE']);
        const res = await ignore(id);
        expect(answerOf(res)).toBe('200');
        expect(emailOf(res)?.allowed_actions).toEqual([]);
        expectSafe(emailOf(res)?.ignored?.note === TYPED_NOTE, 'the note must be shown');
        expect(await actions()).toEqual([]);
        expect((await queues())[1]).toEqual([]);
      } finally {
        await restoreStations();
      }
    });

    it('can be ignored by a person of any station, and nothing else changes', async () => {
      const id = await addUnreadable();
      expect(await resultOf(id)).toEqual(WAITS);
      const other = await addWaiting('other', { inc: INC_B });
      const [before, otherBefore] = [await rowOf(id), await rowOf(other)];
      expectSafe(before.customer_id === null, 'the mail must have no customer');
      const replay = vi.spyOn(chain, 'replay');
      const { audit } = await capture();

      await expectCurrentDetail(await ignore(id), id);
      const after = await rowOf(id);
      const wanted = {
        ...before,
        state: 'BO_QUA',
        reason: 'TU_CHOI_THU_CONG',
        ignored_note: TYPED_NOTE,
        ignored_by: coord.id,
        ignored_at: after.ignored_at,
        updated_at: after.updated_at,
        version: 2,
      };
      expectSafe(after.ignored_at !== null, 'the time is missing');
      expectSafe(isDeepStrictEqual(after, wanted), 'the rest of the mail must stay');
      expectSafe(isDeepStrictEqual(await rowOf(other), otherBefore), 'another mail has changed');
      expect(replay.mock.calls.length).toBe(0);
      await expectAudits(audit, id, [
        ['state', 'HANG_DOI_TAY', 'BO_QUA'],
        ['reason', 'LOI_HE_THONG', 'TU_CHOI_THU_CONG'],
        ['ignored_note', null, '***'],
      ]);
      expect((await queues())[1]).toEqual([other]);
    });

    it('only that: it cannot be corrected or processed, and needs a note and the version', async () => {
      const id = await addUnreadable();
      const deviceId = await addDevice();
      const before = await capture();
      const STATE = '422 EMAIL_STATE_NOT_ALLOWED';
      const lockPlacement = vi.spyOn(equipmentScope, 'lockPlacement');
      expect(answerOf(await updateManual(id, EVERYTHING))).toBe(STATE);
      const real = await updateManual(id, { equipment_id: deviceId });
      const unknown = await updateManual(id, { equipment_id: UNKNOWN_ID });
      expect([answerOf(real), answerOf(unknown)]).toEqual([STATE, STATE]);
      expectSafe(isDeepStrictEqual(real.body, unknown.body), 'the answer depends on the device');
      expect(lockPlacement.mock.calls.length).toBe(0);
      expect(answerOf(await reprocess(id))).toBe(STATE);
      expect(answerOf(await ignore(id, 7))).toBe('409 STALE_VERSION current=1');
      const noNote = await call(coord, 'post', `${id}/ignore`, { base_version: 1, note: ' ' });
      expect(noNote.status).toBe(400);
      expect(answerOf(await ignore(id, 1, engineer))).toBe('403 FORBIDDEN');
      await expectNothingWritten(before);

      expect(answerOf(await ignore(id))).toBe('200');
      const ignored = await capture();
      expect(answerOf(await ignore(id, 1, second))).toBe('409 STALE_VERSION current=2');
      expect(answerOf(await ignore(id, 2, second))).toBe(STATE);
      await expectNothingWritten(ignored);
    });

    it('its row is locked after the check of the rights and before the read that decides', async () => {
      const id = await addUnreadable();
      let locks: number[][] = [];
      const traces = await capturePerTxSql(db, async () => {
        locks = await captureAdvisoryLocks(async () => {
          expect(answerOf(await ignore(id))).toBe('200');
        });
      });
      expect(locks).toEqual([]);
      // By its id only: a wider lock would make people wait for mails that have nothing to do with it.
      const lockRow = /from "email_message" where "email_message"\."id" = \$1 for update$/i;
      const locking = traces.filter(({ queries }) => queries.some((text) => lockRow.test(text)));
      expect(locking.length).toBe(1);
      expectWriterVerificationSql(locking[0]!, { beforeSql: lockRow, expectedCount: 1 });
      const steps = locking[0]!.queries.flatMap((text) => {
        if (/^update "email_message"/i.test(text)) return ['write'];
        if (!/^select .* from "email_message"/is.test(text)) return [];
        return [lockRow.test(text) ? 'lock' : 'read'];
      });
      expect(steps.slice(0, 4)).toEqual(['read', 'lock', 'read', 'write']);
    });

    it.each<[string, Partial<EmailMessageRow>, string]>([
      ['version', { version: 2 }, '409 STALE_VERSION current=2'],
      ['state', { state: 'DA_PHAN_TICH', reason: null }, '422 EMAIL_STATE_NOT_ALLOWED'],
    ])('another %s after the wait for the lock is refused', async (_name, change, answer) => {
      const id = await addUnreadable();
      const before = await capture();
      beforeSecondRead((tx) => setMail(id, change, tx));
      expect(answerOf(await ignore(id))).toBe(answer);
      await expectNothingWritten(before);
    });

    it('a customer that came during the wait is refused: its lock is not held', async () => {
      const id = await addUnreadable();
      const before = await capture();
      beforeSecondRead((tx) => setMail(id, { customer_id: customerId }, tx));
      expect(answerOf(await ignore(id))).toBe('422 EMAIL_STATE_NOT_ALLOWED');
      await expectNothingWritten(before);
    });

    it.skipIf(!HAS_POSTGRES)('PostgreSQL: another such mail does not wait', async () => {
      const id = await addUnreadable();
      const other = await addUnreadable('unreadable-2');
      let answer = '';
      const detailInTx = query.detailInTx.bind(query);
      // The first one still holds its row here.
      vi.spyOn(query, 'detailInTx').mockImplementationOnce(async (mailId, scope, tx) => {
        answer = answerOf(await ignore(other, 1, second));
        return detailInTx(mailId, scope, tx);
      });
      expect([answerOf(await ignore(id)), answer]).toEqual(['200', '200']);
    });

    // PGlite has one connection, so only the api-postgres job can prove that one request waits.
    it.skipIf(!HAS_POSTGRES)(
      'PostgreSQL: the second of two people waits, then gets 409',
      async () => {
        const id = await addUnreadable();
        const waiting: Promise<ApiResult>[] = [];
        let isDone = false;
        let hasWaited = false;
        const detailInTx = query.detailInTx.bind(query);
        // The answer is read after the write, before the commit.
        vi.spyOn(query, 'detailInTx').mockImplementationOnce(async (mailId, scope, tx) => {
          const pid = await getBackendPid(tx);
          waiting.push(
            ignore(id, 1, second).finally(() => {
              isDone = true;
            }),
          );
          hasWaited = (await waitForRowLockWaiter(db, pid, () => isDone)) !== null;
          return detailInTx(mailId, scope, tx);
        });
        const first = await ignore(id);
        const [res] = await Promise.all(waiting);
        expect([hasWaited, answerOf(first), answerOf(res!)]).toEqual([
          true,
          '200',
          '409 STALE_VERSION current=2',
        ]);
        expect(await resultOf(id)).toEqual(REFUSED);
        expect((await rowOf(id)).ignored_by).toBe(coord.id);
      },
    );
  });

  describe('both ways to change a mail', () => {
    const BOTH = [
      ['manual', (id: number, version: number) => updateManual(id, EVERYTHING, version)],
      ['ignore', (id: number, version: number) => ignore(id, version)],
    ] as const;

    it.each(BOTH)('T03-05: %s: 404, then an old version, then the state', async (_name, act) => {
      const id = await addWaiting();
      await setMail(id, { version: 2 });
      const analysed = await addWaiting('analysed', { inc: INC_B });
      await setMail(analysed, { state: 'DA_PHAN_TICH', reason: null });
      const outside = await addWaiting('outside', { inc: '000000000003' });
      await setMail(outside, { equipment_id: await addDevice({ station_id: stationB }) });
      const noCustomer = await addMail('no-customer', { inc: '000000000004' });
      await setMail(noCustomer, { state: 'BO_QUA', reason: 'NGUOI_GUI_LA', customer_id: null });
      const before = await capture();

      expect(answerOf(await act(id, 1))).toBe('409 STALE_VERSION current=2');
      expect(answerOf(await act(analysed, 1))).toBe('422 EMAIL_STATE_NOT_ALLOWED');
      expect(answerOf(await act(analysed, 7))).toBe('409 STALE_VERSION current=1');
      expect(answerOf(await act(outside, 7))).toBe('404 NOT_FOUND');
      expect(answerOf(await act(outside, 1))).toBe('404 NOT_FOUND');
      expect(answerOf(await act(UNKNOWN_ID, 1))).toBe('404 NOT_FOUND');
      expect(answerOf(await act(noCustomer, 1))).toBe('422 EMAIL_STATE_NOT_ALLOWED');
      expect(answerOf(await act(noCustomer, 7))).toBe('409 STALE_VERSION current=1');
      await expectNothingWritten(before);
    });

    it.each(BOTH)(
      'T03-23: %s: a failed write gives 429 or 500 and shows nothing that was typed',
      async (_name, act) => {
        const id = await addWaiting();
        const before = await capture();
        const statuses: number[] = [];
        const bodies: unknown[] = [];
        const logs: string[] = [];
        for (const state of ['55P03', '22000']) {
          await testApp.owner!.db.execute(
            sql.raw(`CREATE OR REPLACE FUNCTION force_failure() RETURNS trigger LANGUAGE plpgsql AS $$
              BEGIN RAISE EXCEPTION 'forced failure' USING ERRCODE = '${state}'; END $$`),
          );
          await testApp.owner!.db.execute(
            sql.raw(`CREATE TRIGGER force_failure BEFORE UPDATE ON "email_message"
              FOR EACH ROW EXECUTE FUNCTION force_failure()`),
          );
          try {
            const output = await captureOutput(async () => {
              const res = await act(id, 1);
              statuses.push(res.status);
              bodies.push(res.body);
            });
            logs.push(output);
          } finally {
            await testApp.owner!.db.execute(
              sql.raw(`DROP TRIGGER force_failure ON "email_message"`),
            );
          }
        }
        expect(statuses).toEqual([429, 500]);
        expectSafe(
          isDeepStrictEqual(bodies[0], {
            code: 'RATE_LIMITED',
            message: 'Operation timed out waiting for lock',
            details: { reason: 'LOCK_TIMEOUT' },
          }),
          'the answer 429 must hold nothing else',
        );
        expectSafe(
          isDeepStrictEqual(bodies[1], {
            code: 'INTERNAL_ERROR',
            message: 'Internal server error',
          }),
          'the answer 500 must hold nothing else',
        );
        const log = logs.join('');
        const typed = [TYPED_NOTE, TYPED.contact_name, TYPED.contact_phone, 'Typed line'];
        expectSafe(!typed.some((text) => log.includes(text)), 'the typed text is in the log');
        expectSafe(!/forced failure|update "/i.test(log), 'the query is in the log');
        await expectNothingWritten(before);
      },
    );

    it('T03-19: text and times that PostgreSQL cannot store are refused by the name of the field', async () => {
      const id = await addWaiting();
      const before = await capture();
      for (const bad of ['\0', '\ud800']) {
        for (const field of ['reference_no', 'fault_description', 'contact_name'] as const) {
          const change = { ...EVERYTHING, [field]: `${TYPED[field]}${bad}x` };
          expect(answerOf(await updateManual(id, change))).toBe(
            `400 VALIDATION_FAILED field=${field}`,
          );
        }
        const res = await call(coord, 'post', `${id}/ignore`, {
          base_version: 1,
          note: `${TYPED_NOTE}${bad}x`,
        });
        expect(answerOf(res)).toBe('400 VALIDATION_FAILED field=note');
      }
      for (const fault_start_time of ['9999-12-31T20:00:00Z', '0001-01-01T00:00:00+07:00']) {
        expect(answerOf(await updateManual(id, { fault_start_time }))).toBe(
          '400 VALIDATION_FAILED field=fault_start_time',
        );
      }
      await expectNothingWritten(before);
      const last = { fault_start_time: '9999-12-31T23:59:59+07:00' };
      await expectCurrentDetail(await updateManual(id, last), id);
    });

    it('T03-13: the audit names the person and hides what is private', async () => {
      const id = await addWaiting();
      const deviceId = await addDevice({ terminal_no: SECOND_TERMINAL });
      let { audit } = await capture();
      expect(answerOf(await updateManual(id, { ...EVERYTHING, equipment_id: deviceId }))).toBe(
        '200',
      );
      const { reference_no, fault_start_time } = TYPED;
      await expectAudits(audit, id, [
        ['manual_equipment_id', null, String(deviceId)],
        ['reference_no', null, reference_no],
        ['fault_start_time', null, fault_start_time],
        ['fault_description', null, '***'],
        ['tower', null, 'RIGHT'],
        ['contact_name', null, '***'],
        ['contact_phone', null, '***'],
      ]);

      ({ audit } = await capture());
      const change = { ...EVERYTHING, contact_name: 'Someone', contact_phone: null };
      expect(answerOf(await updateManual(id, change, 2))).toBe('200');
      await expectAudits(audit, id, [
        ['manual_equipment_id', String(deviceId), null],
        ['contact_name', '***', '***'],
        ['contact_phone', '***', null],
      ]);

      ({ audit } = await capture());
      expect(answerOf(await ignore(id, 3))).toBe('200');
      await expectAudits(audit, id, [
        ['state', 'HANG_DOI_TAY', 'BO_QUA'],
        ['reason', NOT_FOUND_DEVICE, 'TU_CHOI_THU_CONG'],
        ['lifecycle', 'TAO_MOI', null],
        ['ignored_note', null, '***'],
      ]);
    });
  });

  describe('POST /emails/{id}/reprocess', () => {
    it('T03-11: a device that matches by itself wins over the one chosen by hand', async () => {
      const id = await addWaiting();
      const chosen = await addDevice({ terminal_no: SECOND_TERMINAL });
      expect(answerOf(await updateManual(id, { ...EVERYTHING, equipment_id: chosen }))).toBe('200');
      const before = await rowOf(id);
      const { audit } = await capture();
      const matched = await addDevice();

      const res = await reprocess(id);
      await expectCurrentDetail(res, id);
      const row = await rowOf(id);
      expect(await resultOf(id)).toEqual(['DA_PHAN_TICH', null, 'TAO_MOI', id]);
      expect([row.equipment_id, row.manual_equipment_id, row.version]).toEqual([
        matched,
        chosen,
        2,
      ]);
      expectSafe(
        isDeepStrictEqual(
          [row.manual_edit, row.manual_edited_by, row.manual_edited_at],
          [before.manual_edit, before.manual_edited_by, before.manual_edited_at],
        ),
        'the correction must stay',
      );
      const email = emailOf(res)!;
      expect([email.equipment?.id, email.equipment_from]).toEqual([matched, 'MAIL']);
      await expectAudits(audit, id, [['reprocess', null, 'REQUESTED']]);
    });

    it('T03-12: refuses a template that is off, a refused mail and one without a customer', async () => {
      const id = await addWaiting();
      const refused = await addWaiting('refused', { inc: INC_B });
      expect(answerOf(await ignore(refused))).toBe('200');
      const noCustomer = await addMail('no-customer', { inc: '000000000003' });
      await setMail(noCustomer, { customer_id: null });
      const { gets } = store;

      let before = await capture();
      expect(answerOf(await reprocess(refused))).toBe('422 EMAIL_STATE_NOT_ALLOWED');
      expect(answerOf(await reprocess(noCustomer))).toBe('422 EMAIL_STATE_NOT_ALLOWED');
      expect(answerOf(await reprocess(UNKNOWN_ID))).toBe('404 NOT_FOUND');
      await expectNothingWritten(before);

      await templates.setMode(SYSTEM, templateId, 'OFF');
      before = await capture();
      expect(answerOf(await reprocess(id))).toBe('422 EMAIL_TEMPLATE_OFF');
      expect(answerOf(await reprocess(noCustomer))).toBe('422 EMAIL_STATE_NOT_ALLOWED');
      await expectNothingWritten(before);
      expect(store.gets).toBe(gets);
    });

    it('T03-12: a file that cannot be read gives the reason', async () => {
      const id = await addWaiting();
      store.failing = true;
      expect(answerOf(await reprocess(id))).toBe('503 EMAIL_PROCESS_FAILED reason=EML_READ_FAILED');
      expect(await resultOf(id)).toEqual(['HANG_DOI_TAY', NOT_FOUND_DEVICE, 'TAO_MOI', id]);
    });

    it('#275 T01-10: a mail whose file has expired has no source and cannot be processed', async () => {
      const id = await addWaiting();
      const at = '2029-01-10T02:00:00+07:00';
      const purged = await purgeFiles(new Date(at));
      expect(purged).toEqual({ deleted: 1, failed: 0, orphans: 0 });
      const before = await capture();

      const res = await call(coord, 'get', String(id));
      expect(answerOf(res)).toBe('200');
      const mail = res.body as EmailDetailDto;
      expect([mail.has_source, mail.source_deleted_at]).toEqual([false, at]);
      expect(mail.allowed_actions).toEqual(['EDIT', 'IGNORE']);
      expectSafe(mail.parsed !== null, 'what the machine read must stay');
      expect(answerOf(await call(coord, 'get', `${id}/source`))).toBe('404 NOT_FOUND');
      expect(answerOf(await reprocess(id))).toBe('422 EMAIL_STATE_NOT_ALLOWED');
      await expectNothingWritten(before);
    });

    it('T03-12: the reason is not for someone who no longer sees the mail', async () => {
      const deviceId = await addDevice();
      const id = await addAndProcess('moved');
      store.duringGet = async () => {
        await moveDevice(deviceId, stationB);
        throw new Error('no file');
      };
      const res = await reprocess(id);
      expect(answerOf(res)).toBe('404 NOT_FOUND');
      expect((await rowOf(id)).last_error).toBe('EML_READ_FAILED');
    });

    it('T03-12: the device that matches is at a station of someone else', async () => {
      const id = await addWaiting();
      await addDevice({ station_id: stationB });
      expectGone(await reprocess(id));
      expect(await resultOf(id)).toEqual(['DA_PHAN_TICH', null, 'TAO_MOI', id]);
    });

    it('takes no body or an empty one, and refuses any key', async () => {
      const id = await addWaiting();
      const before = await capture();
      const { gets } = store;
      for (const body of [{ base_version: 1 }, { note: TYPED_NOTE }]) {
        expect((await reprocess(id, coord, body)).status).toBe(400);
      }
      await expectNothingWritten(before);
      expect(store.gets).toBe(gets);
      expect(answerOf(await reprocess(id, coord, {}))).toBe('200');
      expect(answerOf(await reprocess(id))).toBe('200');
    });

    it('the file fails after another person has ignored the mail: it stays ignored', async () => {
      const id = await addWaiting();
      let ignored: Awaited<ReturnType<typeof capture>> | undefined;
      store.duringGet = async () => {
        expect(answerOf(await ignore(id, 1, second))).toBe('200');
        ignored = await capture();
        throw new Error('no file');
      };
      expect(answerOf(await reprocess(id))).toBe('422 EMAIL_STATE_NOT_ALLOWED');
      await expectNothingWritten(ignored!);
    });

    it('a failure that could not be stored has a reason as well', async () => {
      const id = await addWaiting();
      vi.spyOn(processor, 'process').mockRejectedValueOnce(new Error('PROCESS_FAILED'));
      expect(answerOf(await reprocess(id))).toBe('503 EMAIL_PROCESS_FAILED reason=PROCESS_FAILED');
    });

    describe('T03-18: something changes between the check and the run', () => {
      /** Runs `change` after the first transaction of the API, before the mail is processed. */
      const beforeProcess = (change: () => Promise<unknown>) => {
        const process = processor.process.bind(processor);
        vi.spyOn(processor, 'process').mockImplementationOnce(async (id) => {
          await change();
          return process(id);
        });
      };

      it('another person ignores the mail', async () => {
        const id = await addWaiting();
        let answer = '';
        beforeProcess(async () => {
          answer = answerOf(await ignore(id, 1, second));
        });
        expect(answerOf(await reprocess(id))).toBe('422 EMAIL_STATE_NOT_ALLOWED');
        expect(answer).toBe('200');
        expect(await resultOf(id)).toEqual(['BO_QUA', 'TU_CHOI_THU_CONG', null, null]);
      });

      it('the template turns off', async () => {
        const id = await addWaiting();
        beforeProcess(() => templates.setMode(SYSTEM, templateId, 'OFF'));
        expect(answerOf(await reprocess(id))).toBe('422 EMAIL_TEMPLATE_OFF');
      });

      describe('#275: the file expires', () => {
        const expire = async () => {
          const now = new Date('2029-01-10T02:00:00+07:00');
          const purged = await purgeFiles(now);
          expect(purged).toEqual({ deleted: 1, failed: 0, orphans: 0 });
        };

        it.each([
          ['before the run', () => beforeProcess(expire)],
          [
            'while the mail is analysed',
            () => {
              store.duringGet = expire;
            },
          ],
          [
            'just before the file is read',
            () => {
              const get = store.get.bind(store);
              vi.spyOn(store, 'get').mockImplementationOnce(async (key, opts) => {
                await expire();
                return get(key, opts);
              });
            },
          ],
        ] as const)('%s: nothing was processed, so 422', async (_name, arrange) => {
          const id = await addWaiting();
          // A run that writes a result would find this device.
          await addDevice();
          const before = await rowOf(id);
          arrange();
          expect(answerOf(await reprocess(id))).toBe('422 EMAIL_STATE_NOT_ALLOWED');
          expect(await resultOf(id)).toEqual(['HANG_DOI_TAY', NOT_FOUND_DEVICE, 'TAO_MOI', id]);
          const after = await rowOf(id);
          expect([after.eml_path === null, after.processed_at]).toEqual([
            true,
            before.processed_at,
          ]);
        });

        /** The deletion of the file is done, the one of its path still waits. */
        const deleteFileOnly = () => {
          store.stored.clear();
          return Promise.resolve();
        };

        it('the file is gone and the row still names it: 422', async () => {
          const id = await addWaiting();
          beforeProcess(deleteFileOnly);
          expect(answerOf(await reprocess(id))).toBe('422 EMAIL_STATE_NOT_ALLOWED');
          const row = await rowOf(id);
          expect([row.eml_path === null, row.last_error, row.retry_count]).toEqual([
            false,
            'EML_READ_FAILED',
            1,
          ]);
        });

        it.each([
          ['EIO', '503 EMAIL_PROCESS_FAILED reason=EML_READ_FAILED'],
          ['ENOENT', '422 EMAIL_STATE_NOT_ALLOWED'],
        ])('the disk reads the file with %s, and then it is gone: %s', async (code, answer) => {
          const id = await addWaiting();
          const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vpm-reprocess-'));
          try {
            const disk = new FileBlobStore(root);
            vi.spyOn(store, 'get').mockImplementationOnce(async (key, opts) => {
              await disk.put(key, Buffer.from('mail'));
              vi.spyOn(fs, 'readFile').mockImplementationOnce(async () => {
                await fs.rm(path.join(root, key));
                throw Object.assign(new Error('read'), { code });
              });
              return disk.get(key, opts);
            });
            expect(answerOf(await reprocess(id))).toBe(answer);
          } finally {
            await fs.rm(root, { recursive: true, force: true });
          }
        });

        /** Runs `change` after the run, whatever its end was. */
        const afterProcess = (change: () => Promise<unknown>) => {
          const process = processor.process.bind(processor);
          vi.spyOn(processor, 'process').mockImplementationOnce(async (id) => {
            try {
              return await process(id);
            } finally {
              await change();
            }
          });
        };

        it.each([
          [
            'EML_READ_FAILED',
            () => {
              store.duringGet = () => Promise.reject(new Error('timeout'));
            },
          ],
          [
            'PARSE_FAILED',
            () => {
              parser.error = new Error('parser');
            },
          ],
        ] as const)('after a run that failed with %s: still 503', async (reason, arrange) => {
          const id = await addWaiting();
          arrange();
          afterProcess(expire);
          expect(answerOf(await reprocess(id))).toBe(`503 EMAIL_PROCESS_FAILED reason=${reason}`);
          expect((await rowOf(id)).eml_path === null).toBe(true);
        });

        it.each([
          ['the file expires', expire],
          ['the template turns off', () => templates.setMode(SYSTEM, templateId, 'OFF')],
        ] as const)('after a run that wrote its result, %s: 200', async (_name, change) => {
          const id = await addWaiting();
          await addDevice();
          afterProcess(change);
          await expectCurrentDetail(await reprocess(id), id);
          expect(await resultOf(id)).toEqual(['DA_PHAN_TICH', null, 'TAO_MOI', id]);
        });

        it('someone who no longer sees the mail only learns that', async () => {
          const { id, deviceId } = await addMatched();
          beforeProcess(async () => {
            await expire();
            await moveDevice(deviceId, stationB);
          });
          expectGone(await reprocess(id));
        });

        it('someone who no longer sees the mail does not learn that its file is gone', async () => {
          const { id, deviceId } = await addMatched();
          beforeProcess(async () => {
            await deleteFileOnly();
            await moveDevice(deviceId, stationB);
          });
          expect(answerOf(await reprocess(id))).toBe('404 NOT_FOUND');
        });
      });

      it.each([
        [
          'another person ignores the mail',
          async (id: number) => expect(answerOf(await ignore(id, 1, second))).toBe('200'),
        ],
        ['the template turns off', () => templates.setMode(SYSTEM, templateId, 'OFF')],
      ] as const)('the device moves and %s: only the scope is answered', async (_name, change) => {
        const { id, deviceId } = await addMatched();
        beforeProcess(async () => {
          await change(id);
          await moveDevice(deviceId, stationB);
        });
        expectGone(await reprocess(id));
      });

      it('the person loses the right', async () => {
        const id = await addWaiting();
        const removed = await db.select().from(userRoles).where(eq(userRoles.user_id, coord.id));
        beforeProcess(() => db.delete(userRoles).where(eq(userRoles.user_id, coord.id)));
        try {
          expect(answerOf(await reprocess(id))).toBe('403 FORBIDDEN');
        } finally {
          await db.insert(userRoles).values(removed).onConflictDoNothing();
        }
      });
    });

    it('T03-22: one person has at most three runs, and the third waits before its check', async () => {
      const id = await addWaiting();
      const { audit } = await capture();
      const releases: (() => void)[] = [];
      store.duringGet = () => {
        const { promise, resolve } = createDeferred<void>();
        releases.push(resolve);
        return promise;
      };
      const answers: string[] = [];
      const runs = Array.from({ length: 4 }, async () => {
        answers.push(answerOf(await reprocess(id)));
      });
      try {
        await vi.waitFor(() => expect([answers.length, releases.length]).toEqual([1, 2]), {
          timeout: 10_000,
        });
        expect(answers).toEqual(['503 EMAIL_PROCESS_FAILED']);
        expect((await auditsAfter(audit, id)).length).toBe(2);
      } finally {
        store.duringGet = null;
        releases.forEach((release) => release());
        await Promise.all(runs);
      }
      expect(answers).toEqual(['503 EMAIL_PROCESS_FAILED', '200', '200', '200']);
      expect((await auditsAfter(audit, id)).length).toBe(3);
    });
  });

  describe('rights and locks', () => {
    const three = async (session: ApiSession, id: number) => [
      answerOf(await updateManual(id, EVERYTHING, 1, session)),
      answerOf(await ignore(id, 1, session)),
      answerOf(await reprocess(id, session)),
    ];

    it('T03-14: ENG, a person who lost the role, and a request without the CSRF token', async () => {
      const id = await addWaiting();
      const before = await capture();
      const FORBIDDEN = Array.from({ length: 3 }, () => '403 FORBIDDEN');
      expect(await three(engineer, id)).toEqual(FORBIDDEN);
      expect(await withoutRole(coord.id, () => three(coord, id))).toEqual(FORBIDDEN);
      const answers = await three({ cookie: coord.cookie, csrfToken: '' }, id);
      expect(answers).toEqual(Array.from({ length: 3 }, () => '403 CSRF_INVALID'));
      await expectNothingWritten(before);
    });

    it('checks the rights in the transaction before its only lock, the one of the customer', async () => {
      const id = await addWaiting();
      const other = await addWaiting('other', { inc: INC_B });
      for (const act of [() => updateManual(id, EVERYTHING), () => ignore(id, 2)]) {
        let locks: number[][] = [];
        const traces = await capturePerTxSql(db, async () => {
          locks = await captureAdvisoryLocks(async () => {
            expect(answerOf(await act())).toBe('200');
          });
        });
        expect(locks).toEqual([[ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS, customerId]]);
        expectLockedAfterCheck(traces, 1);
      }

      // The check, then the run of `process`, which has no person.
      let locks: number[][] = [];
      const traces = await capturePerTxSql(db, async () => {
        locks = await captureAdvisoryLocks(async () => {
          expect(answerOf(await reprocess(other))).toBe('200');
        });
      });
      const lock = [ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS, customerId];
      expect(locks).toEqual([lock, lock]);
      expectLockedAfterCheck(traces, 2);
    });

    /** The locks, the reads of a device and the write, in order. A lock of a device names its filters. */
    const stepsOf = (traces: Awaited<ReturnType<typeof capturePerTxSql>>) =>
      traces
        .flatMap(({ queries }) => queries)
        .flatMap((text) => {
          if (text.includes('pg_advisory_xact_lock(')) return ['customer lock'];
          if (/^update "email_message"/i.test(text)) return ['write'];
          const where = /^select .* from "equipment" where (.*)$/i.exec(text.trim())?.[1];
          if (where === undefined) return [];
          if (!/ for share$/i.test(where)) return ['device'];
          const filters = ['id', 'customer_id', 'station_id'].filter((column) =>
            new RegExp(`"${column}" (?:=|in) `, 'i').test(where),
          );
          return [`device locked by ${filters.join(', ')}`];
        });

    it('locks the chosen device in one read that names the customer and the stations', async () => {
      const equipment_id = await addDevice({ terminal_no: SECOND_TERMINAL });
      for (const [inc, session, filters] of [
        [INC_A, coord, 'id, customer_id, station_id'],
        [INC_B, second, 'id, customer_id'],
      ] as const) {
        const id = await addWaiting(inc, { inc });
        const traces = await capturePerTxSql(db, async () => {
          expect(answerOf(await updateManual(id, { equipment_id }, 1, session))).toBe('200');
        });
        const steps = stepsOf(traces);
        // The answer reads the device again, to show it.
        expect(steps.slice(0, steps.indexOf('write') + 1)).toEqual([
          'customer lock',
          `device locked by ${filters}`,
          'write',
        ]);
      }
    });

    it('T03-04: a person without a station gets the same answer, and no device is locked', async () => {
      const id = await addWaiting();
      const equipment_id = await addDevice({ terminal_no: SECOND_TERMINAL });
      const unknown = await updateManual(id, { equipment_id: UNKNOWN_ID });
      const before = await capture();
      let res: ApiResult | undefined;
      await removeStations(db);
      try {
        const traces = await capturePerTxSql(db, async () => {
          res = await updateManual(id, { equipment_id });
        });
        expect(stepsOf(traces)).toEqual(['customer lock']);
      } finally {
        await restoreStations();
      }
      expect(answerOf(res!)).toBe('422 EMAIL_EQUIPMENT_INVALID field=equipment_id');
      expectSafe(isDeepStrictEqual(res!.body, unknown.body), 'the answers must be the same');
      await expectNothingWritten(before);
    });

    const expectLockedAfterCheck = (
      traces: Awaited<ReturnType<typeof capturePerTxSql>>,
      count: number,
    ) => {
      const locking = traces.filter(({ queries }) =>
        queries.some((text) => text.includes('pg_advisory_xact_lock(')),
      );
      expect(locking.length).toBe(count);
      expectWriterVerificationSql(locking[0]!, {
        beforeSql: /pg_advisory_xact_lock\(/i,
        expectedCount: 1,
      });
    };
  });

  describe('what changed while the request waited for the lock', () => {
    const ACTIONS = [
      ['manual', (id: number) => updateManual(id, EVERYTHING)],
      ['ignore', (id: number) => ignore(id)],
      ['reprocess', (id: number) => reprocess(id)],
    ] as const;

    /** Runs `change` right after the first read of the mail, in the same transaction. */
    const afterFirstRead = (change: (tx: Db) => Promise<unknown>) => {
      const requireVisible = query.requireVisible.bind(query);
      vi.spyOn(query, 'requireVisible').mockImplementationOnce(async (id, scope, tx) => {
        const found = await requireVisible(id, scope, tx);
        await change(tx);
        return found;
      });
    };

    it.each(ACTIONS)('T03-10: %s: the device moved to another station', async (_name, act) => {
      const { id, deviceId } = await addMatched();
      const before = await capture();
      afterFirstRead((tx) => moveDevice(deviceId, stationB, tx));
      expect(answerOf(await act(id))).toBe('404 NOT_FOUND');
      await expectNothingWritten(before);
    });

    it.each(ACTIONS)('T03-10: %s: the person lost the station', async (_name, act) => {
      const { id } = await addMatched();
      const before = await capture();
      afterFirstRead(removeStations);
      try {
        expect(answerOf(await act(id))).toBe('404 NOT_FOUND');
      } finally {
        await restoreStations();
      }
      await expectNothingWritten(before);
    });

    it.each(ACTIONS.slice(0, 2))('T03-09: %s: the mail got another result', async (_name, act) => {
      const { id } = await addMatched();
      const before = await capture();
      afterFirstRead((tx) => setMail(id, { state: 'DA_PHAN_TICH', reason: null }, tx));
      expect(answerOf(await act(id))).toBe('422 EMAIL_STATE_NOT_ALLOWED');
      afterFirstRead((tx) => setMail(id, { version: 2 }, tx));
      expect(answerOf(await act(id))).toBe('409 STALE_VERSION current=2');
      await expectNothingWritten(before);
    });

    it.each([
      ['manual', (id: number, version: number) => updateManual(id, EVERYTHING, version)],
      ['ignore', (id: number, version: number) => ignore(id, version)],
    ] as const)(
      '#263: %s: another customer: 404, then an old version, then the state',
      async (_name, act) => {
        const { id, deviceId } = await addMatched();
        const replay = vi.spyOn(chain, 'replay');
        for (const first of [customerId, null]) {
          await setMail(id, { customer_id: first });
          const before = await capture();
          const change = (tx: Db) => setMail(id, { customer_id: otherCustomerId }, tx);
          afterFirstRead(change);
          expect(answerOf(await act(id, 7))).toBe('409 STALE_VERSION current=1');
          afterFirstRead(change);
          expect(answerOf(await act(id, 1))).toBe('422 EMAIL_STATE_NOT_ALLOWED');
          afterFirstRead(async (tx) => {
            await change(tx);
            await moveDevice(deviceId, stationB, tx);
          });
          expect(answerOf(await act(id, 7))).toBe('404 NOT_FOUND');
          await expectNothingWritten(before);
        }
        expect(replay.mock.calls.length).toBe(0);
      },
    );

    it.each(ACTIONS)('%s: the mail got another customer', async (_name, act) => {
      const { id } = await addMatched();
      const before = await capture();
      const { gets } = store;
      const replay = vi.spyOn(chain, 'replay');
      afterFirstRead((tx) => setMail(id, { customer_id: otherCustomerId }, tx));
      expect(answerOf(await act(id))).toBe('422 EMAIL_STATE_NOT_ALLOWED');
      expect([replay.mock.calls.length, store.gets]).toEqual([0, gets]);
      await expectNothingWritten(before);
    });

    describe('the lock of the chosen device', () => {
      type Change = (tx: Db) => Promise<unknown>;

      /** Runs `before` and `after` around the lock, in the same transaction. */
      const aroundDeviceLock = ({ before, after }: { before?: Change; after?: Change }) => {
        const lockPlacement = equipmentScope.lockPlacement.bind(equipmentScope);
        vi.spyOn(equipmentScope, 'lockPlacement').mockImplementationOnce(async (...args) => {
          const tx = args.at(-1) as Db;
          await before?.(tx);
          const device = await lockPlacement(...args);
          await after?.(tx);
          return device;
        });
      };

      it('the device of the mail leaves the station and the chosen one comes: 404', async () => {
        const { id, deviceId } = await addMatched();
        const equipment_id = await addDevice({
          terminal_no: SECOND_TERMINAL,
          station_id: stationB,
        });
        const before = await capture();
        aroundDeviceLock({
          before: async (tx) => {
            await moveDevice(deviceId, stationB, tx);
            await moveDevice(equipment_id, stationA, tx);
          },
        });
        expect(answerOf(await updateManual(id, { equipment_id }))).toBe('404 NOT_FOUND');
        await expectNothingWritten(before);
      });

      it('the device of the mail moves during the lock: 404', async () => {
        const { id, deviceId } = await addMatched();
        const equipment_id = await addDevice({ terminal_no: SECOND_TERMINAL });
        const before = await capture();
        aroundDeviceLock({ after: (tx) => moveDevice(deviceId, stationB, tx) });
        expect(answerOf(await updateManual(id, { equipment_id }))).toBe('404 NOT_FOUND');
        await expectNothingWritten(before);
      });

      it('the station of the chosen device leaves the scope during the lock: 422', async () => {
        const id = await addWaiting();
        const equipment_id = await addDevice({
          terminal_no: SECOND_TERMINAL,
          station_id: childOfA,
        });
        const before = await capture();
        aroundDeviceLock({ after: (tx) => moveStation(childOfA, stationB, tx) });
        expect(answerOf(await updateManual(id, { equipment_id }))).toBe(
          '422 EMAIL_EQUIPMENT_INVALID field=equipment_id',
        );
        await expectNothingWritten(before);
        expect(answerOf(await updateManual(id, { equipment_id }))).toBe('200');
      });

      it.each([
        ['a change', { tower: 'LEFT' }, 1],
        ['no change', {}, 0],
      ])('#250: %s: the answer uses the scope of after the lock', async (_name, change, saved) => {
        await addDevice({ station_id: childOfA });
        const id = await addAndProcess('child');
        await setMail(id, { state: 'HANG_DOI_TAY', reason: 'LOAI_LOI_CAN_DUYET' });
        const equipment_id = await addDevice({ terminal_no: SECOND_TERMINAL });
        const chosen = await updateManual(id, { equipment_id });
        expectSafe(!!emailOf(chosen)?.parsed?.enrich, 'the device of the mail must be shown first');

        const audit = await getMaxAuditId(db);
        aroundDeviceLock({ after: (tx) => moveStation(childOfA, stationB, tx) });
        try {
          const res = await updateManual(id, { equipment_id, ...change }, 2);
          expect(answerOf(res)).toBe('200');
          expectSafe(emailOf(res)?.parsed?.enrich === null, 'a device outside the scope is shown');
          expect(emailOf(res)?.version).toBe(2 + saved);
          expect((await auditsAfter(audit, id)).length).toBe(saved);
        } finally {
          await moveStation(childOfA, stationA);
        }
      });
    });

    // PGlite has one connection, so only the api-postgres job can prove that one request waits.
    describe.skipIf(!HAS_POSTGRES)('PostgreSQL', () => {
      const race = <TBlocker, TWaiter>(
        blocker: () => Promise<TBlocker>,
        waiter: () => Promise<TWaiter>,
      ) =>
        raceBlockerThenWaiterOnAdvisoryLock(
          { db, lockKey: [ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS, customerId] },
          blocker,
          waiter,
        );

      it('T03-09 (a): two people ignore the same mail', async () => {
        const id = await addWaiting();
        const { blockerResult, waiterResult } = await race(
          () => ignore(id),
          () => ignore(id, 1, second),
        );
        expect([answerOf(blockerResult), answerOf(waiterResult)]).toEqual([
          '200',
          '409 STALE_VERSION current=2',
        ]);
        expect((await rowOf(id)).ignored_by).toBe(coord.id);
      });

      it('T03-09 (b): the mail is processed first, then ignored', async () => {
        const id = await addWaiting();
        await addDevice();
        const { waiterResult } = await race(
          () => processMail(id),
          () => ignore(id),
        );
        expect(answerOf(waiterResult)).toBe('422 EMAIL_STATE_NOT_ALLOWED');
        expect(await resultOf(id)).toEqual(['DA_PHAN_TICH', null, 'TAO_MOI', id]);
        expect((await rowOf(id)).ignored_at === null).toBe(true);
      });

      it('T03-09 (c): the mail is ignored first, then processed', async () => {
        const id = await addWaiting();
        await addDevice();
        const { blockerResult } = await race(
          () => ignore(id),
          () => processMail(id),
        );
        expect(answerOf(blockerResult)).toBe('200');
        expect(await resultOf(id)).toEqual(['BO_QUA', 'TU_CHOI_THU_CONG', null, null]);
      });

      it.each([
        ['updateManual', (id: number) => updateManual(id, { tower: 'LEFT' }, 1, second)],
        ['ignore', (id: number) => ignore(id, 1, second)],
      ] as const)('updateManual, then %s of the same version', async (_name, act) => {
        const id = await addWaiting();
        const { blockerResult, waiterResult } = await race(
          () => updateManual(id, EVERYTHING),
          () => act(id),
        );
        expect([answerOf(blockerResult), answerOf(waiterResult)]).toEqual([
          '200',
          '409 STALE_VERSION current=2',
        ]);
        const row = await rowOf(id);
        expect([row.state, row.manual_edited_by]).toEqual(['HANG_DOI_TAY', coord.id]);
      });

      const INVALID = '422 EMAIL_EQUIPMENT_INVALID field=equipment_id';

      /**
       * Starts the request while `change` is not committed. It is committed when the request waits for
       * a row of it (then `whileWaiting` runs first) or has ended.
       */
      const raceWithChange = async (
        change: (tx: Db) => Promise<unknown>,
        run: () => Promise<ApiResult>,
        whileWaiting?: () => Promise<unknown>,
      ) => {
        let isDone = false;
        let hasWaited = false;
        // Not returned from the transaction, which would then wait for it before the commit.
        const requests: Promise<ApiResult>[] = [];
        try {
          await db.transaction(async (tx) => {
            await change(tx);
            const pid = await getBackendPid(tx);
            requests.push(
              run().finally(() => {
                isDone = true;
              }),
            );
            hasWaited = (await waitForRowLockWaiter(db, pid, () => isDone)) !== null;
            if (!hasWaited && !isDone) {
              throw new Error('The request has neither waited nor ended');
            }
            await whileWaiting?.();
          });
        } finally {
          // After a failure as well, so that no request runs on into the next test.
          await Promise.allSettled(requests);
        }
        const [res] = await Promise.all(requests);
        return [hasWaited, answerOf(res!)];
      };
      const holdDevice = (id: number, tx: Db) =>
        tx.select({ id: equipment.id }).from(equipment).where(eq(equipment.id, id)).for('update');
      /** The answer that the request gets while another transaction still holds the device. */
      const chooseWhileHeld = (id: number, equipment_id: number) =>
        db.transaction(async (tx) => {
          await holdDevice(equipment_id, tx);
          return updateManual(id, { equipment_id });
        });

      it('the device moves first: the choice waits, then is refused', async () => {
        const id = await addWaiting();
        const equipment_id = await addDevice({ terminal_no: SECOND_TERMINAL });
        const before = await capture();
        const result = await raceWithChange(
          (tx) => moveDevice(equipment_id, stationB, tx),
          () => updateManual(id, { equipment_id }),
        );
        expect(result).toEqual([true, INVALID]);
        await expectNothingWritten(before);
      });

      it.each([
        ['at another station', () => ({ station_id: stationB })],
        ['of another customer', () => ({ customer_id: otherCustomerId })],
      ])('a held device %s: the same answer as for no device, at once', async (_name, values) => {
        const id = await addWaiting();
        const equipment_id = await addDevice({ terminal_no: SECOND_TERMINAL, ...values() });
        const before = await capture();
        const unknown = await updateManual(id, { equipment_id: UNKNOWN_ID });
        const res = await chooseWhileHeld(id, equipment_id);
        expect([answerOf(unknown), answerOf(res)]).toEqual([INVALID, INVALID]);
        expectSafe(isDeepStrictEqual(res.body, unknown.body), 'the answers must be the same');
        await expectNothingWritten(before);
      });

      it('a device that can be chosen is held for too long: 429', async () => {
        const id = await addWaiting();
        const equipment_id = await addDevice({ terminal_no: SECOND_TERMINAL });
        const before = await capture();
        expect(answerOf(await chooseWhileHeld(id, equipment_id))).toBe(
          '429 RATE_LIMITED reason=LOCK_TIMEOUT',
        );
        await expectNothingWritten(before);
      });

      it('one transaction swaps the stations of both devices: nothing is written', async () => {
        const { id, deviceId } = await addMatched();
        const equipment_id = await addDevice({
          terminal_no: SECOND_TERMINAL,
          station_id: stationB,
        });
        const before = await capture();
        const result = await raceWithChange(
          async (tx) => {
            await moveDevice(deviceId, stationB, tx);
            await moveDevice(equipment_id, stationA, tx);
          },
          () => updateManual(id, { equipment_id }),
        );
        // Before the commit the chosen device is out of the scope, so there is nothing to wait for.
        expect(result).toEqual([false, INVALID]);
        await expectNothingWritten(before);
      });

      it('the tree of stations changes while the choice waits: the old scope is not used', async () => {
        const id = await addWaiting();
        const equipment_id = await addDevice({
          terminal_no: SECOND_TERMINAL,
          station_id: childOfA,
        });
        const before = await capture();
        try {
          const result = await raceWithChange(
            (tx) => holdDevice(equipment_id, tx),
            () => updateManual(id, { equipment_id }),
            () => moveStation(childOfA, stationB),
          );
          expect(result).toEqual([true, INVALID]);
        } finally {
          await moveStation(childOfA, stationA);
        }
        await expectNothingWritten(before);
      });

      it('#250: a change of the tree through the API waits until the choice is saved', async () => {
        const id = await addWaiting();
        const equipment_id = await addDevice({
          terminal_no: SECOND_TERMINAL,
          station_id: childOfA,
        });
        const parentNow = async () =>
          (await db.select().from(stations).where(eq(stations.id, childOfA)))[0]?.parent_id;
        const audit = await getMaxAuditId(db);
        const moves: Promise<ApiResult>[] = [];
        let isMoved = false;
        const childVersion = await versionOf(db, 'station', childOfA);
        try {
          const result = await raceWithChange(
            (tx) => holdDevice(equipment_id, tx),
            () => updateManual(id, { equipment_id }),
            async () => {
              const values = {
                name: 'Action A1',
                type: 'OPT',
                province: null,
                city: null,
                active: true,
                parent_id: stationB,
                base_version: childVersion,
              };
              const server = testApp.app.getHttpServer();
              const refused = await waitForRefusedTryLock(
                ADVISORY_LOCKS.M1_STATION_TREE,
                () => {
                  const move = sendJson(server, admin, 'put', `/stations/${childOfA}`, values);
                  moves.push(
                    move.finally(() => {
                      isMoved = true;
                    }),
                  );
                },
                () => isMoved,
              );
              expect([refused, await parentNow()]).toEqual(['refused', stationA]);
            },
          );
          expect(result).toEqual([true, '200']);
          const row = await rowOf(id);
          expect([row.version, row.manual_edited_by]).toEqual([2, coord.id]);
          expectSafe(row.manual_equipment_id === equipment_id, 'the choice must be saved');
          await expectAudits(audit, id, [['manual_equipment_id', null, String(equipment_id)]]);
          expect([answerOf((await Promise.all(moves))[0]!), await parentNow()]).toEqual([
            '200',
            stationB,
          ]);
        } finally {
          await Promise.allSettled(moves);
          await moveStation(childOfA, stationA);
        }
      });

      it('#250: the choice waits for a change of the tree, then uses the new scope', async () => {
        const id = await addWaiting();
        const equipment_id = await addDevice({
          terminal_no: SECOND_TERMINAL,
          station_id: childOfA,
        });
        const before = await capture();
        let isDone = false;
        const requests: Promise<ApiResult>[] = [];
        try {
          const hasWaited = await db.transaction(async (tx) => {
            await acquireAdvisoryXactLock(tx, ADVISORY_LOCKS.M1_STATION_TREE);
            await moveStation(childOfA, stationB, tx);
            const pid = await getBackendPid(tx);
            requests.push(
              updateManual(id, { equipment_id }).finally(() => {
                isDone = true;
              }),
            );
            return (await waitForBlockedByPid(db, pid, () => isDone)) !== null;
          });
          const [res] = await Promise.all(requests);
          expect([hasWaited, answerOf(res!)]).toEqual([true, INVALID]);
        } finally {
          await Promise.allSettled(requests);
          await moveStation(childOfA, stationA);
        }
        await expectNothingWritten(before);
      });

      it('the choice comes first: moving the device waits until it is saved', async () => {
        const id = await addWaiting();
        const equipment_id = await addDevice({ terminal_no: SECOND_TERMINAL });
        let isMoved = false;
        let hasWaited = false;
        const moves: Promise<void>[] = [];
        const detailInTx = query.detailInTx.bind(query);
        // The answer is read after the write, before the commit.
        vi.spyOn(query, 'detailInTx').mockImplementationOnce(async (mailId, scope, tx) => {
          const pid = await getBackendPid(tx);
          const move = async () => {
            await moveDevice(equipment_id, stationB);
            isMoved = true;
          };
          moves.push(move());
          hasWaited = (await waitForRowLockWaiter(db, pid, () => isMoved)) !== null;
          return detailInTx(mailId, scope, tx);
        });
        const res = await updateManual(id, { equipment_id });
        await Promise.all(moves);
        expect([hasWaited, isMoved, answerOf(res)]).toEqual([true, true, '200']);
        expect(emailOf(res)?.manual?.equipment?.id).toBe(equipment_id);
      });

      it.each([
        ['(a) the device moves', (tx: Db, deviceId: number) => moveDevice(deviceId, stationB, tx)],
        ['(b) the person loses the station', (tx: Db) => removeStations(tx)],
      ] as const)('T03-10 %s in another transaction', async (_name, change) => {
        const { id, deviceId } = await addMatched();
        const before = await capture();
        try {
          const { waiterResult } = await race(
            () =>
              db.transaction(async (tx) => {
                await acquireAdvisoryXactLock(tx, [
                  ADVISORY_LOCKS.M5_EMAIL_CUSTOMER_NS,
                  customerId,
                ]);
                await change(tx, deviceId);
              }),
            () => ignore(id),
          );
          expect(answerOf(waiterResult)).toBe('404 NOT_FOUND');
        } finally {
          await restoreStations();
        }
        await expectNothingWritten(before);
      });
    });
  });
});
