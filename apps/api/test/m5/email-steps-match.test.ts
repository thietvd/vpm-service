import 'reflect-metadata';
import { isDeepStrictEqual } from 'node:util';
import type { TestingModule } from '@nestjs/testing';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  testSender,
  TMS_SENDER,
  tmsTemplateDefinition,
} from '../../../../packages/shared/test/fixtures/email-template.js';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import type { AuditActor } from '../../src/common/request-context.js';
import { loadEnv } from '../../src/config/env.js';
import { catalogs } from '../../src/modules/m1-platform/schema.js';
import { branches } from '../../src/modules/m2-customers/schema.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { slaLevels } from '../../src/modules/m4-sla-config/schema.js';
import { EmailChainService } from '../../src/modules/m5-tickets/email/email-chain.service.js';
import { EmailIngestService } from '../../src/modules/m5-tickets/email/email-ingest.service.js';
import { EmailProcessService } from '../../src/modules/m5-tickets/email/email-process.service.js';
import { EmailTemplateService } from '../../src/modules/m5-tickets/email/email-template.service.js';
import {
  emailMessages,
  emailTemplates,
  type EmailMessageRow,
} from '../../src/modules/m5-tickets/email/schema.js';
import { RENAMED_TERMINAL, SECOND_TERMINAL, TERMINAL } from '../helpers/email-fixtures.js';
import { unexpectedLogLines } from '../helpers/email-log.js';
import {
  createEmailModule,
  MemoryEmlStore,
  MemoryQueue,
  tmsMailOf,
  type TmsMailOptions,
} from '../helpers/email-pipeline.js';
import { insertTestCustomer, insertTestStation } from '../helpers/rbac.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';

const SYSTEM: AuditActor = { userId: null, source: 'SYSTEM' };
const MODEL = 'STEPS_MATCH_MODEL';
const UNKNOWN_TERMINAL = '00999999';
const INC_A = '000000000101';
const INC_B = '000000000102';
const INC_C = '000000000103';
const INC_D = '000000000104';

const at = (time: string) => new Date(`2026-12-09T${time}:00+07:00`);

