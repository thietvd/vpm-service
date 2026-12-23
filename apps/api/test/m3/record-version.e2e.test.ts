import type { Server } from 'node:http';
import type {
  ContactDto,
  EquipmentDetailDto,
  EquipmentListItemDto,
  ImportResult,
  Page,
} from '@vpm/shared';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import writeXlsxFile, { type Row } from 'write-excel-file/node';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import type { Db } from '../../src/db/client.js';
import { equipmentContacts } from '../../src/modules/m3-equipment/schema.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import {
  checkConcurrentPuts,
  checkUnchangedPut,
  checkVersionLifecycle,
  checkVersionNotAudited,
  errorOf,
  errorWithoutDetails,
  expectCreatedAtVersionOne,
  sendJson,
  staleVersion,
  versionOf,
  type ApiResult,
  type ApiSession,
  type VersionedCase,
} from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import {
  awaitSensitiveRequest,
  createCustomRole,
  getMaxAuditId,
  loginFresh,
} from '../helpers/writer-verification.js';

const CUSTOMER_NAME = 'Version Equipment Bank';
const STATION_NAME = 'Version Station';
const STALE = 99;

const textCell = (value: string) => ({ value, type: String, format: '@' as const });

describe('Record version of equipment and its contacts (#166, e2e)', { timeout: 30_000 }, () => {
  let testApp: TestApp;
  let server: Server;
  let db: Db;
  let admin: LoggedInTestUser;
  /** Scoped to one station, may edit equipment but never sees prices or the BIOS password. */
  let manager: LoggedInTestUser;
  let customerId: number;
  let otherCustomerId: number;
  let stationId: number;
  let outsideStationId: number;
  let contactIds: number[];
  let foreignContactId: number;
  let serialSeq = 0;

  const nextSerial = () => `SN-VER-${String((serialSeq += 1)).padStart(3, '0')}`;
  const equipmentBody = (serialNo: string, extra: Record<string, unknown> = {}) => ({
    serial_no: serialNo,
    equipment_type: 'I60XL',
    customer_id: customerId,
    station_id: stationId,
    equipment_status: 'IN_USE',
    ...extra,
  });

  const put = (
    path: string,
    body: Record<string, unknown>,
    session: ApiSession = admin,
  ): Promise<ApiResult> => sendJson(server, session, 'put', path, body);

  async function createEquipment(
    extra: Record<string, unknown> = {},
    serialNo = nextSerial(),
  ): Promise<{ id: number; serialNo: string; path: string }> {
    const res = await sendJson(server, admin, 'post', '/equipment', equipmentBody(serialNo, extra));
    expect(res.status).toBe(201);
    const created = res.body as EquipmentDetailDto;
    expectCreatedAtVersionOne(created);
    return { id: created.id, serialNo, path: `/equipment/${created.id}` };
  }

  async function createContact(ownerId: number, name: string): Promise<number> {
    const res = await sendJson(server, admin, 'post', `/customers/${ownerId}/contacts`, {
      name,
      gender: 'MALE',
      mobile_phone: '0900000166',
    });
    expect(res.status).toBe(201);
    return (res.body as ContactDto).id;
  }

  async function readVersions(path: string, session: ApiSession = admin): Promise<number[]> {
    const id = Number(path.split('/').at(-1));
    const detail = await sendJson(server, session, 'get', path);
    const list = await sendJson(server, session, 'get', '/equipment?page_size=200');
    const listed = (list.body as Page<EquipmentListItemDto>).items.filter((i) => i.id === id);
    expect(listed).toHaveLength(1);
    return [(detail.body as EquipmentDetailDto).version, listed[0]!.version];
  }

  async function linkedIds(equipmentId: number): Promise<number[]> {
    const rows = await db
      .select({ contact_id: equipmentContacts.contact_id })
      .from(equipmentContacts)
      .where(eq(equipmentContacts.equipment_id, equipmentId));
    return rows.map((r) => r.contact_id).sort((a, b) => a - b);
  }

  async function importXlsx(path: string, headers: string[], rows: Row[]): Promise<ImportResult> {
    const file = await writeXlsxFile([headers.map(textCell), ...rows]).toBuffer();
    const res = await awaitSensitiveRequest(
      'POST import',
      request(server)
        .post(`/api/v1${path}`)
        .set('Cookie', admin.cookie)
        .set('X-CSRF-Token', admin.csrfToken)
        .field('mode', 'ALL_OR_NOTHING')
        .field('dry_run', 'false')
        .attach('file', file, 'import.xlsx'),
    );
    expect(res.status).toBe(200);
    return res.body as ImportResult;
  }

  /** One machine per case, so the serial number stays the same across `body(0..2)`. */
  function equipmentCase(): VersionedCase {
    const serialNo = nextSerial();
    const body = (variant: 0 | 1 | 2) =>
      equipmentBody(serialNo, { model: `Version Model ${variant}` });
    return {
      name: 'equipment',
      entity: 'equipment',
      field: 'model',
      body,
      create: async () => {
        const { id, path } = await createEquipment(body(0), serialNo);
        return {
          entityId: id,
          path,
          read: async () => {
            const detail = await sendJson(server, admin, 'get', path);
            const list = await sendJson(server, admin, 'get', '/equipment?page_size=200');
            const listed = (list.body as Page<EquipmentListItemDto>).items.filter(
              (item) => item.id === id,
            );
            expect(listed).toHaveLength(1);
            return [...listed, detail.body as EquipmentDetailDto].map((dto) => ({ ...dto }));
          },
        };
      },
    };
  }

  const context = () => ({ db, server, caller: admin });
  const twoSessions = async () =>
    [
      await loginFresh(db, server, admin.username, admin.password),
      await loginFresh(db, server, admin.username, admin.password),
    ] as const;

  beforeAll(async () => {
    testApp = await createTestApp();
    server = testApp.app.getHttpServer();
    db = testApp.db;

    stationId = (await insertTestStation(db, { name: STATION_NAME })).id;
    outsideStationId = (await insertTestStation(db, { name: 'Version Outside' })).id;
    customerId = (await insertTestCustomer(db, { name: CUSTOMER_NAME })).id;
    otherCustomerId = (await insertTestCustomer(db, { name: 'Version Other Bank' })).id;

    admin = await createAndLoginUser(db, server, {
      username: 'ver.m3.admin',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    const role = await createCustomRole(db, {
      code: 'VER_M3_MGR',
      permissions: ['equipment.view', 'equipment.manage', 'contact.manage'],
    });
    manager = await createAndLoginUser(db, server, {
      username: 'ver.m3.manager',
      roleCodes: [role.code],
      stationIds: [stationId],
    });

    contactIds = [];
    for (const name of ['Version Contact 1', 'Version Contact 2', 'Version Contact 3']) {
      contactIds.push(await createContact(customerId, name));
    }
    foreignContactId = await createContact(otherCustomerId, 'Version Foreign Contact');
  }, 60_000);

  afterAll(async () => {
    await testApp.close();
  });

  it('13V-1, 13V-2, 13V-9: starts at 1, bumps to 2, needs base_version, rejects a second edit from 1', () =>
    checkVersionLifecycle(context(), equipmentCase()));

  it('13V-1: an unchanged PUT keeps the version and logs nothing, a stale one is 409', () =>
    checkUnchangedPut(context(), equipmentCase()));

  // PGlite has one connection and queues the two transactions, so there this only proves the
  // version check. The row lock itself is proven when the suite runs on PostgreSQL (CI).
  it('13V-3: two concurrent PUTs from one version give one 200 and one 409', async () =>
    checkConcurrentPuts(context(), equipmentCase(), await twoSessions()));

  it('13V-7: creating and editing never audits version', () =>
    checkVersionNotAudited(context(), equipmentCase()));

  describe('13V-4: order of checks with a stale version', () => {
    it('13V-4: a stale version wins over an unknown or out-of-scope new station', async () => {
      const eqp = await createEquipment();
      for (const [session, wrongStationId] of [
        [admin, 999_999],
        [manager, outsideStationId],
      ] as const) {
        const body = equipmentBody(eqp.serialNo, { station_id: wrongStationId });
        const stale = await put(eqp.path, { ...body, base_version: STALE }, session);
        expect(errorOf(stale)).toEqual(staleVersion(1));
        const current = await put(eqp.path, { ...body, base_version: 1 }, session);
        expect(errorOf(current)).toEqual(errorWithoutDetails(404, 'NOT_FOUND'));
      }
      expect(await versionOf(db, 'equipment', eqp.id)).toBe(1);
    });

    it('13V-4: unknown and out-of-scope machines are 404 without current_version', async () => {
      const outside = await createEquipment({ station_id: outsideStationId });
      for (const [session, id] of [
        [admin, 999_999],
        [manager, outside.id],
      ] as const) {
        for (const res of [
          await put(
            `/equipment/${id}`,
            { ...equipmentBody(outside.serialNo), base_version: STALE },
            session,
          ),
          await put(
            `/equipment/${id}/contacts`,
            { contact_ids: [], base_contact_ids: [contactIds[0]!] },
            session,
          ),
        ]) {
          expect(errorOf(res)).toEqual(errorWithoutDetails(404, 'NOT_FOUND'));
        }
      }
    });

    it('13V-4: a sensitive field without permission is 403 even with a stale version', async () => {
      const eqp = await createEquipment();
      const res = await put(
        eqp.path,
        { ...equipmentBody(eqp.serialNo), base_version: STALE, list_price: null },
        manager,
      );
      expect(errorOf(res)).toEqual(errorWithoutDetails(403, 'FORBIDDEN'));
    });
  });

  it('13V-5: changing only a price or only the BIOS password bumps the version once', async () => {
    const eqp = await createEquipment({ list_price: 1000, bios_password: 'bios-version-1' });
    const body = equipmentBody(eqp.serialNo);
    let expected = 1;
    for (const patch of [
      { list_price: 2000 },
      { list_price: null },
      { bios_password: 'bios-version-2' },
      { bios_password: null },
    ]) {
      const saved = await put(eqp.path, { ...body, ...patch, base_version: expected });
      expected += 1;
      expect(saved.status).toBe(200);
      expect((saved.body as EquipmentDetailDto).version).toBe(expected);
      expect(await versionOf(db, 'equipment', eqp.id)).toBe(expected);
      expect(await readVersions(eqp.path, manager), 'versions seen without prices').toEqual([
        expected,
        expected,
      ]);
    }

    const same = await put(eqp.path, {
      ...body,
      list_price: null,
      bios_password: null,
      base_version: expected,
    });
    expect(same.status).toBe(200);
    expect((same.body as EquipmentDetailDto).version).toBe(expected);
  });

  it('13V-6: importing equipment bumps the version only on a real change, other imports never do', async () => {
    const eqp = await createEquipment();
    const headers = ['serial_no', 'customer_name', 'station_name', 'model'];
    const row = (model: string): Row[] => [
      [eqp.serialNo, CUSTOMER_NAME, STATION_NAME, model].map(textCell),
    ];

    const changed = await importXlsx('/equipment/import', headers, row('Imported Model'));
    expect(changed.updated).toBe(1);
    expect(await versionOf(db, 'equipment', eqp.id)).toBe(2);

    const same = await importXlsx('/equipment/import', headers, row('Imported Model'));
    expect(same.updated).toBe(1);
    expect(await versionOf(db, 'equipment', eqp.id)).toBe(2);

    const newSerial = nextSerial();
    const created = await importXlsx(
      '/equipment/import',
      [...headers, 'equipment_type'],
      [[newSerial, CUSTOMER_NAME, STATION_NAME, 'New Model', 'I60XL'].map(textCell)],
    );
    expect(created.created).toBe(1);
    const list = await sendJson(server, admin, 'get', `/equipment?serial_no=${newSerial}`);
    expect((list.body as Page<EquipmentListItemDto>).items.map((i) => i.version)).toEqual([1]);

    const modules = await importXlsx(
      '/equipment/import-modules',
      ['equipment_serial_no', 'sparepart_code'],
      [[eqp.serialNo, 'SP-VER-1'].map(textCell)],
    );
    expect(modules.imported_rows).toBe(1);
    const contacts = await importXlsx(
      '/equipment/import-contacts',
      ['equipment_serial_no', 'name', 'gender', 'mobile_phone'],
      [[eqp.serialNo, 'Imported Contact', 'MALE', '0900000167'].map(textCell)],
    );
    expect(contacts.imported_rows).toBe(1);
    expect(await versionOf(db, 'equipment', eqp.id)).toBe(2);
  });

  describe('13V-8: PUT /equipment/:id/contacts compares the set the caller saw', () => {
    it('13V-8: a different base set is 409 and keeps the links, the version never moves', async () => {
      const [a, b, c] = contactIds as [number, number, number];
      const eqp = await createEquipment();
      const path = `${eqp.path}/contacts`;

      const linked = await put(path, { contact_ids: [a, b], base_contact_ids: [] });
      expect(linked.status).toBe(200);
      expect(await linkedIds(eqp.id)).toEqual([a, b]);

      const auditBefore = await getMaxAuditId(db);
      for (const base of [[], [a], [a, c], [a, b, c]]) {
        for (const next of [[c], [a, b], [foreignContactId]]) {
          const stale = await put(path, { contact_ids: next, base_contact_ids: base });
          expect(errorOf(stale)).toEqual(errorWithoutDetails(409, 'STALE_VERSION'));
        }
      }
      expect(await linkedIds(eqp.id)).toEqual([a, b]);
      expect(await getMaxAuditId(db)).toBe(auditBefore);

      const foreign = await put(path, {
        contact_ids: [foreignContactId],
        base_contact_ids: [a, b],
      });
      expect(errorOf(foreign)).toEqual(errorWithoutDetails(422, 'CONTACT_NOT_OF_CUSTOMER'));

      const reordered = await put(path, { contact_ids: [c], base_contact_ids: [b, a, b] });
      expect(reordered.status).toBe(200);
      expect(await linkedIds(eqp.id)).toEqual([c]);
      expect(await versionOf(db, 'equipment', eqp.id)).toBe(1);
    });

    it('13V-8: two concurrent saves from one base set give one 200 and one 409', async () => {
      const eqp = await createEquipment();
      const sessions = await twoSessions();
      const targets = [[contactIds[0]!], [contactIds[1]!]];
      const results = await Promise.all(
        targets.map((ids, i) =>
          put(`${eqp.path}/contacts`, { contact_ids: ids, base_contact_ids: [] }, sessions[i]),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const winner = results.findIndex((r) => r.status === 200);
      expect(await linkedIds(eqp.id)).toEqual(targets[winner]);
    });

    it('13V-9: a missing or invalid base_contact_ids is 400', async () => {
      const eqp = await createEquipment();
      const path = `${eqp.path}/contacts`;
      for (const extra of [{}, { base_contact_ids: null }, { base_contact_ids: ['1'] }]) {
        const res = await put(path, { contact_ids: [contactIds[0]!], ...extra });
        const { status, code } = errorOf(res);
        expect({ status, code }).toEqual({ status: 400, code: 'VALIDATION_FAILED' });
      }
      expect(await linkedIds(eqp.id)).toEqual([]);
    });
  });

  it('13V-10: a PUT without prices keeps them at the same version when nothing else changes', async () => {
    const prices = {
      list_price: 1000.5,
      sales_price: 900,
      settlement_price: 800,
      cost_price: 700,
    };
    const eqp = await createEquipment(prices);
    const res = await put(eqp.path, { ...equipmentBody(eqp.serialNo), base_version: 1 });
    expect(res.status).toBe(200);
    const dto = res.body as EquipmentDetailDto;
    expect(dto.version).toBe(1);
    expectSafe(
      (Object.keys(prices) as (keyof typeof prices)[]).every((key) => dto[key] === prices[key]),
      'Omitted prices must be kept',
    );
  });
});
