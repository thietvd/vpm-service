import { and, eq, sql } from 'drizzle-orm';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import type { Db } from '../../src/db/client.js';
import { extractRows } from '../../src/db/pg-utils.js';
import { catalogs, teams, users } from '../../src/modules/m1-platform/schema.js';
import { branches, contacts } from '../../src/modules/m2-customers/schema.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { slaLevels } from '../../src/modules/m4-sla-config/schema.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { sendJson } from '../helpers/record-version.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { getAuditRowsAfter, getMaxAuditId } from '../helpers/writer-verification.js';

type AuditLine = [
  entity: string,
  entityId: number,
  field: string,
  oldValue: string | null,
  newValue: string | null,
];

/** Compares every audit row after `afterId`, whatever its entity. The order of rows is free. */
async function expectAuditRows(
  db: Db,
  afterId: number,
  userId: number,
  expected: AuditLine[],
  label: string,
): Promise<void> {
  const rows = await awaitSensitiveDb('read audit', getAuditRowsAfter(db, afterId));
  const actual = rows.map((row) =>
    JSON.stringify([
      row.entity,
      row.entity_id,
      row.field,
      row.old_value,
      row.new_value,
      row.user_id,
      row.source,
    ]),
  );
  const wanted = expected.map(([entity, entityId, field, oldValue, newValue]) =>
    JSON.stringify([entity, String(entityId), field, oldValue, newValue, userId, 'WEB']),
  );
  expect(rows.length, `${label}: number of audit rows`).toBe(expected.length);
  expectSafeEqual(actual.sort(), wanted.sort(), 'audit rows differ (values withheld)');
}

/** Now by the clock of the application, which is the one that writes `at` (`audit.service.ts`). */
function appNow(): string {
  return new Date().toISOString();
}

/** Counts the audit rows after `afterId` before, inside and after the window, in the database. */
async function auditAgainstWindow(db: Db, afterId: number, from: string, to: string) {
  const res = await db.execute<{ early: number; inside: number; late: number }>(sql`
    SELECT
      COUNT(*) FILTER (WHERE "at" < ${from}::timestamptz)::int AS early,
      COUNT(*) FILTER (WHERE "at" BETWEEN ${from}::timestamptz AND ${to}::timestamptz)::int AS inside,
      COUNT(*) FILTER (WHERE "at" > ${to}::timestamptz)::int AS late
    FROM "audit_log" WHERE id > ${afterId}
  `);
  return extractRows<{ early: number; inside: number; late: number }>(res)[0]!;
}

interface CatalogUse {
  group: string;
  code: string;
  /** Field of the record that holds the code. */
  field: string;
  record: 'branch' | 'contact' | 'equipment';
}

/**
 * The only fields that a save of a new name may change. The name field comes first.
 * No response of these records carries `updated_by`.
 */
const CHANGED_BY_SAVE: Record<CatalogUse['record'], readonly string[]> = {
  branch: ['name', 'version', 'updated_at'],
  contact: ['name', 'version', 'updated_at'],
  equipment: ['serial_no', 'version', 'updated_at'],
};

function keptBySave(use: CatalogUse, record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(record).filter(([key]) => !CHANGED_BY_SAVE[use.record].includes(key)),
  );
}

/**
 * New values for the fields that an update keeps when it leaves them out (#166). Each one differs
 * from the others and from the value sent on create.
 */
const KEPT_WHEN_NOT_SENT: Record<string, unknown> = {
  bios_password: 'EvidenceBios#2027',
  list_price: 201,
  sales_price: 202,
  settlement_price: 203,
  cost_price: 204,
};

function withoutKept(body: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(body).filter(([key]) => !(key in KEPT_WHEN_NOT_SENT)));
}

