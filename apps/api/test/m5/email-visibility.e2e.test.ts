import type { AuditLogDto, Page } from '@vpm/shared';
import { asc, eq } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectExactIdSet } from '../../../web/e2e/helpers-core.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { EmailVisibilityService } from '../../src/modules/m5-tickets/email/email-visibility.service.js';
import {
  emailMessages,
  type EmailManualEditV1,
} from '../../src/modules/m5-tickets/email/schema.js';
import {
  createAndLoginUser,
  insertTestCustomer,
  insertTestStation,
  type LoggedInTestUser,
} from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { awaitSensitiveRequest, createCustomRole } from '../helpers/writer-verification.js';

const AT = new Date('2026-12-05T01:00:00.000Z');
const NOTHING_CORRECTED: EmailManualEditV1 = {
  v: 1,
  reference_no: null,
  fault_start_time: null,
  fault_description: null,
  tower: null,
  contact_name: null,
  contact_phone: null,
};

type DeviceName = 'A1' | 'B';
interface MailSpec {
  /** D: analysed. H: waits in the manual queue. B: refused by a person. */
  state: 'D' | 'H' | 'B';
  device?: DeviceName;
  manual?: DeviceName;
  head?: number;
}

/** Station A has the child A1; B stands alone. Numbers are used instead of ids. */
const MAILS: Record<number, MailSpec> = {
  1: { state: 'D', device: 'A1', head: 1 },
  2: { state: 'D', device: 'B', head: 2 },
  3: { state: 'H' },
  4: { state: 'D', head: 2 },
  5: { state: 'H', device: 'B', manual: 'A1', head: 5 },
  6: { state: 'H', device: 'A1', manual: 'B', head: 6 },
  7: { state: 'H', manual: 'A1', head: 7 },
  8: { state: 'D', head: 7 },
  9: { state: 'D', device: 'A1', head: 2 },
  // The first assignment has a device of A1 and one of B chosen by hand.
  10: { state: 'D', head: 6 },
  // Processed again and matched to B, so the device chosen by hand no longer counts.
  11: { state: 'D', device: 'B', manual: 'A1', head: 11 },
  12: { state: 'D', head: 11 },
  13: { state: 'B', manual: 'B' },
};
const STATES = {
  D: { state: 'DA_PHAN_TICH' },
  H: { state: 'HANG_DOI_TAY', reason: 'KHONG_TIM_THAY_THIET_BI' },
  B: {
    state: 'BO_QUA',
    reason: 'TU_CHOI_THU_CONG',
    ignored_at: AT,
    ignored_note: 'Test note',
  },
} as const;

