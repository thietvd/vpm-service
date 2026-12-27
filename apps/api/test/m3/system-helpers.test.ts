import 'reflect-metadata';
import { Test, type TestingModule } from '@nestjs/testing';
import { asc } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../../src/app.module.js';
import { ApiError } from '../../src/common/errors.js';
import { ENV, loadEnv } from '../../src/config/env.js';
import type { Db, DbHandle } from '../../src/db/client.js';
import { DB_HANDLE } from '../../src/db/db.module.js';
import { catalogs } from '../../src/modules/m1-platform/schema.js';
import { branches, contacts } from '../../src/modules/m2-customers/schema.js';
import { EquipmentLookupService } from '../../src/modules/m3-equipment/equipment-lookup.service.js';
import { EquipmentService } from '../../src/modules/m3-equipment/equipment.service.js';
import { equipment, equipmentContacts } from '../../src/modules/m3-equipment/schema.js';
import { slaLevels } from '../../src/modules/m4-sla-config/schema.js';
import { insertTestCustomer, insertTestStation } from '../helpers/rbac.js';
import { createTestDb, type TestDb } from '../helpers/test-db.js';

describe('M3 System Helpers (lookup tx & getSystemProfile)', { timeout: 20_000 }, () => {
  let testDb: TestDb;
  let moduleRef: TestingModule;
  let db: Db;
  let lookupService: EquipmentLookupService;
  let equipmentService: EquipmentService;
  let customerId: number;
  let stationId: number;
  let branchId: number;
  let slaLevelId: number;

  beforeAll(async () => {
    testDb = await createTestDb();
    db = testDb.db;

    const env = loadEnv({
      NODE_ENV: 'test',
      LOGIN_RATE_LIMIT_PER_MIN: '0',
    });
    const fakeHandle: DbHandle = {
      db,
      migrate: async () => {},
      close: async () => {},
      pendingMigrations: () => Promise.resolve(0),
      bossOptions: () => {
        throw new Error('bossOptions is not available on fakeHandle');
      },
      bossSenderOptions: () => {
        throw new Error('bossSenderOptions is not available on fakeHandle');
      },
    };

    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(ENV)
      .useValue(env)
      .overrideProvider(DB_HANDLE)
      .useValue(fakeHandle)
      .compile();

    lookupService = moduleRef.get(EquipmentLookupService);
    equipmentService = moduleRef.get(EquipmentService);

    const station = await insertTestStation(db, { name: 'Sys Helper Station', type: 'OPT' });
    stationId = station.id;
    const customer = await insertTestCustomer(db, { name: 'Sys Helper Bank' });
    customerId = customer.id;

    const now = new Date();
    const [branch] = await db
      .insert(branches)
      .values({
        customer_id: customerId,
        name: 'Sys Helper Branch',
        address: '100 Sys St',
        type: 'ONSITE',
        created_at: now,
        updated_at: now,
      })
      .returning({ id: branches.id });
    branchId = branch!.id;

    const [sla] = await db
      .select({ id: slaLevels.id })
      .from(slaLevels)
      .orderBy(asc(slaLevels.id))
      .limit(1);
    slaLevelId = sla!.id;

    await db.insert(catalogs).values([
      {
        group: 'EQUIPMENT_TYPE',
        code: 'SYS_MODEL_WITH_LINE',
        parent_code: 'VTM',
        label_vi: 'Model co dong may',
        label_en: 'Model with line',
        sort: 901,
        active: true,
        created_at: now,
        updated_at: now,
      },
      {
        group: 'EQUIPMENT_TYPE',
        code: 'SYS_MODEL_NO_LINE',
        parent_code: null,
        label_vi: 'Model khong dong may',
        label_en: 'Model without line',
        sort: 902,
        active: true,
        created_at: now,
        updated_at: now,
      },
      {
        group: 'EQUIPMENT_TYPE',
        code: 'SYS_MODEL_INACTIVE',
        parent_code: 'CRS',
        label_vi: 'Model da ngung dung',
        label_en: 'Inactive model',
        sort: 903,
        active: false,
        created_at: now,
        updated_at: now,
      },
    ]);
  });

  afterAll(async () => {
    await moduleRef.close();
    await testDb.close();
  });

  it(
    'T06-10: lookup(noType, code, scope, tx) sees equipment inserted in the same open PGlite transaction without hanging',
    { timeout: 3_000 },
    async () => {
      const now = new Date();
      const result = await db.transaction(async (tx) => {
        const [inserted] = await tx
          .insert(equipment)
          .values({
            serial_no: 'SN-T06-10-TX',
            terminal_no: '90010',
            equipment_type: 'SYS_MODEL_WITH_LINE',
            customer_id: customerId,
            branch_id: branchId,
            station_id: stationId,
            sla_level_id: slaLevelId,
            equipment_status: 'IN_USE',
            created_at: now,
            updated_at: now,
          })
          .returning({ id: equipment.id });

        const res = await lookupService.lookup(2, '90010', undefined, tx);
        return { insertedId: inserted!.id, res };
      });

      expect(result.res.result).toBe('TIM_THAY');
      expect(result.res.items).toHaveLength(1);
      expect(result.res.items[0]!.equipment_id).toBe(result.insertedId);
      expect(result.res.items[0]!.serial_no).toBe('SN-T06-10-TX');
      expect(result.res.items[0]!.branch?.id).toBe(branchId);
      expect(result.res.items[0]!.sla_level?.id).toBe(slaLevelId);
    },
  );

  it('T06-11: getSystemProfile orders contacts by id, resolves equipment_line case-insensitively, returns null when parent_code is absent, and throws 404 when missing', async () => {
    const now = new Date();

    const insertedContacts = await db
      .insert(contacts)
      .values([
        {
          customer_id: customerId,
          name: 'Contact First',
          gender: 'MR',
          mobile_phone: '0900000101',
          created_at: now,
          updated_at: now,
        },
        {
          customer_id: customerId,
          name: 'Contact Second',
          gender: 'MS',
          mobile_phone: '0900000102',
          created_at: now,
          updated_at: now,
        },
        {
          customer_id: customerId,
          name: 'Contact Third',
          gender: 'MR',
          mobile_phone: '0900000103',
          created_at: now,
          updated_at: now,
        },
      ])
      .returning({ id: contacts.id });

    const [c1, c2, c3] = insertedContacts.sort((a, b) => a.id - b.id);

    // Equipment with different-case equipment_type ('sys_model_with_line' vs catalog 'SYS_MODEL_WITH_LINE')
    const [eqWithLine] = await db
      .insert(equipment)
      .values({
        serial_no: 'SN-T06-11-LINE',
        terminal_no: '90011',
        equipment_type: 'sys_model_with_line',
        customer_id: customerId,
        station_id: stationId,
        equipment_status: 'IN_USE',
        created_at: now,
        updated_at: now,
      })
      .returning({ id: equipment.id });

    // Attach 3 contacts in reverse id order (c3, c2, c1)
    await db.insert(equipmentContacts).values([
      { equipment_id: eqWithLine!.id, contact_id: c3!.id, created_at: now, updated_at: now },
      { equipment_id: eqWithLine!.id, contact_id: c2!.id, created_at: now, updated_at: now },
      { equipment_id: eqWithLine!.id, contact_id: c1!.id, created_at: now, updated_at: now },
    ]);

    // Equipment whose model has parent_code = null
    const [eqNoLine] = await db
      .insert(equipment)
      .values({
        serial_no: 'SN-T06-11-NOLINE',
        terminal_no: '90012',
        equipment_type: 'SYS_MODEL_NO_LINE',
        customer_id: customerId,
        station_id: stationId,
        equipment_status: 'IN_USE',
        created_at: now,
        updated_at: now,
      })
      .returning({ id: equipment.id });

    // Equipment whose model is inactive in catalog but has parent_code = 'CRS'
    const [eqInactive] = await db
      .insert(equipment)
      .values({
        serial_no: 'SN-T06-11-INACTIVE',
        terminal_no: '90013',
        equipment_type: 'SYS_MODEL_INACTIVE',
        customer_id: customerId,
        station_id: stationId,
        equipment_status: 'IN_USE',
        created_at: now,
        updated_at: now,
      })
      .returning({ id: equipment.id });

    // Equipment whose model does not exist in catalog
    const [eqUnknown] = await db
      .insert(equipment)
      .values({
        serial_no: 'SN-T06-11-UNKNOWN',
        terminal_no: '90014',
        equipment_type: 'SYS_MODEL_UNKNOWN',
        customer_id: customerId,
        station_id: stationId,
        equipment_status: 'IN_USE',
        created_at: now,
        updated_at: now,
      })
      .returning({ id: equipment.id });

    const [profileWithLine, profileNoLine, profileInactive, profileUnknown] = await db.transaction(
      async (tx) => {
        const p1 = await equipmentService.getSystemProfile(eqWithLine!.id, tx);
        const p2 = await equipmentService.getSystemProfile(eqNoLine!.id, tx);
        const p3 = await equipmentService.getSystemProfile(eqInactive!.id, tx);
        const p4 = await equipmentService.getSystemProfile(eqUnknown!.id, tx);
        return [p1, p2, p3, p4] as const;
      },
    );

    expect(profileWithLine.equipment_line).toBe('VTM');
    expect(profileWithLine.contacts.map((c) => c.id)).toEqual([c1!.id, c2!.id, c3!.id]);

    expect(profileNoLine.equipment_line).toBeNull();
    expect(profileNoLine.contacts).toEqual([]);

    expect(profileInactive.equipment_line).toBe('CRS');
    expect(profileUnknown.equipment_line).toBeNull();

    // Missing equipment -> 404
    let caught: unknown;
    try {
      await db.transaction(async (tx) => {
        await equipmentService.getSystemProfile(999_999_999, tx);
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).status).toBe(404);
    expect((caught as ApiError).code).toBe('NOT_FOUND');
  });
});
