import 'reflect-metadata';
import { isDeepStrictEqual } from 'node:util';
import type { TestingModule } from '@nestjs/testing';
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
import { branches, contacts } from '../../src/modules/m2-customers/schema.js';
import { equipment, equipmentContacts } from '../../src/modules/m3-equipment/schema.js';
import { slaLevels } from '../../src/modules/m4-sla-config/schema.js';
import { EmailIngestService } from '../../src/modules/m5-tickets/email/email-ingest.service.js';
import { EmailProcessService } from '../../src/modules/m5-tickets/email/email-process.service.js';
import { EmailTemplateService } from '../../src/modules/m5-tickets/email/email-template.service.js';
import {
  emailMessages,
  emailTemplates,
  type EmailMessageRow,
} from '../../src/modules/m5-tickets/email/schema.js';
import { CONTACT_LINES, MAIL_ADDRESS, MAIL_CONTACT } from '../helpers/email-fixtures.js';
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
const VTM_MODEL = 'ENRICH_VTM_MODEL';
const CRS_MODEL = 'ENRICH_CRS_MODEL';
const CDM_MODEL = 'ENRICH_CDM_MODEL';

function cdmMailBody(opts: {
  terminal: string;
  inc: string;
  problem: string;
  tower: string;
}): string[] {
  const cells: [string, string][] = [
    ['ATM ID', opts.terminal],
    ['ATM NAME', 'CDM HN CHI NHANH 01'],
    ['Reference number', `INC${opts.inc}`],
    ['Problem', opts.problem],
    ['Tower', opts.tower],
    ['Start Date', '09-Dec-2026 09:00:00'],
    ['Address', MAIL_ADDRESS],
    ['Contact', CONTACT_LINES.person.join('<br>')],
    ['Step', 'Assigned'],
  ];
  const row = (tag: string, values: string[]) =>
    `<tr>${values.map((value) => `<${tag}>${value}</${tag}>`).join('')}</tr>`;
  const html = [
    '<p>Dear all</p><table>',
    row(
      'th',
      cells.map(([name]) => name),
    ),
    row(
      'td',
      cells.map(([, value]) => value),
    ),
    '</table>',
  ].join('');
  return ['Content-Type: text/html; charset=utf-8', '', html];
}

/** Made-up directory people; kept far from assertions so failures never print phone numbers. */
const DIR_ALL_THREE = {
  name: 'Mobile First Person',
  mobile_phone: '0900000011',
  office_phone: '0900000012',
  home_phone: '0900000013',
};
const DIR_MOBILE_HOME = {
  name: 'Mobile Home Person',
  mobile_phone: '0900000014',
  office_phone: null,
  home_phone: '0900000015',
};
const DIR_DECOY = {
  name: 'Decoy Directory Person',
  mobile_phone: '0900000016',
  office_phone: '0900000017',
  home_phone: '0900000018',
};
const EXPECTED_ALL_THREE = {
  source: 'DANH_BA',
  name: DIR_ALL_THREE.name,
  phone: DIR_ALL_THREE.mobile_phone,
};
const EXPECTED_MOBILE_HOME = {
  source: 'DANH_BA',
  name: DIR_MOBILE_HOME.name,
  phone: DIR_MOBILE_HOME.mobile_phone,
};

