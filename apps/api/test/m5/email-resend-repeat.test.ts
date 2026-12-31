import 'reflect-metadata';
import { isDeepStrictEqual } from 'node:util';
import type { TestingModule } from '@nestjs/testing';
import { processBatch, TPBANK_TMS_CONFIG } from '@vpm/email-parser';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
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
import { EmailIngestService } from '../../src/modules/m5-tickets/email/email-ingest.service.js';
import { EmailProcessService } from '../../src/modules/m5-tickets/email/email-process.service.js';
import { EmailTemplateService } from '../../src/modules/m5-tickets/email/email-template.service.js';
import {
  emailMessages,
  emailTemplates,
  type EmailMessageRow,
} from '../../src/modules/m5-tickets/email/schema.js';
import { PROBLEM } from '../helpers/email-fixtures.js';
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
const MODEL = 'REPEAT_MODEL';
const ALONE = { repeat: false, same_problem: null };
const REPEATED = { repeat: true, same_problem: true };

const at = (time: string) => new Date(`2026-12-09T${time}:00+07:00`);

describe(
  'M5 repeat-24h negative boundary and TMS_KHONG_KHOP exclusion (#376)',
  { timeout: 30_000 },
  () => {
    let testDb: TestDb;
    let moduleRef: TestingModule;
    let ingest: EmailIngestService;
    let processor: EmailProcessService;
    let templates: EmailTemplateService;
    let customerId: number;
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
      templates = moduleRef.get(EmailTemplateService);
      customerId = (await insertTestCustomer(db, { name: 'Repeat Bank' })).id;
      stationId = (await insertTestStation(db, { name: 'Repeat Station' })).id;
      const [branch] = await db
        .insert(branches)
        .values({ customer_id: customerId, name: 'Repeat Branch' })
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
        sort: 904,
      });
    }, 30_000);

    afterAll(async () => {
      await moduleRef.close();
      await testDb.close();
    });

    beforeEach(async () => {
      const { db } = testDb;
      await db.delete(emailMessages);
      await db.delete(emailTemplates);
      await db.delete(equipment);
      await db.execute(sql`DELETE FROM test_job`);
      const created = await templates.create(SYSTEM, {
        customerId,
        code: 'repeat-tms',
        name: 'Repeat Template',
        definition: tmsTemplateDefinition([TMS_SENDER]),
      });
      await templates.setMode(SYSTEM, created.id, 'CHAY_THU');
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

    const addDevice = async () => {
      serial += 1;
      const [device] = await awaitSensitiveDb(
        'insert a device',
        testDb.db
          .insert(equipment)
          .values({
            serial_no: `REP-${serial}`,
            terminal_no: `0094${String(serial).padStart(4, '0')}`,
            equipment_type: MODEL,
            customer_id: customerId,
            branch_id: branchId,
            station_id: stationId,
            sla_level_id: slaLevelId,
            equipment_status: 'IN_USE',
          })
          .returning({ id: equipment.id, terminal_no: equipment.terminal_no }),
      );
      return { id: device!.id, terminal: device!.terminal_no! };
    };

    const addAndProcess = async (name: string, opts: TmsMailOptions = {}) => {
      const mail = tmsMailOf(`gm-rep-${name}`, opts);
      const result = await awaitSensitiveDb('ingest a mail', ingest.ingest(mail));
      expect(result.outcome).toBe('DA_LUU');
      await awaitSensitiveDb('process a mail', processor.process(result.emailId));
      return result.emailId;
    };

    const rowOf = async (id: number): Promise<EmailMessageRow> => {
      const [row] = await awaitSensitiveDb(
        'read email_message',
        testDb.db.select().from(emailMessages).where(eq(emailMessages.id, id)),
      );
      return row!;
    };

    it('T376-109 repeat_24h includes exact -24h and excludes -24h - 1s', async () => {
      const decoyDev = await addDevice();
      const decoyId = await addAndProcess('neg-decoy', {
        inc: '000000000400',
        terminal: decoyDev.terminal,
        start: '09-Dec-2026 10:00:00',
        receivedAt: at('10:00'),
      });
      const decoyBefore = await rowOf(decoyId);

      // Pair 1: exact -24h (second mail's fault_start_time is 24h00m00s earlier than first mail).
      const devExact = await addDevice();
      const exactFirst = await addAndProcess('neg-exact-1', {
        inc: '000000000401',
        terminal: devExact.terminal,
        start: '09-Dec-2026 10:00:00',
        problem: PROBLEM,
        receivedAt: at('10:00'),
      });
      const exactSecond = await addAndProcess('neg-exact-2', {
        inc: '000000000402',
        terminal: devExact.terminal,
        start: '08-Dec-2026 10:00:00',
        problem: PROBLEM,
        receivedAt: at('10:05'),
      });

      expect((await rowOf(exactFirst)).parsed?.repeat).toEqual(ALONE);
      expect((await rowOf(exactSecond)).parsed?.repeat).toEqual(REPEATED);

      // Pair 2: -24h - 1s (second mail's fault_start_time is 24h00m01s earlier than first mail).
      const devOver = await addDevice();
      const overFirst = await addAndProcess('neg-over-1', {
        inc: '000000000403',
        terminal: devOver.terminal,
        start: '09-Dec-2026 10:00:00',
        problem: PROBLEM,
        receivedAt: at('10:00'),
      });
      const overSecond = await addAndProcess('neg-over-2', {
        inc: '000000000404',
        terminal: devOver.terminal,
        start: '08-Dec-2026 09:59:59',
        problem: PROBLEM,
        receivedAt: at('10:05'),
      });

      expect((await rowOf(overFirst)).parsed?.repeat).toEqual(ALONE);
      expect((await rowOf(overSecond)).parsed?.repeat).toEqual(ALONE);

      expectSafe(
        isDeepStrictEqual(await rowOf(decoyId), decoyBefore),
        'T376-109: decoy device mail must stay unchanged',
      );
    });

    it('T376-110 TMS_KHONG_KHOP mails do not trigger repeat_24h, while a matched assignment does', async () => {
      const devUnmatched = await addDevice();
      const devMatched = await addDevice();

      // (a) Pipeline: standalone Close (TMS_KHONG_KHOP) followed 1 hour later by Assigned on the same device.
      const unmatchedStepId = await addAndProcess('unm-close', {
        inc: '000000000411',
        step: 'Close',
        terminal: devUnmatched.terminal,
        start: '09-Dec-2026 09:00:00',
        problem: PROBLEM,
        receivedAt: at('09:05'),
      });
      const unmatchedRow = await rowOf(unmatchedStepId);
      expect([unmatchedRow.state, unmatchedRow.lifecycle, unmatchedRow.head_email_id]).toEqual([
        'DA_PHAN_TICH',
        'TMS_KHONG_KHOP',
        null,
      ]);

      const afterUnmatchedId = await addAndProcess('unm-assigned', {
        inc: '000000000412',
        step: 'Assigned',
        terminal: devUnmatched.terminal,
        start: '09-Dec-2026 10:00:00',
        problem: PROBLEM,
        receivedAt: at('10:05'),
      });
      expect((await rowOf(afterUnmatchedId)).parsed?.repeat).toEqual(ALONE);

      // Even if the TMS_KHONG_KHOP row carries the device's equipment_id in DB, refreshRepeats must
      // still exclude it solely because its lifecycle is TMS_KHONG_KHOP.
      await awaitSensitiveDb(
        'update email_message equipment',
        testDb.db
          .update(emailMessages)
          .set({ equipment_id: devUnmatched.id })
          .where(eq(emailMessages.id, unmatchedStepId)),
      );
      await awaitSensitiveDb(
        'reprocess after equipment_id set',
        processor.process(afterUnmatchedId),
      );
      expect((await rowOf(afterUnmatchedId)).parsed?.repeat).toEqual(ALONE);

      // (b) Control in pipeline: same first mail as a matched Assigned (TAO_MOI) -> second mail gets repeat=true.
      const matchedFirstId = await addAndProcess('ctrl-first', {
        inc: '000000000413',
        step: 'Assigned',
        terminal: devMatched.terminal,
        start: '09-Dec-2026 09:00:00',
        problem: PROBLEM,
        receivedAt: at('09:05'),
      });
      const matchedSecondId = await addAndProcess('ctrl-second', {
        inc: '000000000414',
        step: 'Assigned',
        terminal: devMatched.terminal,
        start: '09-Dec-2026 10:00:00',
        problem: PROBLEM,
        receivedAt: at('10:05'),
      });
      expect((await rowOf(matchedFirstId)).parsed?.repeat).toEqual(ALONE);
      expect((await rowOf(matchedSecondId)).parsed?.repeat).toEqual(REPEATED);

      // (c) Parser batch layer: TMS_KHONG_KHOP vs TAO_MOI with identical ATM ID and timestamps.
      const batchCfg = { ...TPBANK_TMS_CONFIG, allowedSenders: [TMS_SENDER] };
      const rawUnmatched = await tmsMailOf('batch-unm-close', {
        inc: '000000000415',
        step: 'Close',
        terminal: devUnmatched.terminal,
        start: '09-Dec-2026 09:00:00',
        problem: PROBLEM,
        receivedAt: at('09:05'),
      }).fetchRaw();
      const rawNextUnmatched = await tmsMailOf('batch-unm-next', {
        inc: '000000000416',
        step: 'Assigned',
        terminal: devUnmatched.terminal,
        start: '09-Dec-2026 10:00:00',
        problem: PROBLEM,
        receivedAt: at('10:05'),
      }).fetchRaw();
      const batchUnmatched = await processBatch(
        [
          { file: '01-close.eml', raw: rawUnmatched },
          { file: '02-assigned.eml', raw: rawNextUnmatched },
        ],
        batchCfg,
      );
      expect(batchUnmatched[0]?.lifecycle).toBe('TMS_KHONG_KHOP');
      expect(batchUnmatched[1]?.lifecycle).toBe('TAO_MOI');
      expect(batchUnmatched[1]?.repeat).toEqual({ repeat: false, sameProblem: null });

      const rawMatched = await tmsMailOf('batch-ctrl-first', {
        inc: '000000000417',
        step: 'Assigned',
        terminal: devMatched.terminal,
        start: '09-Dec-2026 09:00:00',
        problem: PROBLEM,
        receivedAt: at('09:05'),
      }).fetchRaw();
      const rawNextMatched = await tmsMailOf('batch-ctrl-second', {
        inc: '000000000418',
        step: 'Assigned',
        terminal: devMatched.terminal,
        start: '09-Dec-2026 10:00:00',
        problem: PROBLEM,
        receivedAt: at('10:05'),
      }).fetchRaw();
      const batchMatched = await processBatch(
        [
          { file: '01-assigned.eml', raw: rawMatched },
          { file: '02-assigned.eml', raw: rawNextMatched },
        ],
        batchCfg,
      );
      expect(batchMatched[0]?.lifecycle).toBe('TAO_MOI');
      expect(batchMatched[1]?.lifecycle).toBe('TAO_MOI');
      expect(batchMatched[1]?.repeat).toEqual({ repeat: true, sameProblem: true });
    });
  },
);