describe('M5 TMS step matching and late assignment (#376)', { timeout: 30_000 }, () => {
  let testDb: TestDb;
  let moduleRef: TestingModule;
  let ingest: EmailIngestService;
  let processor: EmailProcessService;
  let chain: EmailChainService;
  let templates: EmailTemplateService;
  let customerA: number;
  let customerB: number;
  let stationId: number;
  let branchId: number;
  let slaLevelId: number;
  let store: MemoryEmlStore;
  let queue: MemoryQueue;
  let logged: string;
  let serial = 0;

  beforeAll(async () => {
    testDb = await createTestDb();
    const { db } = testDb;
    moduleRef = await createEmailModule(
      db,
      loadEnv({ NODE_ENV: 'test' }),
      {
        store: () => store,
        queue: () => queue,
      },
      testDb.owner,
    );
    ingest = moduleRef.get(EmailIngestService);
    processor = moduleRef.get(EmailProcessService);
    chain = moduleRef.get(EmailChainService);
    templates = moduleRef.get(EmailTemplateService);
    customerA = (await insertTestCustomer(db, { name: 'Steps Bank A' })).id;
    customerB = (await insertTestCustomer(db, { name: 'Steps Bank B' })).id;
    stationId = (await insertTestStation(db, { name: 'Steps Station' })).id;
    const [branch] = await db
      .insert(branches)
      .values({ customer_id: customerA, name: 'Steps Branch A' })
      .returning({ id: branches.id });
    branchId = branch!.id;
    const [level] = await db.select({ id: slaLevels.id }).from(slaLevels).limit(1);
    slaLevelId = level!.id;
    await db.insert(catalogs).values({
      group: 'EQUIPMENT_TYPE',
      code: MODEL,
      parent_code: 'VTM',
      label_vi: 'Model',
      label_en: 'Model',
      sort: 901,
    });
  }, 30_000);

  afterAll(async () => {
    await moduleRef.close();
    await testDb.close();
  });

  const createTemplate = async (code: string, sender: string, customer: number) => {
    const created = await templates.create(SYSTEM, {
      customerId: customer,
      code,
      name: `Template ${code}`,
      definition: tmsTemplateDefinition([sender]),
    });
    return templates.setMode(SYSTEM, created.id, 'CHAY_THU');
  };

  beforeEach(async () => {
    const { db } = testDb;
    await db.delete(emailMessages);
    await db.delete(emailTemplates);
    await db.delete(equipment);
    await db.execute(sql`DELETE FROM test_job`);
    await createTemplate('tms-a', TMS_SENDER, customerA);
    store = new MemoryEmlStore();
    queue = new MemoryQueue(db);
    logged = '';
    for (const stream of [process.stdout, process.stderr]) {
      vi.spyOn(stream, 'write').mockImplementation((chunk) => {
        logged += String(chunk);
        return true;
      });
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    expectSafe(unexpectedLogLines(logged) === 0, 'the log may hold only ids and codes');
  });

  const addDevice = async (values: Partial<typeof equipment.$inferInsert> = {}) => {
    serial += 1;
    const [device] = await awaitSensitiveDb(
      'insert a device',
      testDb.db
        .insert(equipment)
        .values({
          serial_no: `STEP-${serial}`,
          terminal_no: TERMINAL,
          equipment_type: MODEL,
          customer_id: customerA,
          branch_id: branchId,
          station_id: stationId,
          sla_level_id: slaLevelId,
          equipment_status: 'IN_USE',
          ...values,
        })
        .returning({ id: equipment.id }),
    );
    return device!.id;
  };

  const add = async (name: string, opts: TmsMailOptions = {}) => {
    const mail = tmsMailOf(`gm-step-${name}`, opts);
    const result = await awaitSensitiveDb('ingest a mail', ingest.ingest(mail));
    expect(result.outcome).toBe('DA_LUU');
    return result.emailId;
  };

  const processMail = (id: number) => awaitSensitiveDb('process a mail', processor.process(id));

  const addAndProcess = async (name: string, opts: TmsMailOptions = {}) => {
    const id = await add(name, opts);
    await processMail(id);
    return id;
  };

  const rowOf = async (id: number): Promise<EmailMessageRow> => {
    const [row] = await awaitSensitiveDb(
      'read email_message',
      testDb.db.select().from(emailMessages).where(eq(emailMessages.id, id)),
    );
    return row!;
  };

  const resultOf = async (id: number) => {
    const row = await rowOf(id);
    return [row.state, row.reason, row.lifecycle, row.head_email_id];
  };

  it('T376-91 Arrived, Pending Arrival and Close skip matchDevice, never queue on missing device, and follow reference_no after terminal rename', async () => {
    // Decoy mail on an unrelated incident must stay untouched throughout.
    const decoyId = await addAndProcess('decoy', {
      inc: INC_D,
      step: 'Close',
      terminal: UNKNOWN_TERMINAL,
      receivedAt: at('08:00'),
    });
    const decoyBefore = await rowOf(decoyId);

    const matchSpy = vi.spyOn(chain, 'matchDevice');

    // (a) Standalone steps with no matching device -> DA_PHAN_TICH / TMS_KHONG_KHOP, 0 matchDevice calls.
    const standaloneArrived = await addAndProcess('alone-arrived', {
      inc: INC_A,
      step: 'Arrived',
      terminal: UNKNOWN_TERMINAL,
      receivedAt: at('09:00'),
    });
    const standalonePending = await addAndProcess('alone-pending', {
      inc: INC_A,
      step: 'Pending Arrival',
      terminal: UNKNOWN_TERMINAL,
      receivedAt: at('09:05'),
    });
    const standaloneClose = await addAndProcess('alone-close', {
      inc: INC_A,
      step: 'Close',
      terminal: UNKNOWN_TERMINAL,
      receivedAt: at('09:10'),
    });
    expect(matchSpy).toHaveBeenCalledTimes(0);
    for (const id of [standaloneArrived, standalonePending, standaloneClose]) {
      expect(await resultOf(id)).toEqual(['DA_PHAN_TICH', null, 'TMS_KHONG_KHOP', null]);
      const row = await rowOf(id);
      expect(row.equipment_id).toBe(null);
      expect(row.parsed?.match).toBe(null);
    }

    // (b) Waiting head Assigned (no device) -> proves spy counts Assigned (1 call);
    // subsequent Arrived and Pending Arrival enter GAN_CHO in DA_PHAN_TICH with 0 extra matchDevice calls.
    const waitingHead = await addAndProcess('wait-head', {
      inc: INC_B,
      step: 'Assigned',
      terminal: UNKNOWN_TERMINAL,
      receivedAt: at('10:00'),
    });
    expect(matchSpy).toHaveBeenCalledTimes(1);
    expect(await resultOf(waitingHead)).toEqual([
      'HANG_DOI_TAY',
      'KHONG_TIM_THAY_THIET_BI',
      'TAO_MOI',
      waitingHead,
    ]);

    const waitingArrived = await addAndProcess('wait-arrived', {
      inc: INC_B,
      step: 'Arrived',
      terminal: UNKNOWN_TERMINAL,
      receivedAt: at('10:05'),
    });
    const waitingPending = await addAndProcess('wait-pending', {
      inc: INC_B,
      step: 'Pending Arrival',
      terminal: UNKNOWN_TERMINAL,
      receivedAt: at('10:10'),
    });
    // Wait-chain replay retries only the blocked head assignment (once per subsequent mail in the chain),
    // never the Arrived or Pending Arrival step itself.
    const stepCallsAfterWait = matchSpy.mock.calls.filter(
      ([, , parsed]) => parsed.step !== 'Assigned',
    );
    expect(stepCallsAfterWait).toHaveLength(0);
    expect(await resultOf(waitingArrived)).toEqual(['DA_PHAN_TICH', null, 'GAN_CHO', waitingHead]);
    expect(await resultOf(waitingPending)).toEqual(['DA_PHAN_TICH', null, 'GAN_CHO', waitingHead]);
    expect((await rowOf(waitingArrived)).parsed?.match).toBe(null);
    expect((await rowOf(waitingPending)).parsed?.match).toBe(null);

    // (c) Matched Assigned on TERMINAL, then device is renamed to RENAMED_TERMINAL in catalogue;
    // Arrived, Pending Arrival and Close still attach by reference_no and do not call matchDevice.
    const deviceId = await addDevice({ terminal_no: TERMINAL });
    const matchedHead = await addAndProcess('matched-head', {
      inc: INC_C,
      step: 'Assigned',
      terminal: TERMINAL,
      receivedAt: at('11:00'),
    });
    expect(await resultOf(matchedHead)).toEqual(['DA_PHAN_TICH', null, 'TAO_MOI', matchedHead]);
    expect((await rowOf(matchedHead)).equipment_id).toBe(deviceId);

    const callsBeforeRenameSteps = matchSpy.mock.calls.length;
    await testDb.db
      .update(equipment)
      .set({ terminal_no: RENAMED_TERMINAL })
      .where(eq(equipment.id, deviceId));

    const renamedArrived = await addAndProcess('renamed-arrived', {
      inc: INC_C,
      step: 'Arrived',
      terminal: TERMINAL,
      receivedAt: at('11:05'),
    });
    const renamedPending = await addAndProcess('renamed-pending', {
      inc: INC_C,
      step: 'Pending Arrival',
      terminal: TERMINAL,
      receivedAt: at('11:10'),
    });
    const renamedClose = await addAndProcess('renamed-close', {
      inc: INC_C,
      step: 'Close',
      terminal: TERMINAL,
      receivedAt: at('11:15'),
    });

    expect(matchSpy).toHaveBeenCalledTimes(callsBeforeRenameSteps);
    expect(await resultOf(renamedArrived)).toEqual([
      'DA_PHAN_TICH',
      null,
      'TMS_ARRIVED',
      matchedHead,
    ]);
    expect(await resultOf(renamedPending)).toEqual([
      'DA_PHAN_TICH',
      null,
      'TMS_PENDING_ARRIVAL',
      matchedHead,
    ]);
    expect(await resultOf(renamedClose)).toEqual(['DA_PHAN_TICH', null, 'DONG_TMS', matchedHead]);
    for (const id of [renamedArrived, renamedPending, renamedClose]) {
      expect((await rowOf(id)).parsed?.match).toBe(null);
    }

    expectSafe(
      isDeepStrictEqual(await rowOf(decoyId), decoyBefore),
      'T376-91: the unrelated decoy mail must stay unchanged',
    );
  });

  it('T376-92 Arrived, Pending Arrival and Close look up chains by (customer_id, reference_no) across two customers with the same incident code', async () => {
    const senderB = testSender('steps-customer-b');
    await createTemplate('tms-b', senderB, customerB);
    await addDevice({ customer_id: customerA, terminal_no: TERMINAL });
    await addDevice({ customer_id: customerB, branch_id: null, terminal_no: SECOND_TERMINAL });

    // Customer A has two incidents: decoy INC_B (earlier) and INC_A.
    const decoyA = await addAndProcess('a-decoy', {
      inc: INC_B,
      step: 'Assigned',
      terminal: TERMINAL,
      receivedAt: at('08:00'),
    });
    const headA = await addAndProcess('a-head', {
      inc: INC_A,
      step: 'Assigned',
      terminal: TERMINAL,
      receivedAt: at('09:00'),
    });
    const decoyABefore = await rowOf(decoyA);
    const headABefore = await rowOf(headA);

    // Customer B has NO assignment for INC_A yet: its three steps with the same INC_A must NOT attach to customer A.
    const bUnmatchedArrived = await addAndProcess('b-unmatched-arrived', {
      from: senderB,
      inc: INC_A,
      step: 'Arrived',
      terminal: SECOND_TERMINAL,
      receivedAt: at('09:10'),
    });
    const bUnmatchedPending = await addAndProcess('b-unmatched-pending', {
      from: senderB,
      inc: INC_A,
      step: 'Pending Arrival',
      terminal: SECOND_TERMINAL,
      receivedAt: at('09:15'),
    });
    const bUnmatchedClose = await addAndProcess('b-unmatched-close', {
      from: senderB,
      inc: INC_A,
      step: 'Close',
      terminal: SECOND_TERMINAL,
      receivedAt: at('09:20'),
    });

    for (const id of [bUnmatchedArrived, bUnmatchedPending, bUnmatchedClose]) {
      expect(await resultOf(id)).toEqual(['DA_PHAN_TICH', null, 'TMS_KHONG_KHOP', null]);
    }
    expectSafe(
      isDeepStrictEqual(await rowOf(headA), headABefore),
      'T376-92: customer A head must not change when customer B receives steps',
    );
    expectSafe(
      isDeepStrictEqual(await rowOf(decoyA), decoyABefore),
      'T376-92: customer A decoy incident must not change',
    );

    // Customer A receives its own three steps for INC_A -> must attach to headA (not decoyA).
    const aArrived = await addAndProcess('a-arrived', {
      inc: INC_A,
      step: 'Arrived',
      terminal: TERMINAL,
      receivedAt: at('10:00'),
    });
    const aPending = await addAndProcess('a-pending', {
      inc: INC_A,
      step: 'Pending Arrival',
      terminal: TERMINAL,
      receivedAt: at('10:05'),
    });
    const aClose = await addAndProcess('a-close', {
      inc: INC_A,
      step: 'Close',
      terminal: TERMINAL,
      receivedAt: at('10:10'),
    });

    expect(await resultOf(aArrived)).toEqual(['DA_PHAN_TICH', null, 'TMS_ARRIVED', headA]);
    expect(await resultOf(aPending)).toEqual(['DA_PHAN_TICH', null, 'TMS_PENDING_ARRIVAL', headA]);
    expect(await resultOf(aClose)).toEqual(['DA_PHAN_TICH', null, 'DONG_TMS', headA]);

    // Customer B now gets its own assignment for INC_A (earlier than its steps) AND steps for an unrelated INC_C.
    const headB = await addAndProcess('b-head', {
      from: senderB,
      inc: INC_A,
      step: 'Assigned',
      terminal: SECOND_TERMINAL,
      receivedAt: at('09:05'),
    });
    expect(await resultOf(headB)).toEqual(['DA_PHAN_TICH', null, 'TAO_MOI', headB]);
    expect(await resultOf(bUnmatchedArrived)).toEqual(['DA_PHAN_TICH', null, 'TMS_ARRIVED', headB]);
    expect(await resultOf(bUnmatchedPending)).toEqual([
      'DA_PHAN_TICH',
      null,
      'TMS_PENDING_ARRIVAL',
      headB,
    ]);
    expect(await resultOf(bUnmatchedClose)).toEqual(['DA_PHAN_TICH', null, 'DONG_TMS', headB]);

    // Customer B steps on INC_C (no assignment for INC_C) must stay unmatched even though customer B has headB on INC_A.
    const bOtherArrived = await addAndProcess('b-other-arrived', {
      from: senderB,
      inc: INC_C,
      step: 'Arrived',
      terminal: SECOND_TERMINAL,
      receivedAt: at('10:20'),
    });
    const bOtherPending = await addAndProcess('b-other-pending', {
      from: senderB,
      inc: INC_C,
      step: 'Pending Arrival',
      terminal: SECOND_TERMINAL,
      receivedAt: at('10:25'),
    });
    const bOtherClose = await addAndProcess('b-other-close', {
      from: senderB,
      inc: INC_C,
      step: 'Close',
      terminal: SECOND_TERMINAL,
      receivedAt: at('10:30'),
    });
    for (const id of [bOtherArrived, bOtherPending, bOtherClose]) {
      expect(await resultOf(id)).toEqual(['DA_PHAN_TICH', null, 'TMS_KHONG_KHOP', null]);
    }

    // Customer A's chain and decoy must remain completely untouched.
    expectSafe(
      isDeepStrictEqual(await rowOf(headA), headABefore),
      'T376-92: customer A head must stay intact',
    );
    expectSafe(
      isDeepStrictEqual(await rowOf(decoyA), decoyABefore),
      'T376-92: customer A decoy incident must stay intact',
    );
    expect(await resultOf(aArrived)).toEqual(['DA_PHAN_TICH', null, 'TMS_ARRIVED', headA]);
    expect(await resultOf(aPending)).toEqual(['DA_PHAN_TICH', null, 'TMS_PENDING_ARRIVAL', headA]);
    expect(await resultOf(aClose)).toEqual(['DA_PHAN_TICH', null, 'DONG_TMS', headA]);
  });

  it('T376-99 late assignment re-links earlier Arrived and Pending Arrival steps without touching steps of another incident', async () => {
    await addDevice({ terminal_no: TERMINAL });

    // Decoy incident INC_B with standalone Arrived and Pending Arrival (never assigned).
    const decoyArrived = await addAndProcess('late-decoy-arrived', {
      inc: INC_B,
      step: 'Arrived',
      receivedAt: at('09:00'),
    });
    const decoyPending = await addAndProcess('late-decoy-pending', {
      inc: INC_B,
      step: 'Pending Arrival',
      receivedAt: at('09:05'),
    });
    expect(await resultOf(decoyArrived)).toEqual(['DA_PHAN_TICH', null, 'TMS_KHONG_KHOP', null]);
    expect(await resultOf(decoyPending)).toEqual(['DA_PHAN_TICH', null, 'TMS_KHONG_KHOP', null]);
    const decoyArrivedBefore = await rowOf(decoyArrived);
    const decoyPendingBefore = await rowOf(decoyPending);

    // Case 1 (INC_A): Arrived & Pending Arrival received BEFORE Assigned, processed first.
    const earlyArrived = await addAndProcess('early-arrived', {
      inc: INC_A,
      step: 'Arrived',
      receivedAt: at('09:10'),
    });
    const earlyPending = await addAndProcess('early-pending', {
      inc: INC_A,
      step: 'Pending Arrival',
      receivedAt: at('09:15'),
    });
    expect(await resultOf(earlyArrived)).toEqual(['DA_PHAN_TICH', null, 'TMS_KHONG_KHOP', null]);
    expect(await resultOf(earlyPending)).toEqual(['DA_PHAN_TICH', null, 'TMS_KHONG_KHOP', null]);

    const lateAssignedA = await addAndProcess('late-assigned-a', {
      inc: INC_A,
      step: 'Assigned',
      receivedAt: at('10:00'),
    });
    expect(await resultOf(lateAssignedA)).toEqual(['DA_PHAN_TICH', null, 'TAO_MOI', lateAssignedA]);
    expect(await resultOf(earlyArrived)).toEqual([
      'DA_PHAN_TICH',
      null,
      'TMS_KHONG_KHOP',
      lateAssignedA,
    ]);
    expect(await resultOf(earlyPending)).toEqual([
      'DA_PHAN_TICH',
      null,
      'TMS_KHONG_KHOP',
      lateAssignedA,
    ]);

    // Case 2 (INC_C): Arrived & Pending Arrival received AFTER Assigned, but processed BEFORE Assigned.
    const outOfOrderArrived = await addAndProcess('ooo-arrived', {
      inc: INC_C,
      step: 'Arrived',
      receivedAt: at('11:00'),
    });
    const outOfOrderPending = await addAndProcess('ooo-pending', {
      inc: INC_C,
      step: 'Pending Arrival',
      receivedAt: at('11:05'),
    });
    expect(await resultOf(outOfOrderArrived)).toEqual([
      'DA_PHAN_TICH',
      null,
      'TMS_KHONG_KHOP',
      null,
    ]);
    expect(await resultOf(outOfOrderPending)).toEqual([
      'DA_PHAN_TICH',
      null,
      'TMS_KHONG_KHOP',
      null,
    ]);

    const assignedC = await addAndProcess('assigned-c', {
      inc: INC_C,
      step: 'Assigned',
      receivedAt: at('10:30'),
    });
    expect(await resultOf(assignedC)).toEqual(['DA_PHAN_TICH', null, 'TAO_MOI', assignedC]);
    expect(await resultOf(outOfOrderArrived)).toEqual([
      'DA_PHAN_TICH',
      null,
      'TMS_ARRIVED',
      assignedC,
    ]);
    expect(await resultOf(outOfOrderPending)).toEqual([
      'DA_PHAN_TICH',
      null,
      'TMS_PENDING_ARRIVAL',
      assignedC,
    ]);

    // Decoy incident steps must remain completely unchanged.
    expectSafe(
      isDeepStrictEqual(await rowOf(decoyArrived), decoyArrivedBefore),
      'T376-99: decoy Arrived step of another incident must not change',
    );
    expectSafe(
      isDeepStrictEqual(await rowOf(decoyPending), decoyPendingBefore),
      'T376-99: decoy Pending Arrival step of another incident must not change',
    );
  });
});
