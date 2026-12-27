import { Test } from '@nestjs/testing';
import { LOOKUP_MAX_ITEMS, type EquipmentLookupResponse } from '@vpm/shared';
import { asc } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../../src/app.module.js';
import { ENV, loadEnv } from '../../src/config/env.js';
import type { DbHandle } from '../../src/db/client.js';
import { DB_HANDLE } from '../../src/db/db.module.js';
import { branches } from '../../src/modules/m2-customers/schema.js';
import {
  EQUIPMENT_LOOKUP_MAX_ITEMS,
  EquipmentLookupService,
} from '../../src/modules/m3-equipment/equipment-lookup.service.js';
import { slaLevels } from '../../src/modules/m4-sla-config/schema.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';

const EXPECTED_LOOKUP_KEYS = [
  'equipment_id',
  'serial_no',
  'terminal_no',
  'customer',
  'branch',
  'equipment_type',
  'model',
  'station',
  'equipment_status',
  'warranty_start',
  'warranty_end',
  'sla_level',
].sort();

describe('M3 Equipment Lookup (e2e + service)', { timeout: 20_000 }, () => {
  let testApp: TestApp;
  let lookupService: EquipmentLookupService;
  let adminUser: LoggedInTestUser;
  let coordUser: LoggedInTestUser;
  let stationHnId: number;
  let stationHcmId: number;
  let customerAId: number;
  let customerBId: number;
  let branchAId: number;
  let slaLevelId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    lookupService = testApp.app.get(EquipmentLookupService);
    const server = testApp.app.getHttpServer();

    const hn = await insertTestStation(testApp.db, { name: 'HN Lookup', type: 'OPT' });
    const hcm = await insertTestStation(testApp.db, { name: 'HCM Lookup', type: 'OPT' });
    stationHnId = hn.id;
    stationHcmId = hcm.id;

    adminUser = await createAndLoginUser(testApp.db, server, {
      username: 'm3.lookup.admin',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    coordUser = await createAndLoginUser(testApp.db, server, {
      username: 'm3.lookup.coord',
      roleCodes: ['COORD'],
      stationIds: [stationHnId],
    });

    const custA = await insertTestCustomer(testApp.db, { name: 'Lookup Bank A' });
    const custB = await insertTestCustomer(testApp.db, { name: 'Lookup Bank B' });
    customerAId = custA.id;
    customerBId = custB.id;

    const now = new Date();
    const [bA] = await testApp.db
      .insert(branches)
      .values({
        customer_id: customerAId,
        name: 'Lookup Branch A',
        address: '123 Lookup St',
        type: 'ONSITE',
        created_at: now,
        updated_at: now,
      })
      .returning({ id: branches.id });
    branchAId = bA!.id;

    const [sla] = await testApp.db
      .select({ id: slaLevels.id })
      .from(slaLevels)
      .orderBy(asc(slaLevels.id))
      .limit(1);
    slaLevelId = sla!.id;

    const createEq = async (body: Record<string, unknown>) => {
      const res = await request(server)
        .post('/api/v1/equipment')
        .set('Cookie', adminUser.cookie)
        .set('X-CSRF-Token', adminUser.csrfToken)
        .send(body);
      expect(res.status).toBe(201);
    };

    // 1. IN_USE machine with leading-zero terminal_no, prices, and lowercase equipment_type 'i60xl'
    await createEq({
      serial_no: 'SN-LK-001',
      terminal_no: '00123',
      equipment_type: 'i60xl',
      model: 'VTM-X',
      customer_id: customerAId,
      branch_id: branchAId,
      station_id: stationHnId,
      sla_level_id: slaLevelId,
      equipment_status: 'IN_USE',
      warranty_start: '2026-01-01',
      warranty_end: '2028-01-01',
      list_price: 500000,
      sales_price: 450000,
      bios_password: 'secret-bios-password',
    });

    // 2. SUSPENDED_SERVICE machine
    await createEq({
      serial_no: 'SN-LK-SUSP',
      terminal_no: '00456',
      equipment_type: 'H68VL',
      customer_id: customerAId,
      station_id: stationHnId,
      equipment_status: 'SUSPENDED_SERVICE',
    });

    // 3. Machine with null equipment_status
    await createEq({
      serial_no: 'SN-LK-NULL-ST',
      terminal_no: '00789',
      equipment_type: 'CDMP5500',
      customer_id: customerAId,
      station_id: stationHnId,
      equipment_status: null,
    });

    // 4. IN_USE machine with null branch_id and null sla_level_id (D48)
    await createEq({
      serial_no: 'SN-LK-NO-BR-SLA',
      terminal_no: null,
      equipment_type: 'I60XL',
      customer_id: customerAId,
      branch_id: null,
      station_id: stationHnId,
      sla_level_id: null,
      equipment_status: 'IN_USE',
    });

    // 5. Duplicate terminal_no across two customers
    await createEq({
      serial_no: 'SN-LK-DUP-1',
      terminal_no: '00999',
      equipment_type: 'I60XL',
      customer_id: customerAId,
      station_id: stationHnId,
      equipment_status: 'IN_USE',
    });
    await createEq({
      serial_no: 'SN-LK-DUP-2',
      terminal_no: '00999',
      equipment_type: 'I60XL',
      customer_id: customerBId,
      station_id: stationHnId,
      equipment_status: 'IN_USE',
    });

    // 6. Machine in HCM (outside COORD's HN scope, visible to system-wide service lookup)
    await createEq({
      serial_no: 'SN-LK-HCM',
      terminal_no: '00888',
      equipment_type: 'I60XL',
      customer_id: customerBId,
      station_id: stationHcmId,
      equipment_status: 'IN_USE',
    });

    // 7. Leading single quote and Unicode NFC values (Fix 3)
    await createEq({
      serial_no: "'SN-Q-001",
      terminal_no: "'00777",
      equipment_type: 'I60XL',
      customer_id: customerAId,
      station_id: stationHnId,
      equipment_status: 'IN_USE',
    });
    await createEq({
      serial_no: 'MÁY-01'.normalize('NFC'),
      terminal_no: 'MÃ-001'.normalize('NFC'),
      equipment_type: 'I60XL',
      customer_id: customerAId,
      station_id: stationHnId,
      equipment_status: 'IN_USE',
    });

    // 8. Three machines sharing the same terminal_no in the SAME customer (Fix 8 & Fix 9)
    await createEq({
      serial_no: 'SN-SAME-C',
      terminal_no: '00555',
      equipment_type: 'I60XL',
      customer_id: customerAId,
      station_id: stationHnId,
      equipment_status: 'IN_USE',
    });
    await createEq({
      serial_no: 'SN-SAME-A',
      terminal_no: '00555',
      equipment_type: 'I60XL',
      customer_id: customerAId,
      station_id: stationHnId,
      equipment_status: 'IN_USE',
    });
    await createEq({
      serial_no: 'SN-SAME-B',
      terminal_no: '00555',
      equipment_type: 'I60XL',
      customer_id: customerAId,
      station_id: stationHnId,
      equipment_status: 'IN_USE',
    });

    // 9. 70-char Vietnamese NFC serial_no & terminal_no whose NFD form is 210 chars (> 200 raw, <= 200 normalized, Round-2 Fix 1)
    const nfc70Sn = 'ắ'.repeat(70).normalize('NFC');
    const nfc70Term = 'ằ'.repeat(70).normalize('NFC');
    expect(nfc70Sn.length).toBe(70);
    expect(nfc70Sn.normalize('NFD').length).toBe(210);
    expect(nfc70Term.normalize('NFD').length).toBe(210);
    await createEq({
      serial_no: nfc70Sn,
      terminal_no: nfc70Term,
      equipment_type: 'I60XL',
      customer_id: customerAId,
      station_id: stationHnId,
      equipment_status: 'IN_USE',
    });

    // 10. Swap the codes so both the lookup type and the remaining quote identify the machine.
    await createEq({
      serial_no: "' 'SN01",
      terminal_no: 'SN01',
      equipment_type: 'I60XL',
      customer_id: customerAId,
      station_id: stationHnId,
      equipment_status: 'IN_USE',
    });
    await createEq({
      serial_no: 'SN01',
      terminal_no: "' 'SN01",
      equipment_type: 'I60XL',
      customer_id: customerAId,
      station_id: stationHnId,
      equipment_status: 'IN_USE',
    });
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('matches exact string (preserving leading zeros), trims whitespace, rejects invalid no_type, and returns strict 5.3.1 fields', async () => {
    const server = testApp.app.getHttpServer();

    // Exact match with leading zero
    const exact = await request(server)
      .get('/api/v1/equipment/lookup?no_type=2&code=00123')
      .set('Cookie', coordUser.cookie);
    expect(exact.status).toBe(200);
    const body = exact.body as EquipmentLookupResponse;
    expect(body.result).toBe('TIM_THAY');
    expect(body.items).toHaveLength(1);
    const item = body.items[0]!;
    expect(Object.keys(item).sort()).toEqual(EXPECTED_LOOKUP_KEYS);
    expect(item).toMatchObject({
      serial_no: 'SN-LK-001',
      terminal_no: '00123',
      equipment_type: 'I60XL',
      model: 'VTM-X',
      customer: { id: customerAId, name: 'Lookup Bank A' },
      branch: { id: branchAId, name: 'Lookup Branch A', address: '123 Lookup St' },
      station: { id: stationHnId, name: 'HN Lookup' },
      equipment_status: 'IN_USE',
      warranty_start: '2026-01-01',
      warranty_end: '2028-01-01',
      sla_level: { id: slaLevelId },
    });
    // Explicitly no price, bios, or equipment_line fields
    expect('sales_price' in item).toBe(false);
    expect('list_price' in item).toBe(false);
    expect('bios_password_enc' in item).toBe(false);
    expect('equipment_line' in item).toBe(false);

    // Stripping leading zeros ('123') -> KHONG_TIM_THAY
    const noLeadingZero = await request(server)
      .get('/api/v1/equipment/lookup?no_type=2&code=123')
      .set('Cookie', coordUser.cookie);
    expect(noLeadingZero.status).toBe(200);
    expect(noLeadingZero.body).toEqual({ result: 'KHONG_TIM_THAY', items: [] });

    // Whitespace trimmed (' 00123 ') -> TIM_THAY
    const padded = await request(server)
      .get('/api/v1/equipment/lookup?no_type=2&code=%2000123%20')
      .set('Cookie', coordUser.cookie);
    expect(padded.status).toBe(200);
    expect((padded.body as EquipmentLookupResponse).result).toBe('TIM_THAY');

    // Empty code (also after normalization) -> KHONG_TIM_THAY (spec 5.3.1).
    for (const code of ['', "%20'%20"]) {
      const empty = await request(server)
        .get(`/api/v1/equipment/lookup?no_type=2&code=${code}`)
        .set('Cookie', coordUser.cookie);
      expect(empty.status).toBe(200);
      expect(empty.body).toEqual({ result: 'KHONG_TIM_THAY', items: [] });
    }
    expect(await lookupService.lookup(2, '')).toEqual({ result: 'KHONG_TIM_THAY', items: [] });

    // Wrong no_type (terminal_no searched as serial_no=1) -> KHONG_TIM_THAY
    const wrongType = await request(server)
      .get('/api/v1/equipment/lookup?no_type=1&code=00123')
      .set('Cookie', coordUser.cookie);
    expect(wrongType.status).toBe(200);
    expect(wrongType.body).toEqual({ result: 'KHONG_TIM_THAY', items: [] });

    // Invalid no_type -> 400
    const badNoType = await request(server)
      .get('/api/v1/equipment/lookup?no_type=3&code=00123')
      .set('Cookie', coordUser.cookie);
    expect(badNoType.status).toBe(400);
    expect(badNoType.body).toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('classifies IN_USE vs SUSPENDED_SERVICE vs NULL status, nullable branch/sla, and NHIEU_KET_QUA', async () => {
    const server = testApp.app.getHttpServer();

    // SUSPENDED_SERVICE -> KHONG_CON_SU_DUNG with status
    const susp = await request(server)
      .get('/api/v1/equipment/lookup?no_type=2&code=00456')
      .set('Cookie', coordUser.cookie);
    expect(susp.status).toBe(200);
    expect(susp.body).toMatchObject({
      result: 'KHONG_CON_SU_DUNG',
      items: [{ serial_no: 'SN-LK-SUSP', equipment_status: 'SUSPENDED_SERVICE' }],
    });

    // NULL equipment_status -> KHONG_CON_SU_DUNG
    const nullStatus = await request(server)
      .get('/api/v1/equipment/lookup?no_type=2&code=00789')
      .set('Cookie', coordUser.cookie);
    expect(nullStatus.status).toBe(200);
    expect(nullStatus.body).toMatchObject({
      result: 'KHONG_CON_SU_DUNG',
      items: [{ serial_no: 'SN-LK-NULL-ST', equipment_status: null }],
    });

    // IN_USE without branch_id and sla_level_id -> TIM_THAY via S/N
    const noBrSla = await request(server)
      .get('/api/v1/equipment/lookup?no_type=1&code=SN-LK-NO-BR-SLA')
      .set('Cookie', coordUser.cookie);
    expect(noBrSla.status).toBe(200);
    expect(noBrSla.body).toMatchObject({
      result: 'TIM_THAY',
      items: [
        {
          serial_no: 'SN-LK-NO-BR-SLA',
          branch: null,
          sla_level: null,
          equipment_status: 'IN_USE',
        },
      ],
    });

    // Same terminal_no across 2 customers -> NHIEU_KET_QUA with both items
    const multi = await request(server)
      .get('/api/v1/equipment/lookup?no_type=2&code=00999')
      .set('Cookie', coordUser.cookie);
    expect(multi.status).toBe(200);
    const multiBody = multi.body as EquipmentLookupResponse;
    expect(multiBody.result).toBe('NHIEU_KET_QUA');
    expect(multiBody.items).toHaveLength(2);
    expect(multiBody.items.map((i) => i.serial_no).sort()).toEqual(['SN-LK-DUP-1', 'SN-LK-DUP-2']);
  });

  it('EquipmentLookupService.lookup without scope searches system-wide across all stations', async () => {
    // COORD HTTP lookup does not see HCM machine
    const server = testApp.app.getHttpServer();
    const coordRes = await request(server)
      .get('/api/v1/equipment/lookup?no_type=1&code=SN-LK-HCM')
      .set('Cookie', coordUser.cookie);
    expect(coordRes.status).toBe(200);
    expect(coordRes.body).toEqual({ result: 'KHONG_TIM_THAY', items: [] });

    // Service call without scope (used by GĐ2 email parser) finds HCM machine with station name
    const globalRes = await lookupService.lookup(1, 'SN-LK-HCM');
    expect(globalRes.result).toBe('TIM_THAY');
    expect(globalRes.items).toHaveLength(1);
    expect(globalRes.items[0]).toMatchObject({
      serial_no: 'SN-LK-HCM',
      station: { id: stationHcmId, name: 'HCM Lookup' },
    });
  });

  it('normalizes lookup code via normalizeText (leading quote, NFD->NFC) while preserving case and leading zeros (Fix 3 & Fix 9)', async () => {
    const server = testApp.app.getHttpServer();

    // Leading single quote stripped identically to save (both S/N and Terminal No.)
    const snQuote = await request(server)
      .get(`/api/v1/equipment/lookup?no_type=1&code=${encodeURIComponent("'SN-Q-001")}`)
      .set('Cookie', coordUser.cookie);
    expect(snQuote.status).toBe(200);
    expect(snQuote.body).toMatchObject({
      result: 'TIM_THAY',
      items: [{ serial_no: 'SN-Q-001' }],
    });

    const termQuote = await request(server)
      .get(`/api/v1/equipment/lookup?no_type=2&code=${encodeURIComponent("'00777")}`)
      .set('Cookie', coordUser.cookie);
    expect(termQuote.status).toBe(200);
    expect(termQuote.body).toMatchObject({
      result: 'TIM_THAY',
      items: [{ terminal_no: '00777' }],
    });

    // NFD Unicode normalized to NFC matches saved NFC values (both S/N and Terminal No.)
    const snNfd = await request(server)
      .get(
        `/api/v1/equipment/lookup?no_type=1&code=${encodeURIComponent('MÁY-01'.normalize('NFD'))}`,
      )
      .set('Cookie', coordUser.cookie);
    expect(snNfd.status).toBe(200);
    expect(snNfd.body).toMatchObject({
      result: 'TIM_THAY',
      items: [{ serial_no: 'MÁY-01'.normalize('NFC') }],
    });

    const termNfd = await request(server)
      .get(
        `/api/v1/equipment/lookup?no_type=2&code=${encodeURIComponent('MÃ-001'.normalize('NFD'))}`,
      )
      .set('Cookie', coordUser.cookie);
    expect(termNfd.status).toBe(200);
    expect(termNfd.body).toMatchObject({
      result: 'TIM_THAY',
      items: [{ terminal_no: 'MÃ-001'.normalize('NFC') }],
    });

    // Case-sensitive exact match: wrong case -> KHONG_TIM_THAY (both S/N and Terminal No.)
    const snWrongCase = await request(server)
      .get('/api/v1/equipment/lookup?no_type=1&code=sn-q-001')
      .set('Cookie', coordUser.cookie);
    expect(snWrongCase.status).toBe(200);
    expect(snWrongCase.body).toEqual({ result: 'KHONG_TIM_THAY', items: [] });

    const termWrongCase = await request(server)
      .get(`/api/v1/equipment/lookup?no_type=2&code=${encodeURIComponent('mã-001')}`)
      .set('Cookie', coordUser.cookie);
    expect(termWrongCase.status).toBe(200);
    expect(termWrongCase.body).toEqual({ result: 'KHONG_TIM_THAY', items: [] });

    // Round-2 Fix 1: 70-char NFC saved, queried via 210-char NFD (> 200 raw) -> normalized BEFORE max(200) -> 200 TIM_THAY
    const nfc70Sn = 'ắ'.repeat(70).normalize('NFC');
    const nfd210Sn = nfc70Sn.normalize('NFD');
    const nfc70Term = 'ằ'.repeat(70).normalize('NFC');
    const nfd210Term = nfc70Term.normalize('NFD');

    const longNfdSnRes = await request(server)
      .get(`/api/v1/equipment/lookup?no_type=1&code=${encodeURIComponent(nfd210Sn)}`)
      .set('Cookie', coordUser.cookie);
    expect(longNfdSnRes.status).toBe(200);
    expect(longNfdSnRes.body).toMatchObject({
      result: 'TIM_THAY',
      items: [{ serial_no: nfc70Sn }],
    });

    const longNfdTermRes = await request(server)
      .get(`/api/v1/equipment/lookup?no_type=2&code=${encodeURIComponent(nfd210Term)}`)
      .set('Cookie', coordUser.cookie);
    expect(longNfdTermRes.status).toBe(200);
    expect(longNfdTermRes.body).toMatchObject({
      result: 'TIM_THAY',
      items: [{ terminal_no: nfc70Term }],
    });
  });

  it('preserves the second quote after a space when looking up S/N and Terminal No.', async () => {
    const server = testApp.app.getHttpServer();
    const code = encodeURIComponent("' 'SN01");

    const sn = await request(server)
      .get(`/api/v1/equipment/lookup?no_type=1&code=${code}`)
      .set('Cookie', coordUser.cookie);
    expect(sn.status).toBe(200);
    expect(sn.body).toMatchObject({
      result: 'TIM_THAY',
      items: [{ serial_no: "'SN01", terminal_no: 'SN01' }],
    });

    const term = await request(server)
      .get(`/api/v1/equipment/lookup?no_type=2&code=${code}`)
      .set('Cookie', coordUser.cookie);
    expect(term.status).toBe(200);
    expect(term.body).toMatchObject({
      result: 'TIM_THAY',
      items: [{ serial_no: 'SN01', terminal_no: "'SN01" }],
    });
  });

  it('handles multiple machines in same customer and enforces SQL LIMIT (51 default, 3 when DI cap is 2, clamped <= 50) (Round-2 Fix 3)', async () => {
    const server = testApp.app.getHttpServer();
    expect(LOOKUP_MAX_ITEMS).toBe(50);

    const captureEquipmentLookupLimits = async (
      fn: () => Promise<void>,
    ): Promise<Array<number | undefined>> => {
      const limits: Array<number | undefined> = [];
      const origTransaction = testApp.db.transaction.bind(testApp.db);
      testApp.db.transaction = ((cb: (tx: typeof testApp.db) => Promise<unknown>, cfg?: unknown) =>
        origTransaction(async (tx) => {
          const session = (
            tx as unknown as {
              _: {
                session: {
                  prepareQuery: (
                    query: { sql: string; params: unknown[] },
                    ...rest: unknown[]
                  ) => unknown;
                };
              };
            }
          )._.session;
          const origPrepare = session.prepareQuery.bind(session);
          session.prepareQuery = (
            query: { sql: string; params: unknown[] },
            ...rest: unknown[]
          ) => {
            if (/from\s+"equipment"/i.test(query.sql)) {
              const limitMatch = /\blimit\s+\$(\d+)/i.exec(query.sql);
              if (limitMatch) {
                const idx = Number(limitMatch[1]) - 1;
                limits.push(Number(query.params[idx]));
              } else {
                limits.push(undefined);
              }
            }
            return origPrepare(query, ...rest);
          };
          return cb(tx);
        }, cfg as never)) as typeof testApp.db.transaction;

      try {
        await fn();
      } finally {
        testApp.db.transaction = origTransaction;
      }
      return limits;
    };

    // Default lookup via HTTP: SQL LIMIT must be 51 (LOOKUP_MAX_ITEMS + 1) and returns 3 items sorted by serial_no
    const defaultLimits = await captureEquipmentLookupLimits(async () => {
      const apiRes = await request(server)
        .get('/api/v1/equipment/lookup?no_type=2&code=00555')
        .set('Cookie', coordUser.cookie);
      expect(apiRes.status).toBe(200);
      const apiBody = apiRes.body as EquipmentLookupResponse;
      expect(apiBody.result).toBe('NHIEU_KET_QUA');
      expect(apiBody.items.map((i) => i.serial_no)).toEqual([
        'SN-SAME-A',
        'SN-SAME-B',
        'SN-SAME-C',
      ]);
    });
    expect(defaultLimits).toEqual([51]);

    // Override EQUIPMENT_LOOKUP_MAX_ITEMS via DI provider to 2 -> SQL LIMIT must be 3 and returns 2 items sorted by serial_no
    const createOverriddenService = async (cap: number) => {
      const env = loadEnv({ NODE_ENV: 'test', LOGIN_RATE_LIMIT_PER_MIN: '0' });
      const fakeHandle: DbHandle = {
        db: testApp.db,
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
      const modRef = await Test.createTestingModule({
        imports: [AppModule],
      })
        .overrideProvider(ENV)
        .useValue(env)
        .overrideProvider(DB_HANDLE)
        .useValue(fakeHandle)
        .overrideProvider(EQUIPMENT_LOOKUP_MAX_ITEMS)
        .useValue(cap)
        .compile();
      return {
        service: modRef.get(EquipmentLookupService),
        close: () => modRef.close(),
      };
    };

    const cappedCtx = await createOverriddenService(2);
    try {
      const cappedLimits = await captureEquipmentLookupLimits(async () => {
        const capped = await cappedCtx.service.lookup(2, '00555');
        expect(capped.result).toBe('NHIEU_KET_QUA');
        expect(capped.items).toHaveLength(2);
        expect(capped.items.map((i) => i.serial_no)).toEqual(['SN-SAME-A', 'SN-SAME-B']);
      });
      expect(cappedLimits).toEqual([3]);
    } finally {
      await cappedCtx.close();
    }

    // Override above 50 (e.g. 999) is clamped to Math.min(999, 50) = 50 -> SQL LIMIT is 51
    const clampedCtx = await createOverriddenService(999);
    try {
      const clampedLimits = await captureEquipmentLookupLimits(async () => {
        const clamped = await clampedCtx.service.lookup(2, '00555');
        expect(clamped.result).toBe('NHIEU_KET_QUA');
        expect(clamped.items).toHaveLength(3);
      });
      expect(clampedLimits).toEqual([51]);
    } finally {
      await clampedCtx.close();
    }
  });
});