describe(
  'M5 enrichment fields, directory priority and warning flags (#376)',
  { timeout: 30_000 },
  () => {
    let testDb: TestDb;
    let moduleRef: TestingModule;
    let ingest: EmailIngestService;
    let processor: EmailProcessService;
    let templates: EmailTemplateService;
    let customerId: number;
    let stationDnId: number;
    let stationHnId: number;
    let branchId: number;
    let otherBranchId: number;
    let slaLevelId: number;
    let otherSlaLevelId: number;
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

      // Separate sequence ranges so station_id, branch_id, sla_level_id, equipment_id and email.id
      // are guaranteed pairwise distinct.
      await testDb.owner!.db.execute(
        sql`SELECT setval(pg_get_serial_sequence('station', 'id'), 1100)`,
      );
      await testDb.owner!.db.execute(
        sql`SELECT setval(pg_get_serial_sequence('branch', 'id'), 2200)`,
      );
      await testDb.owner!.db.execute(
        sql`SELECT setval(pg_get_serial_sequence('sla_level', 'id'), 3300)`,
      );
      await testDb.owner!.db.execute(
        sql`SELECT setval(pg_get_serial_sequence('equipment', 'id'), 4400)`,
      );
      await testDb.owner!.db.execute(
        sql`SELECT setval(pg_get_serial_sequence('email_message', 'id'), 5500)`,
      );

      customerId = (await insertTestCustomer(db, { name: 'Enrich Bank' })).id;
      stationDnId = (await insertTestStation(db, { name: 'DN' })).id;
      stationHnId = (await insertTestStation(db, { name: 'HN' })).id;
      const [b1] = await db
        .insert(branches)
        .values({ customer_id: customerId, name: 'Enrich Branch 1' })
        .returning({ id: branches.id });
      const [b2] = await db
        .insert(branches)
        .values({ customer_id: customerId, name: 'Enrich Branch 2' })
        .returning({ id: branches.id });
      branchId = b1!.id;
      otherBranchId = b2!.id;

      const [s1] = await db
        .insert(slaLevels)
        .values({ name: 'Enrich SLA 1' })
        .returning({ id: slaLevels.id });
      const [s2] = await db
        .insert(slaLevels)
        .values({ name: 'Enrich SLA 2' })
        .returning({ id: slaLevels.id });
      slaLevelId = s1!.id;
      otherSlaLevelId = s2!.id;

      await db.insert(catalogs).values([
        {
          group: 'EQUIPMENT_TYPE',
          code: VTM_MODEL,
          parent_code: 'VTM',
          label_vi: 'VTM Model',
          label_en: 'VTM Model',
          sort: 902,
        },
        {
          group: 'EQUIPMENT_TYPE',
          code: CRS_MODEL,
          parent_code: 'CRS',
          label_vi: 'CRS Model',
          label_en: 'CRS Model',
          sort: 903,
        },
        {
          group: 'EQUIPMENT_TYPE',
          code: CDM_MODEL,
          parent_code: 'CDM',
          label_vi: 'CDM Model',
          label_en: 'CDM Model',
          sort: 904,
        },
      ]);
    }, 30_000);

    afterAll(async () => {
      await moduleRef.close();
      await testDb.close();
    });

    beforeEach(async () => {
      const { db } = testDb;
      await db.delete(emailMessages);
      await db.delete(emailTemplates);
      await db.delete(equipmentContacts);
      await db.delete(contacts);
      await db.delete(equipment);
      await db.execute(sql`DELETE FROM test_job`);
      const created = await templates.create(SYSTEM, {
        customerId,
        code: 'enrich-tms',
        name: 'Enrich Template',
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

    const addDevice = async (values: Partial<typeof equipment.$inferInsert> = {}) => {
      serial += 1;
      const [device] = await awaitSensitiveDb(
        'insert a device',
        testDb.db
          .insert(equipment)
          .values({
            serial_no: `ENRICH-${serial}`,
            terminal_no: `0093${String(serial).padStart(4, '0')}`,
            equipment_type: VTM_MODEL,
            customer_id: customerId,
            branch_id: branchId,
            station_id: stationDnId,
            sla_level_id: slaLevelId,
            equipment_status: 'IN_USE',
            ...values,
          })
          .returning({ id: equipment.id, terminal_no: equipment.terminal_no }),
      );
      return { id: device!.id, terminal: device!.terminal_no! };
    };

    const addAndProcess = async (name: string, opts: TmsMailOptions = {}) => {
      const mail = tmsMailOf(`gm-enrich-${name}`, opts);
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

    const attachContact = async (
      deviceId: number,
      person: {
        name: string;
        mobile_phone: string;
        office_phone?: string | null;
        home_phone?: string | null;
      },
    ) => {
      const [row] = await awaitSensitiveDb(
        'insert a contact',
        testDb.db
          .insert(contacts)
          .values({ customer_id: customerId, gender: 'MALE', ...person })
          .returning({ id: contacts.id }),
      );
      await awaitSensitiveDb(
        'link equipment_contact',
        testDb.db.insert(equipmentContacts).values({
          equipment_id: deviceId,
          contact_id: row!.id,
        }),
      );
      return row!.id;
    };

    it('T376-93 parsed.enrich keeps four pairwise distinct ids from equipment and distinct from the mail id', async () => {
      // Decoy device with different station, branch and SLA level.
      const decoyDevice = await addDevice({
        station_id: stationHnId,
        branch_id: otherBranchId,
        sla_level_id: otherSlaLevelId,
      });
      const decoyMailId = await addAndProcess('distinct-decoy', {
        inc: '000000000201',
        terminal: decoyDevice.terminal,
      });
      const decoyBefore = await rowOf(decoyMailId);

      const device = await addDevice({
        station_id: stationDnId,
        branch_id: branchId,
        sla_level_id: slaLevelId,
        equipment_type: VTM_MODEL,
      });
      const mailId = await addAndProcess('distinct-main', {
        inc: '000000000202',
        terminal: device.terminal,
      });

      const distinctIds = [device.id, stationDnId, branchId, slaLevelId, mailId];
      expect(new Set(distinctIds).size).toBe(5);

      const row = await rowOf(mailId);
      expect([row.state, row.reason, row.lifecycle, row.equipment_id]).toEqual([
        'DA_PHAN_TICH',
        null,
        'TAO_MOI',
        device.id,
      ]);
      const { contact, ...enrich } = row.parsed!.enrich!;
      expect(enrich).toEqual({
        equipment_id: device.id,
        station_id: stationDnId,
        branch_id: branchId,
        equipment_type: VTM_MODEL,
        equipment_line: 'VTM',
        sla_level_id: slaLevelId,
      });
      expectSafe(
        isDeepStrictEqual(contact, MAIL_CONTACT),
        'T376-93: contact must come from the mail',
      );
      expectSafe(
        isDeepStrictEqual(await rowOf(decoyMailId), decoyBefore),
        'T376-93: decoy mail must stay unchanged',
      );
    });

    it('T376-94 when ATM NAME conflicts with the catalogue, station, equipment_type and equipment_line follow the catalogue', async () => {
      // Decoy device matching ATM NAME ("VTM HN") must not be confused with target device.
      const hnVtmDevice = await addDevice({
        station_id: stationHnId,
        equipment_type: VTM_MODEL,
      });
      const decoyMailId = await addAndProcess('conflict-decoy', {
        inc: '000000000211',
        terminal: hnVtmDevice.terminal,
      });
      const decoyBefore = await rowOf(decoyMailId);

      // Target device is a CRS at station DN, whereas the email's ATM NAME cell says "VTM HN".
      const dnCrsDevice = await addDevice({
        station_id: stationDnId,
        equipment_type: CRS_MODEL,
      });
      const mailId = await addAndProcess('conflict-main', {
        inc: '000000000212',
        terminal: dnCrsDevice.terminal,
      });

      const row = await rowOf(mailId);
      expect([row.state, row.reason, row.lifecycle, row.equipment_id]).toEqual([
        'DA_PHAN_TICH',
        null,
        'TAO_MOI',
        dnCrsDevice.id,
      ]);
      // Confirm the email really carried the conflicting ATM NAME.
      expect(row.parsed?.atm_name).toEqual({ machine_type: 'VTM', location_tag: 'HN' });
      // Catalogue wins for station_id, equipment_type and equipment_line.
      expect(row.parsed?.enrich?.station_id).toBe(stationDnId);
      expect(row.parsed?.enrich?.station_id).not.toBe(stationHnId);
      expect(row.parsed?.enrich?.equipment_type).toBe(CRS_MODEL);
      expect(row.parsed?.enrich?.equipment_line).toBe('CRS');

      expectSafe(
        isDeepStrictEqual(await rowOf(decoyMailId), decoyBefore),
        'T376-94: decoy mail must stay unchanged',
      );
    });

    it('T376-95 directory fallback picks mobile_phone before office_phone and home_phone for the same contact', async () => {
      const devAllThree = await addDevice();
      await attachContact(devAllThree.id, DIR_ALL_THREE);
      await attachContact(devAllThree.id, DIR_DECOY);

      const devMobileHome = await addDevice();
      await attachContact(devMobileHome.id, DIR_MOBILE_HOME);
      await attachContact(devMobileHome.id, DIR_DECOY);

      const idAllThree = await addAndProcess('dir-all-three', {
        inc: '000000000221',
        terminal: devAllThree.terminal,
        contacts: CONTACT_LINES.none,
      });
      const idMobileHome = await addAndProcess('dir-mobile-home', {
        inc: '000000000222',
        terminal: devMobileHome.terminal,
        contacts: CONTACT_LINES.none,
      });

      const rowAllThree = await rowOf(idAllThree);
      const rowMobileHome = await rowOf(idMobileHome);

      expect(rowAllThree.state).toBe('DA_PHAN_TICH');
      expect(rowAllThree.parsed?.warning_flags).toEqual([]);
      expectSafe(
        isDeepStrictEqual(rowAllThree.parsed?.enrich?.contact, EXPECTED_ALL_THREE),
        'T376-95: mobile_phone must take priority over office_phone and home_phone',
      );

      expect(rowMobileHome.state).toBe('DA_PHAN_TICH');
      expect(rowMobileHome.parsed?.warning_flags).toEqual([]);
      expectSafe(
        isDeepStrictEqual(rowMobileHome.parsed?.enrich?.contact, EXPECTED_MOBILE_HOME),
        'T376-95: mobile_phone must take priority over home_phone when office_phone is null',
      );
    });

    it('T376-96b EmailProcessService infers tower via tower_v1 for CDM devices when Tower is empty and keeps explicit Tower un-inferred', async () => {
      const cdmDevice = await addDevice({
        equipment_type: CDM_MODEL,
        station_id: stationHnId,
      });

      const cases = [
        {
          name: 'cdm-infer-right',
          inc: '000000000241',
          problem: 'Dispenser - Hardware error',
          tower: '',
          expected: {
            tower: 'RIGHT',
            tower_inferred: true,
            tower_note: null,
            tower_key: '',
          },
        },
        {
          name: 'cdm-infer-left',
          inc: '000000000242',
          problem: 'Card Reader - Error',
          tower: '',
          expected: {
            tower: 'LEFT',
            tower_inferred: true,
            tower_note: null,
            tower_key: '',
          },
        },
        {
          name: 'cdm-explicit-right',
          inc: '000000000243',
          problem: 'Card Reader - Error',
          tower: 'Right',
          expected: {
            tower: 'RIGHT',
            tower_inferred: false,
            tower_note: null,
            tower_key: 'Right',
          },
        },
      ] as const;

      for (const item of cases) {
        const mailId = await addAndProcess(item.name, {
          subject: `TPBank KPSC CDM HN ${cdmDevice.terminal}`,
          body: cdmMailBody({
            terminal: cdmDevice.terminal,
            inc: item.inc,
            problem: item.problem,
            tower: item.tower,
          }),
        });
        const row = await rowOf(mailId);
        expect([row.state, row.reason, row.lifecycle, row.equipment_id]).toEqual([
          'DA_PHAN_TICH',
          null,
          'TAO_MOI',
          cdmDevice.id,
        ]);
        expect(row.parsed?.atm_name.machine_type).toBe('CDM');
        expect(row.parsed?.enrich?.equipment_line).toBe('CDM');
        expect(row.parsed?.tower).toEqual(item.expected);
      }
    });

    it('T376-97 MAY_KHONG_CON_SU_DUNG, THIEU_MUC_SLA and THIEU_CHI_NHANH each appear only when its own condition holds', async () => {
      const complete = await addDevice({
        equipment_status: 'IN_USE',
        sla_level_id: slaLevelId,
        branch_id: branchId,
      });
      const retiredOnly = await addDevice({
        equipment_status: 'RETIRED',
        sla_level_id: slaLevelId,
        branch_id: branchId,
      });
      const noSlaOnly = await addDevice({
        equipment_status: 'IN_USE',
        sla_level_id: null,
        branch_id: branchId,
      });
      const noBranchOnly = await addDevice({
        equipment_status: 'IN_USE',
        sla_level_id: slaLevelId,
        branch_id: null,
      });

      const cases = [
        { name: 'complete', inc: '000000000231', dev: complete, flags: [] },
        {
          name: 'retired',
          inc: '000000000232',
          dev: retiredOnly,
          flags: ['MAY_KHONG_CON_SU_DUNG'],
        },
        { name: 'no-sla', inc: '000000000233', dev: noSlaOnly, flags: ['THIEU_MUC_SLA'] },
        { name: 'no-branch', inc: '000000000234', dev: noBranchOnly, flags: ['THIEU_CHI_NHANH'] },
      ] as const;

      for (const item of cases) {
        const id = await addAndProcess(`flag-${item.name}`, {
          inc: item.inc,
          terminal: item.dev.terminal,
        });
        const row = await rowOf(id);
        expect([row.state, row.reason, row.lifecycle, row.equipment_id]).toEqual([
          'DA_PHAN_TICH',
          null,
          'TAO_MOI',
          item.dev.id,
        ]);
        expect(row.parsed?.warning_flags).toEqual([...item.flags]);
      }
    });
  },
);