describe('Who may see a mail (#228)', { timeout: 60_000 }, () => {
  let testApp: TestApp;
  let visibility: EmailVisibilityService;
  let stations: { A: number; A1: number; B: number };
  let devices: Record<DeviceName, number>;
  /** Id of each mail of `MAILS`, by its number. */
  const mailIds = new Map<number, number>();

  beforeAll(async () => {
    testApp = await createTestApp();
    const { db } = testApp;
    visibility = testApp.app.get(EmailVisibilityService, { strict: false });
    const a = await insertTestStation(db, { name: 'Mail A' });
    const a1 = await insertTestStation(db, { name: 'Mail A1', parent_id: a.id });
    const b = await insertTestStation(db, { name: 'Mail B' });
    stations = { A: a.id, A1: a1.id, B: b.id };
    const customer = await insertTestCustomer(db, { name: 'Mail Bank' });
    const addDevice = async (serial_no: string, station_id: number) => {
      const [row] = await db
        .insert(equipment)
        .values({ serial_no, equipment_type: 'I60XL', customer_id: customer.id, station_id })
        .returning({ id: equipment.id });
      return row!.id;
    };
    // The ids differ from every station id and mail number, so a mix-up cannot pass.
    await addDevice('SN-MAIL-UNUSED', a.id);
    devices = { A1: await addDevice('SN-MAIL-A1', a1.id), B: await addDevice('SN-MAIL-B', b.id) };

    for (const [number, spec] of Object.entries(MAILS)) {
      const [row] = await db
        .insert(emailMessages)
        .values({
          gmail_message_id: `file:visible-${number}.eml`,
          sender: '',
          subject: 'Test alert',
          received_at: AT,
          ...STATES[spec.state],
          equipment_id: spec.device ? devices[spec.device] : null,
          ...(spec.manual && {
            manual_equipment_id: devices[spec.manual],
            manual_edit: NOTHING_CORRECTED,
            manual_edited_at: AT,
          }),
        })
        .returning({ id: emailMessages.id });
      mailIds.set(Number(number), row!.id);
    }
    for (const [number, { head }] of Object.entries(MAILS)) {
      if (head !== undefined) {
        await db
          .update(emailMessages)
          .set({ head_email_id: mailIds.get(head)! })
          .where(eq(emailMessages.id, mailIds.get(Number(number))!));
      }
    }
  });

  afterAll(async () => {
    await testApp.close();
  });

  const m = alias(emailMessages, 'm');
  const h = alias(emailMessages, 'h');

  describe('T01-11: effective device and visibleCondition', () => {
    it('takes the first known device: by hand, of the mail, then the same of the first assignment', async () => {
      const rows = await testApp.db
        .select({ id: m.id, device: visibility.effectiveEquipmentId(m, h) })
        .from(m)
        .leftJoin(h, eq(h.id, m.head_email_id))
        .orderBy(asc(m.id));
      const nameOf = new Map<number | null, string | null>([
        [null, null],
        [devices.A1, 'A1'],
        [devices.B, 'B'],
      ]);
      expect(rows.map(({ device }) => nameOf.get(device))).toEqual([
        'A1', // 1
        'B', // 2
        null, // 3
        'B', // 4
        'A1', // 5
        'B', // 6
        'A1', // 7
        'A1', // 8
        'A1', // 9
        'B', // 10
        'B', // 11
        'B', // 12
        'B', // 13
      ]);
    });

    it.each([
      ['A with its child', () => [stations.A, stations.A1], [1, 3, 5, 7, 8, 9]],
      ['B', () => [stations.B], [2, 3, 4, 6, 10, 11, 12, 13]],
      ['no station', () => [], [3]],
    ])('%s sees exactly its mails', async (label, stationIds, expected) => {
      const rows = await testApp.db
        .select({ id: m.id })
        .from(m)
        .leftJoin(h, eq(h.id, m.head_email_id))
        .where(visibility.visibleCondition({ allStations: false, stationIds: stationIds() }, m, h));
      expectExactIdSet(
        rows.map(({ id }) => id),
        expected.map((number) => mailIds.get(number)!),
        `T01-11 ${label}`,
      );
    });

    it('"all stations" needs no condition', () => {
      expect(visibility.visibleCondition({ allStations: true, stationIds: [] }, m, h)).toBe(
        undefined,
      );
    });
  });

  it('T01-02: GET /me shows the email permissions of each role', async () => {
    const server = testApp.app.getHttpServer();
    const seen: Record<string, string[]> = {};
    for (const role of ['ADMIN', 'COORD', 'TEAM_LEAD', 'ENG']) {
      const user = await createAndLoginUser(testApp.db, server, {
        username: `me.${role.toLowerCase()}`,
        roleCodes: [role],
        all_stations: true,
      });
      const res = await awaitSensitiveRequest(
        'GET /me',
        request(server).get('/api/v1/me').set('Cookie', user.cookie),
      );
      expect(res.status).toBe(200);
      const { permissions } = res.body as { permissions: string[] };
      seen[role] = permissions.filter((permission) => permission.startsWith('email'));
    }
    expect(seen).toEqual({
      ADMIN: ['email.handle', 'email_template.manage'],
      COORD: ['email.handle'],
      TEAM_LEAD: [],
      ENG: [],
    });
  });

  describe('T01-08: GET /audit filters the rows of a mail', () => {
    const viewers = new Map<string, LoggedInTestUser>();
    /** Id of each audit row by name. */
    const rowIds = new Map<string, number>();

    beforeAll(async () => {
      const { db } = testApp;
      const server = testApp.app.getHttpServer();
      await createCustomRole(db, { code: 'MAILLESS_AUDITOR', permissions: ['audit.view'] });
      const addViewer = async (
        name: string,
        roleCode: string,
        scope: { all_stations?: boolean; stationIds?: number[] },
      ) => {
        viewers.set(
          name,
          await createAndLoginUser(db, server, {
            username: `mail.${name}`,
            roleCodes: [roleCode],
            ...scope,
          }),
        );
      };
      await addViewer('coord-a', 'COORD', { stationIds: [stations.A] });
      await addViewer('coord-none', 'COORD', { stationIds: [] });
      await addViewer('coord-all', 'COORD', { all_stations: true });
      await addViewer('auditor-all', 'MAILLESS_AUDITOR', { all_stations: true });
      await addViewer('auditor-a', 'MAILLESS_AUDITOR', { stationIds: [stations.A] });

      // The row a COORD of A must not see is the newest, so a filter after the count or after the
      // page is cut shows. The `station` row has the same entity_id as the mail at B.
      const rows: [name: string, entity: string, mail: number, at: string][] = [
        ['mail-a', 'email_message', 1, '2026-12-15T01:00:00Z'],
        ['mail-unmatched', 'email_message', 3, '2026-12-15T02:00:00Z'],
        ['other-entity', 'station', 2, '2026-12-15T03:00:00Z'],
        ['mail-b', 'email_message', 2, '2026-12-15T04:00:00Z'],
      ];
      for (const [name, entity, mail, at] of rows) {
        const [row] = await db
          .insert(auditLog)
          .values({
            entity,
            entity_id: String(mailIds.get(mail)),
            field: 'state',
            old_value: null,
            new_value: 'BO_QUA',
            user_id: null,
            at: new Date(at),
            source: 'SYSTEM',
          })
          .returning({ id: auditLog.id });
        rowIds.set(name, Number(row!.id));
      }
    });

    const auditOf = async (viewer: string, query: string, day = '2026-12-15') => {
      const res = await awaitSensitiveRequest(
        'GET /audit',
        request(testApp.app.getHttpServer())
          .get(`/api/v1/audit?from=${day}&to=${day}&${query}`)
          .set('Cookie', viewers.get(viewer)!.cookie),
      );
      expect(res.status).toBe(200);
      return res.body as Page<AuditLogDto>;
    };
    const idsOf = (names: string[]) => names.map((name) => rowIds.get(name)!);

    it.each([
      ['coord-a', ['mail-unmatched', 'mail-a'], 2],
      ['coord-none', ['mail-unmatched'], 1],
      ['coord-all', ['mail-b', 'mail-unmatched', 'mail-a'], 3],
      ['auditor-all', [], 0],
      ['auditor-a', [], 0],
    ])('%s, entity=email_message', async (viewer, names, total) => {
      const page = await auditOf(viewer, 'entity=email_message');
      expect(page.total).toBe(total);
      expectExactIdSet(
        page.items.map(({ id }) => id),
        idsOf(names),
        `T01-08 ${viewer}`,
        { ordered: true },
      );
    });

    it.each([
      ['coord-a', ['other-entity', 'mail-unmatched', 'mail-a'], 3],
      ['coord-all', ['mail-b', 'other-entity', 'mail-unmatched', 'mail-a'], 4],
      ['auditor-all', ['other-entity'], 1],
    ])('%s, without a filter: other entities stay', async (viewer, names, total) => {
      const page = await auditOf(viewer, 'entity_id=');
      expect(page.total).toBe(total);
      expectExactIdSet(
        page.items.map(({ id }) => id),
        idsOf(names),
        `T01-08 ${viewer}, every entity`,
        { ordered: true },
      );
    });

    it('coord-a, one row per page: the first page holds a visible row', async () => {
      const page = await auditOf('coord-a', 'entity=email_message&page_size=1');
      expect(page.total).toBe(2);
      expectExactIdSet(
        page.items.map(({ id }) => id),
        idsOf(['mail-unmatched']),
        'T01-08 coord-a, first page',
      );
    });

    it('a mail that no longer exists is hidden from a station scope only', async () => {
      await testApp.db.insert(auditLog).values({
        entity: 'email_message',
        entity_id: '999999',
        field: 'state',
        old_value: null,
        new_value: 'BO_QUA',
        user_id: null,
        at: new Date('2026-12-16T01:00:00Z'),
        source: 'SYSTEM',
      });
      const totalOf = async (viewer: string) =>
        (await auditOf(viewer, 'entity_id=999999', '2026-12-16')).total;
      expect([await totalOf('coord-a'), await totalOf('coord-all')]).toEqual([0, 1]);
    });
  });
});