/** Every field of a record that takes a code from a catalog group. */
const CATALOG_USES: CatalogUse[] = [
  { group: 'BRANCH_TYPE', code: 'TEST', field: 'type', record: 'branch' },
  { group: 'GENDER', code: 'FEMALE', field: 'gender', record: 'contact' },
  { group: 'EQUIPMENT_TYPE', code: 'CM400', field: 'equipment_type', record: 'equipment' },
  { group: 'EQUIPMENT_STATUS', code: 'DEMO', field: 'equipment_status', record: 'equipment' },
  { group: 'SERVICE_STATUS', code: 'OUT_OF_SERVICE', field: 'service_status', record: 'equipment' },
  { group: 'OS', code: 'WIN_7', field: 'os', record: 'equipment' },
];

describe('M1 evidence: audit log and catalog (#345, #342)', { timeout: 20_000 }, () => {
  let testApp: TestApp;
  let server: Server;
  let admin: LoggedInTestUser;
  let stationId: number;
  let customerId: number;
  let equipmentBranchId: number;
  let slaLevelId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    server = testApp.app.getHttpServer();
    // Every id that a record stores comes from its own range, so one saved as another shows.
    for (const [index, table] of ['station', 'customer', 'branch', 'sla_level'].entries()) {
      await testApp.owner!.db.execute(
        sql`SELECT setval(pg_get_serial_sequence(${table}, 'id'), ${(index + 1) * 1000}::int)`,
      );
    }
    stationId = (await insertTestStation(testApp.db, { name: 'EV Audit HN' })).id;
    customerId = (await insertTestCustomer(testApp.db, { name: 'EV Bank' })).id;
    const [branch] = await testApp.db
      .insert(branches)
      .values({ customer_id: customerId, name: 'EV Equipment Branch' })
      .returning({ id: branches.id });
    equipmentBranchId = branch!.id;
    const [slaLevel] = await testApp.db
      .insert(slaLevels)
      .values({ name: 'EV SLA', active: true })
      .returning({ id: slaLevels.id });
    slaLevelId = slaLevel!.id;
    admin = await createAndLoginUser(testApp.db, server, {
      username: 'ev.audit.admin',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('EV-05a: the at of every audit row lies between the application clock before and after the action', async () => {
    const startCreate = await getMaxAuditId(testApp.db);
    const beforeCreate = appNow();
    const created = await sendJson(server, admin, 'post', '/stations', {
      parent_id: null,
      name: 'EV Window',
      type: 'OPT',
      province: 'Hà Nội',
      city: null,
      active: true,
    });
    const afterCreate = appNow();
    expect(created.status).toBe(201);
    // name, type, province, active
    expect(
      await auditAgainstWindow(testApp.db, startCreate, beforeCreate, afterCreate),
      'create',
    ).toEqual({ early: 0, inside: 4, late: 0 });

    const { id } = created.body as { id: number };
    const startUpdate = await getMaxAuditId(testApp.db);
    const beforeUpdate = appNow();
    const updated = await sendJson(server, admin, 'put', `/stations/${id}`, {
      parent_id: null,
      name: 'EV Window Renamed',
      type: 'BRANCH',
      province: 'Hà Nội',
      city: null,
      active: true,
      base_version: 1,
    });
    const afterUpdate = appNow();
    expect(updated.status).toBe(200);
    // name, type
    expect(
      await auditAgainstWindow(testApp.db, startUpdate, beforeUpdate, afterUpdate),
      'update',
    ).toEqual({ early: 0, inside: 2, late: 0 });
  });

  it('EV-05b: creating catalog codes writes one audit row for every field of every new code', async () => {
    const auditStart = await getMaxAuditId(testApp.db);
    const res = await sendJson(server, admin, 'put', '/catalog/EQUIPMENT_TYPE', {
      items: [
        {
          code: 'EV_MODEL_A',
          parent_code: 'CRS',
          label_vi: 'Mẫu A',
          label_en: 'Model A',
          sort: 901,
          active: true,
        },
        {
          code: 'EV_MODEL_B',
          parent_code: null,
          label_vi: 'Mẫu B',
          label_en: 'Model B',
          sort: 0,
          active: false,
        },
      ],
    });
    expect(res.status).toBe(200);
    const items = res.body as Array<{ id: number; code: string }>;
    const idOf = (code: string) => items.find((item) => item.code === code)!.id;
    const a = idOf('EV_MODEL_A');
    const b = idOf('EV_MODEL_B');

    await expectAuditRows(
      testApp.db,
      auditStart,
      admin.id,
      [
        ['catalog', a, 'group', null, 'EQUIPMENT_TYPE'],
        ['catalog', a, 'code', null, 'EV_MODEL_A'],
        ['catalog', a, 'parent_code', null, 'CRS'],
        ['catalog', a, 'label_vi', null, 'Mẫu A'],
        ['catalog', a, 'label_en', null, 'Model A'],
        ['catalog', a, 'sort', null, '901'],
        ['catalog', a, 'active', null, 'true'],
        ['catalog', b, 'group', null, 'EQUIPMENT_TYPE'],
        ['catalog', b, 'code', null, 'EV_MODEL_B'],
        ['catalog', b, 'label_vi', null, 'Mẫu B'],
        ['catalog', b, 'label_en', null, 'Model B'],
        ['catalog', b, 'sort', null, '0'],
        ['catalog', b, 'active', null, 'false'],
      ],
      'create catalog codes',
    );
  });

  it('EV-05c: creating and editing a team writes every changed field with its old and new value', async () => {
    const person = (username: string, roleCode: string) =>
      createAndLoginUser(testApp.db, server, {
        username,
        roleCodes: [roleCode],
        stationIds: [stationId],
      });
    const leadA = await person('ev.lead.a', 'TEAM_LEAD');
    const leadB = await person('ev.lead.b', 'TEAM_LEAD');
    const leaves = await person('ev.member.a', 'ENG');
    const stays = await person('ev.member.b', 'ENG');
    const leavesToo = await person('ev.member.c', 'ENG');
    const joins = await person('ev.member.d', 'ENG');
    // The service stores the ids in ascending order; these four are created in that order.
    const first = `[${leaves.id},${stays.id},${leavesToo.id}]`;
    const second = `[${stays.id},${joins.id}]`;

    const createStart = await getMaxAuditId(testApp.db);
    const created = await sendJson(server, admin, 'post', '/teams', {
      station_id: stationId,
      name: 'EV Team',
      lead_user_id: leadA.id,
      active: true,
    });
    expect(created.status).toBe(201);
    const { id } = created.body as { id: number };
    await expectAuditRows(
      testApp.db,
      createStart,
      admin.id,
      [
        ['team', id, 'station_id', null, String(stationId)],
        ['team', id, 'name', null, 'EV Team'],
        ['team', id, 'lead_user_id', null, String(leadA.id)],
        ['team', id, 'active', null, 'true'],
      ],
      'create team',
    );

    // The one who joins last still belongs to a closed team, so its old value is an id, not null.
    const [closedTeam] = await testApp.db
      .insert(teams)
      .values({ station_id: stationId, name: 'EV Closed', lead_user_id: leadA.id, active: false })
      .returning({ id: teams.id });
    await testApp.db.update(users).set({ team_id: closedTeam!.id }).where(eq(users.id, joins.id));

    // Each edit changes one thing only, so none of them is saved thanks to another change.
    const body = {
      name: 'EV Team',
      lead_user_id: leadA.id,
      active: true,
      member_ids: [] as number[],
    };
    const edits: Array<[label: string, change: Partial<typeof body>, expected: AuditLine[]]> = [
      ['rename', { name: 'EV Team 2' }, [['team', id, 'name', 'EV Team', 'EV Team 2']]],
      [
        'change the lead',
        { lead_user_id: leadB.id },
        [['team', id, 'lead_user_id', String(leadA.id), String(leadB.id)]],
      ],
      [
        'add members',
        { member_ids: [leaves.id, stays.id, leavesToo.id] },
        [
          ['team', id, 'member_ids', '[]', first],
          ['user', leaves.id, 'team_id', null, String(id)],
          ['user', stays.id, 'team_id', null, String(id)],
          ['user', leavesToo.id, 'team_id', null, String(id)],
        ],
      ],
      ['close', { active: false }, [['team', id, 'active', 'true', 'false']]],
      [
        'swap members',
        { member_ids: [stays.id, joins.id] },
        [
          ['team', id, 'member_ids', first, second],
          ['user', leaves.id, 'team_id', String(id), null],
          ['user', leavesToo.id, 'team_id', String(id), null],
          ['user', joins.id, 'team_id', String(closedTeam!.id), String(id)],
        ],
      ],
      [
        'remove every member',
        { member_ids: [] },
        [
          ['team', id, 'member_ids', second, '[]'],
          ['user', stays.id, 'team_id', String(id), null],
          ['user', joins.id, 'team_id', String(id), null],
        ],
      ],
    ];
    for (const [index, [label, change, expected]] of edits.entries()) {
      Object.assign(body, change);
      const start = await getMaxAuditId(testApp.db);
      const edited = await sendJson(server, admin, 'put', `/teams/${id}`, {
        ...body,
        base_version: index + 1,
      });
      expect(edited.status, label).toBe(200);
      await expectAuditRows(testApp.db, start, admin.id, expected, label);
    }
  });

  /**
   * Create body of a record. Every field that the create schema lets a caller write has its own
   * value, so a save that drops or mixes up one of them shows. The code under test replaces the
   * default of its field; the other codes stay active.
   */
  function recordBody(use: CatalogUse, name: string): Record<string, unknown> {
    const base = {
      branch: {
        name,
        address: 'EV Branch Address',
        type: 'ONSITE',
        cit_company: 'EV CIT Company',
        latitude: 21.028511,
        longitude: 105.804817,
      },
      contact: {
        name,
        gender: 'MALE',
        title: 'EV Title',
        duty: 'EV Duty',
        office_phone: '0900000502',
        mobile_phone: '0900000501',
        home_phone: '0900000503',
        email: 'ev.record@example.com',
      },
      equipment: {
        serial_no: name,
        terminal_no: 'EV-TERMINAL',
        equipment_type: 'I60XL',
        model: 'EV Model',
        manufacturer: 'EV Manufacturer',
        distributor: 'EV Distributor',
        customer_id: customerId,
        branch_id: equipmentBranchId,
        station_id: stationId,
        equipment_status: 'IN_USE',
        service_status: 'IN_SERVICE',
        sla_level_id: slaLevelId,
        contract_no: 'EV-CONTRACT',
        install_date: '2026-01-02',
        service_date: '2026-01-03',
        relocation_date: '2026-01-04',
        manufacture_date: '2025-11-05',
        ship_date: '2025-12-06',
        warranty_start: '2026-02-07',
        warranty_end: '2027-02-08',
        software_version: 'EV-SOFTWARE',
        firmware_version: 'EV-FIRMWARE',
        os: 'WIN_10',
        os_version: 'EV-OS-VERSION',
        note: 'EV Note',
        bios_password: 'EvidenceBios#2026',
        list_price: 101,
        sales_price: 102,
        settlement_price: 103,
        cost_price: 104,
      },
    }[use.record];
    return { ...base, [use.field]: use.code };
  }

  function collectionPath(use: CatalogUse): string {
    return {
      branch: `/customers/${customerId}/branches`,
      contact: `/customers/${customerId}/contacts`,
      equipment: '/equipment',
    }[use.record];
  }

  async function readRecord(use: CatalogUse, id: number): Promise<Record<string, unknown>> {
    const path = use.record === 'equipment' ? `/equipment/${id}` : collectionPath(use);
    const res = await sendJson(server, admin, 'get', path);
    expect(res.status).toBe(200);
    if (use.record === 'equipment') {
      // The detail only says whether there is a BIOS password; its value has its own route.
      const bios = await sendJson(server, admin, 'get', `/equipment/${id}/bios-password`);
      expect(bios.status).toBe(200);
      return { ...(res.body as object), ...(bios.body as object) };
    }
    const list = (
      use.record === 'branch' ? res.body : (res.body as { items: unknown }).items
    ) as Array<Record<string, unknown>>;
    return list.find((item) => item['id'] === id)!;
  }

  async function countRecords(use: CatalogUse): Promise<number> {
    const table = { branch: branches, contact: contacts, equipment }[use.record];
    return testApp.db.$count(table);
  }

  it.each(CATALOG_USES)(
    'EV-06: a deactivated $group code is refused for a new record but kept by an old $record',
    async (use) => {
      const path = collectionPath(use);
      const sent = recordBody(use, `EV-OLD-${use.group}`);
      const old = await sendJson(server, admin, 'post', path, sent);
      expect(old.status, 'the code is accepted while it is active').toBe(201);
      const { id } = old.body as { id: number };
      const before = await readRecord(use, id);
      expectSafeEqual(
        Object.fromEntries(Object.keys(sent).map((key) => [key, before[key]])),
        sent,
        'every field sent on create must be stored as sent',
      );

      const [item] = await testApp.db
        .select()
        .from(catalogs)
        .where(and(eq(catalogs.group, use.group), eq(catalogs.code, use.code)));
      const deactivated = await sendJson(server, admin, 'put', `/catalog/${use.group}`, {
        items: [
          {
            code: item!.code,
            parent_code: item!.parent_code,
            label_vi: item!.label_vi,
            label_en: item!.label_en,
            sort: item!.sort,
            active: false,
          },
        ],
      });
      expect(deactivated.status).toBe(200);

      const countBefore = await countRecords(use);
      const refused = await sendJson(
        server,
        admin,
        'post',
        path,
        recordBody(use, `EV-NEW-${use.group}`),
      );
      expect(refused.status).toBe(422);
      expectSafe(
        (refused.body as { code?: unknown }).code === 'CATALOG_CODE_INACTIVE',
        'a new record must be refused with CATALOG_CODE_INACTIVE (body withheld)',
      );
      expect(await countRecords(use), 'a refused record is not stored').toBe(countBefore);

      const afterDeactivation = await readRecord(use, id);
      expectSafeEqual(afterDeactivation[use.field], use.code, 'read after deactivation');
      expectSafeEqual(afterDeactivation, before, 'deactivation must not change the old record');
      const saved = await sendJson(server, admin, 'put', `${path}/${id}`, {
        ...withoutKept(recordBody(use, `EV-SAVED-${use.group}`)),
        base_version: 1,
      });
      expect(saved.status, 'the old record can still be saved').toBe(200);
      const reread = await readRecord(use, id);
      expectSafeEqual(reread[use.field], use.code, 'read after saving');
      const nameField = CHANGED_BY_SAVE[use.record][0]!;
      expectSafeEqual(reread[nameField], `EV-SAVED-${use.group}`, 'the other change was saved');
      expectSafeEqual(
        [before['version'], reread['version']],
        [1, 2],
        'the save must raise the version by exactly 1',
      );
      expectSafeEqual(
        keptBySave(use, reread),
        keptBySave(use, before),
        'a save of the name must keep every other field',
      );

      // One field at a time, so none of them is saved thanks to another change. The code that writes
      // them does not depend on the catalog group, so one group is enough.
      if (use.group === 'EQUIPMENT_TYPE') {
        // From here on the name stays too: only the field that is sent, `version` and `updated_at`.
        const expected = { ...reread };
        for (const [index, [field, value]] of Object.entries(KEPT_WHEN_NOT_SENT).entries()) {
          const savedAgain = await sendJson(server, admin, 'put', `${path}/${id}`, {
            ...withoutKept(recordBody(use, `EV-SAVED-${use.group}`)),
            [field]: value,
            base_version: index + 2,
          });
          expect(savedAgain.status, `the old record can be saved with a new ${field}`).toBe(200);
          expected[field] = value;
          const now = await readRecord(use, id);
          expected['version'] = index + 3;
          expected['updated_at'] = now['updated_at'];
          expectSafeEqual(now, expected, 'only the field that is sent may change');
        }
      }
    },
  );
});
