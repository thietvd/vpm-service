import { isDeepStrictEqual } from 'node:util';
import type { AuditLogDto, Page } from '@vpm/shared';
import { asc, eq } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../web/e2e/helpers-core.js';
import { auditLog } from '../../src/modules/m1-platform/schema.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { EmailVisibilityService } from '../../src/modules/m5-tickets/email/email-visibility.service.js';
import { emailMessages } from '../../src/modules/m5-tickets/email/schema.js';
import { insertVisibilityMails, type VisibilityMails } from '../helpers/email-visibility-mails.js';
import { createAndLoginUser, insertTestCustomer, type LoggedInTestUser } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { awaitSensitiveRequest, createCustomRole } from '../helpers/writer-verification.js';

describe('Who may see a mail (#228)', { timeout: 60_000 }, () => {
  let testApp: TestApp;
  let visibility: EmailVisibilityService;
  let stations: VisibilityMails['stations'];
  let devices: VisibilityMails['devices'];
  let mailIds: VisibilityMails['mailIds'];

  beforeAll(async () => {
    testApp = await createTestApp();
    visibility = testApp.app.get(EmailVisibilityService, { strict: false });
    ({ stations, devices, mailIds } = await insertVisibilityMails(testApp.db, testApp.owner!));
    const stationIds = new Set(Object.values(stations));
    expect(Object.values(devices).filter((id) => stationIds.has(id))).toEqual([]);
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
      await addViewer('coord-b', 'COORD', { stationIds: [stations.B] });
      await addViewer('admin', 'ADMIN', { all_stations: true });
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

    describe('the device chosen by hand', () => {
      const HIDDEN = '***';
      const NOT_A_DEVICE = ['A1', '99999999999999999999'] as const;
      let a: string;
      let b: string;
      let deleted: string;

      // On the mail that everybody sees. The oldest row comes first.
      beforeAll(async () => {
        const { db } = testApp;
        a = String(devices.A1);
        b = String(devices.B);
        const customer = await insertTestCustomer(db, { name: 'Deleted Device Bank' });
        const [device] = await db
          .insert(equipment)
          .values({
            serial_no: 'VISIBILITY-DELETED',
            equipment_type: 'I60XL',
            customer_id: customer.id,
            station_id: stations.B,
          })
          .returning({ id: equipment.id });
        await db.delete(equipment).where(eq(equipment.id, device!.id));
        deleted = String(device!.id);
        const rows: [field: string, old_value: string | null, new_value: string | null][] = [
          ['manual_equipment_id', null, a],
          ['manual_equipment_id', a, b],
          ['manual_equipment_id', b, null],
          ['manual_equipment_id', ...NOT_A_DEVICE],
          ['reference_no', a, b],
          ['manual_equipment_id', deleted, null],
        ];
        await db.insert(auditLog).values(
          rows.map(([field, old_value, new_value], index) => ({
            entity: 'email_message',
            entity_id: String(mailIds.get(3)),
            field,
            old_value,
            new_value,
            user_id: null,
            at: new Date(`2026-12-17T0${index}:00:00Z`),
            source: 'WEB' as const,
          })),
        );
      });

      type Values = (string | null)[];
      const expectValues = async (viewer: string, wanted: Values[]) => {
        const page = await auditOf(viewer, 'entity=email_message', '2026-12-17');
        expect(page.total).toBe(wanted.length);
        const values = page.items.map((row) => [row.old_value, row.new_value]).reverse();
        expectSafe(isDeepStrictEqual(values, wanted), 'the values of the audit rows are different');
      };

      it.each<[viewer: string, chosen: () => Values[]]>([
        [
          'coord-b',
          () => [
            [null, HIDDEN],
            [HIDDEN, b],
            [b, null],
          ],
        ],
        [
          'coord-a',
          () => [
            [null, a],
            [a, HIDDEN],
            [HIDDEN, null],
          ],
        ],
        [
          'coord-none',
          () => [
            [null, HIDDEN],
            [HIDDEN, HIDDEN],
            [HIDDEN, null],
          ],
        ],
      ])('%s: hidden on its own side when it is at no station of the reader', (viewer, chosen) =>
        expectValues(viewer, [...chosen(), [HIDDEN, HIDDEN], [a, b], [HIDDEN, null]]),
      );

      it.each(['coord-all', 'admin'])('%s sees every station, so every value', (viewer) =>
        expectValues(viewer, [
          [null, a],
          [a, b],
          [b, null],
          [...NOT_A_DEVICE],
          [a, b],
          [deleted, null],
        ]),
      );

      it.each(['auditor-a', 'auditor-all'])('%s may not handle mails: no row', (viewer) =>
        expectValues(viewer, []),
      );
    });

    describe('#294 T04-12: email_review follows its mail', () => {
      const DAY = '2026-12-19';
      const NAMES = ['review-unmatched', 'review-a', 'review-b', 'review-station'];

      // The row a COORD of A must not see is the newest of the three. The `station` row has the same
      // entity_id as the mail at B.
      beforeAll(async () => {
        const rows: [name: string, entity: string, mail: number][] = [
          ['review-unmatched', 'email_review', 3],
          ['review-a', 'email_review', 1],
          ['review-station', 'station', 2],
          ['review-b', 'email_review', 2],
        ];
        for (const [hour, [name, entity, mail]] of rows.entries()) {
          const [row] = await testApp.db
            .insert(auditLog)
            .values({
              entity,
              entity_id: String(mailIds.get(mail)),
              field: 'correct',
              old_value: null,
              new_value: '{}',
              user_id: null,
              at: new Date(`${DAY}T0${hour}:00:00Z`),
              source: 'WEB',
            })
            .returning({ id: auditLog.id });
          rowIds.set(name, Number(row!.id));
        }
      });

      it.each([
        ['coord-a', ['review-a', 'review-unmatched']],
        ['coord-b', ['review-b', 'review-unmatched']],
        ['coord-none', ['review-unmatched']],
        ['coord-all', ['review-b', 'review-a', 'review-unmatched']],
        ['admin', ['review-b', 'review-a', 'review-unmatched']],
        ['auditor-a', []],
        ['auditor-all', []],
      ])('%s', async (viewer, names) => {
        const nameOf = (id: number) =>
          NAMES.find((name) => rowIds.get(name) === id) ?? 'another row';
        const seen = async (query: string) => {
          const page = await auditOf(viewer, query, DAY);
          return { total: page.total, rows: page.items.map(({ id }) => nameOf(id)) };
        };
        expect(await seen('entity=email_review')).toEqual({ total: names.length, rows: names });
        const everyEntity = names.includes('review-b')
          ? ['review-b', 'review-station', ...names.slice(1)]
          : ['review-station', ...names];
        expect(await seen('entity_id=')).toEqual({ total: everyEntity.length, rows: everyEntity });
      });
    });

    describe('#275: email_retention counts the mails of every station', () => {
      const DAY = '2026-12-18';
      const QUERIES = [
        ['no filter', 'entity_id='],
        ['its entity', 'entity=email_retention'],
        ['its entity and day', `entity=email_retention&entity_id=${DAY}`],
        ['its day only', `entity_id=${DAY}`],
      ] as const;

      // The `station` row has the same entity_id, so a filter that hides too much shows as well.
      beforeAll(async () => {
        for (const [entity, hour] of [
          ['station', 1],
          ['email_retention', 2],
        ] as const) {
          const [row] = await testApp.db
            .insert(auditLog)
            .values({
              entity,
              entity_id: DAY,
              field: null,
              old_value: null,
              new_value: '{"deleted":3,"failed":0}',
              user_id: null,
              at: new Date(`${DAY}T0${hour}:00:00Z`),
              source: 'SYSTEM',
            })
            .returning({ id: auditLog.id });
          rowIds.set(`retention-day-${entity}`, Number(row!.id));
        }
      });

      const seenBy = async (viewer: string) => {
        const seen: Record<string, { total: number; rows: string[] }> = {};
        for (const [name, query] of QUERIES) {
          const page = await auditOf(viewer, query, DAY);
          seen[name] = {
            total: page.total,
            rows: page.items.map(({ id }) =>
              id === rowIds.get('retention-day-station')
                ? 'station'
                : id === rowIds.get('retention-day-email_retention')
                  ? 'email_retention'
                  : 'another row',
            ),
          };
        }
        return seen;
      };

      it.each([
        ['auditor-all', 'may not handle mails'],
        ['auditor-a', 'may not handle mails'],
        ['coord-a', 'handles the mails of some stations'],
        ['coord-none', 'handles the mails of no station'],
      ])('%s %s: no row, and it is not counted', async (viewer) => {
        const none = { total: 0, rows: [] };
        const station = { total: 1, rows: ['station'] };
        expect(await seenBy(viewer)).toEqual({
          'no filter': station,
          'its entity': none,
          'its entity and day': none,
          'its day only': station,
        });
      });

      it.each(['coord-all', 'admin'])(
        '%s handles the mails of every station: sees it',
        async (viewer) => {
          const own = { total: 1, rows: ['email_retention'] };
          const both = { total: 2, rows: ['email_retention', 'station'] };
          expect(await seenBy(viewer)).toEqual({
            'no filter': both,
            'its entity': own,
            'its entity and day': own,
            'its day only': both,
          });
        },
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
