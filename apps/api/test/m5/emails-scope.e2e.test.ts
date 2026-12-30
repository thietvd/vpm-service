import { isDeepStrictEqual } from 'node:util';
import {
  listEmailMessagesQuerySchema,
  listEmailQueueQuerySchema,
  type EmailDetailDto,
  type EmailEquipmentDto,
  type EmailListItemDto,
  type Page,
} from '@vpm/shared';
import { and, eq } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../web/e2e/helpers-core.js';
import { ApiError } from '../../src/common/errors.js';
import type { WriteCaller } from '../../src/common/request-context.js';
import { rolePermissions, roles, userSessions } from '../../src/modules/m1-platform/schema.js';
import { equipment } from '../../src/modules/m3-equipment/schema.js';
import { EmailQueryService } from '../../src/modules/m5-tickets/email/email-query.service.js';
import { emlKeyOf } from '../../src/storage/eml-store.js';
import {
  insertVisibilityMails,
  VISIBILITY_MAIL_NUMBERS,
  type VisibilityMails,
} from '../helpers/email-visibility-mails.js';
import { MemoryEmlStore } from '../helpers/memory-eml-store.js';
import { createAndLoginUser, type LoggedInTestUser } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { awaitSensitiveRequest } from '../helpers/writer-verification.js';

const UNKNOWN_ID = 999_999;
type Viewer = 'a' | 'b' | 'all' | 'none' | 'eng';

/** Numbers of the mails each coordinator sees, written by hand from the table of Task 01. */
const VISIBLE: [viewer: Viewer, all: number[], waiting: number[], edited: number[]][] = [
  ['a', [1, 3, 5, 7, 8, 9], [3], [5, 7]],
  ['b', [2, 3, 4, 6, 10, 11, 12, 13], [3], [6]],
  ['all', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13], [3], [5, 6, 7]],
  ['none', [3], [3], []],
];

describe('Who sees which mail through the API (#229)', { timeout: 60_000 }, () => {
  const store = new MemoryEmlStore();
  const viewers = new Map<Viewer, LoggedInTestUser>();
  let testApp: TestApp;
  let mails: VisibilityMails;

  beforeAll(async () => {
    testApp = await createTestApp({ emlStore: store });
    const { db } = testApp;
    mails = await insertVisibilityMails(db, testApp.owner!, (number, sourceId, receivedAt) => {
      const key = emlKeyOf(sourceId, receivedAt);
      store.stored.set(key, Buffer.from(`Content-Type: text/plain\r\n\r\nbody ${number}\r\n`));
      return key;
    });
    const { A, B } = mails.stations;
    const addViewer = async (
      name: Viewer,
      scope: { all_stations?: boolean; stationIds?: number[] },
    ) => {
      viewers.set(
        name,
        await createAndLoginUser(db, testApp.app.getHttpServer(), {
          username: `mailbox.${name}`,
          roleCodes: [name === 'eng' ? 'ENG' : 'COORD'],
          ...scope,
        }),
      );
    };
    await addViewer('a', { stationIds: [A] });
    await addViewer('b', { stationIds: [B] });
    await addViewer('all', { all_stations: true });
    await addViewer('none', { stationIds: [] });
    await addViewer('eng', { all_stations: true });
  });

  afterAll(async () => {
    await testApp.close();
  });

  const get = (viewer: Viewer | null, path: string) =>
    awaitSensitiveRequest(
      'GET a mail',
      request(testApp.app.getHttpServer())
        .get(`/api/v1/emails${path}`)
        .set('Cookie', viewer === null ? '' : viewers.get(viewer)!.cookie),
    );
  const idOf = (number: number) => mails.mailIds.get(number)!;
  const listed = async (viewer: Viewer, path: string) => {
    const res = await get(viewer, path);
    expect(res.status).toBe(200);
    return res.body as Page<EmailListItemDto>;
  };
  const expectMails = async (viewer: Viewer, path: string, numbers: number[], label: string) => {
    const { items, total } = await listed(viewer, path);
    expectExactIdSet(
      items.map(({ id }) => id),
      numbers.map(idOf),
      label,
    );
    expect(total).toBe(numbers.length);
  };
  /** Numbers of the mails that answer 200; every other one must answer 404. */
  const openable = async (viewer: Viewer, suffix: string) => {
    const open: number[] = [];
    for (const number of VISIBILITY_MAIL_NUMBERS) {
      const res = await get(viewer, `/${idOf(number)}${suffix}`);
      const { status } = res;
      const body = res.body as unknown;
      expect([200, 404]).toContain(status);
      if (status === 200) {
        open.push(number);
        const isRight =
          suffix === '/source'
            ? isDeepStrictEqual(body, {
                blocks: [{ kind: 'text', lines: [`body ${number}`] }],
                truncated: false,
              })
            : (body as EmailDetailDto).id === idOf(number);
        expectSafe(isRight, 'the answer is about another mail');
      }
    }
    return open;
  };

  describe('T02-01: the same mails through every route', () => {
    it.each(VISIBLE)('%s: GET /emails', async (viewer, all) => {
      await expectMails(viewer, '?page_size=100', all, 'T02-01 list');
    });

    it.each(VISIBLE)('%s: GET /emails/queue', async (viewer, _all, waiting, edited) => {
      await expectMails(viewer, '/queue?page_size=100', waiting, 'T02-01 queue');
      await expectMails(viewer, '/queue?page_size=100&handled=true', edited, 'T02-01 edited');
    });

    // Every mail has this text, so only the scope tells them apart.
    it.each(VISIBLE)('%s: a search finds nothing more', async (viewer, all, waiting, edited) => {
      const search = 'q=test+alert&page_size=100';
      await expectMails(viewer, `?${search}`, all, 'T02-05 search');
      await expectMails(viewer, `/queue?${search}`, waiting, 'T02-05 search in the queue');
      await expectMails(viewer, `/queue?${search}&handled=true`, edited, 'T02-05 search, edited');
    });

    it.each(VISIBLE)('%s: GET /emails/{id}', async (viewer, all) => {
      expect(await openable(viewer, '')).toEqual(all);
    });

    it.each(VISIBLE)('%s: GET /emails/{id}/source', async (viewer, all) => {
      expect(await openable(viewer, '/source')).toEqual(all);
    });

    it('names the device that decides, and where it comes from', async () => {
      const { items } = await listed('all', '?page_size=100');
      const byId = new Map(items.map((item) => [item.id, item]));
      const nameOf = new Map(Object.entries(mails.devices).map(([name, id]) => [id, name]));
      const actual = VISIBILITY_MAIL_NUMBERS.map((number) => {
        const { equipment: device, equipment_from: from } = byId.get(idOf(number))!;
        return [number, device && nameOf.get(device.id), device?.station.name ?? null, from];
      });
      const expected = [
        [1, 'A1', 'Mail A1', 'MAIL'],
        [2, 'B', 'Mail B', 'MAIL'],
        [3, null, null, null],
        [4, 'B', 'Mail B', 'INCIDENT'],
        [5, 'A1', 'Mail A1', 'MANUAL'],
        [6, 'B', 'Mail B', 'MANUAL'],
        [7, 'A1', 'Mail A1', 'MANUAL'],
        [8, 'A1', 'Mail A1', 'INCIDENT'],
        [9, 'A1', 'Mail A1', 'MAIL'],
        [10, 'B', 'Mail B', 'INCIDENT'],
        [11, 'B', 'Mail B', 'MAIL'],
        [12, 'B', 'Mail B', 'INCIDENT'],
        [13, 'B', 'Mail B', 'MANUAL'],
      ];
      expect(actual.length).toBe(expected.length);
      // Only the numbers of the wrong mails are printed.
      const wrong = expected.filter((row, i) => !isDeepStrictEqual(actual[i], row));
      expect(wrong.map(([number]) => number)).toEqual([]);
    });
  });

  it('T02-02: a mail follows its device to another station', async () => {
    const { stations, devices } = mails;
    const moveTo = (station_id: number) =>
      testApp.db.update(equipment).set({ station_id }).where(eq(equipment.id, devices.A1));
    await moveTo(stations.B);
    try {
      await expectMails('a', '?page_size=100', [3], 'T02-02 the old station');
      await expectMails('b', '?page_size=100', VISIBILITY_MAIL_NUMBERS, 'T02-02 the new station');
      const edited = '/queue?page_size=100&handled=true';
      await expectMails('a', edited, [], 'T02-02 the queue of the old station');
      await expectMails('b', edited, [5, 6, 7], 'T02-02 the queue of the new station');
      for (const suffix of ['', '/source']) {
        const fromOld = await get('a', `/${idOf(1)}${suffix}`);
        const fromNew = await get('b', `/${idOf(1)}${suffix}`);
        expect([suffix, fromOld.status, fromNew.status]).toEqual([suffix, 404, 200]);
      }
    } finally {
      await moveTo(stations.A1);
    }
  });

  describe('T02-03: permission', () => {
    const routes = () => ['', '/queue', `/${idOf(3)}`, `/${idOf(3)}/source`];
    const statuses = async (viewer: Viewer | null, paths: string[]) => {
      const found: number[] = [];
      for (const path of paths) {
        found.push((await get(viewer, path)).status);
      }
      return found;
    };
    const coordPermission = async () => {
      const [role] = await testApp.db.select().from(roles).where(eq(roles.code, 'COORD'));
      return and(
        eq(rolePermissions.role_id, role!.id),
        eq(rolePermissions.permission, 'email.handle'),
      );
    };

    it('401 without a session, 403 for ENG, 200 for COORD', async () => {
      expect(await statuses(null, routes())).toEqual([401, 401, 401, 401]);
      expect(await statuses('eng', routes())).toEqual([403, 403, 403, 403]);
      expect(await statuses('a', routes())).toEqual([200, 200, 200, 200]);
    });

    it('the route itself needs the permission: 403 comes before the check of the input', async () => {
      const invalid = ['?page=0', '/queue?page=0', '/x', '/x/source'];
      expect(await statuses('eng', invalid)).toEqual([403, 403, 403, 403]);
      expect(await statuses('a', invalid)).toEqual([400, 400, 400, 400]);
    });

    it('403 as soon as the role loses the permission', async () => {
      const where = await coordPermission();
      const removed = await testApp.db.delete(rolePermissions).where(where).returning();
      expect(removed.length).toBe(1);
      try {
        expect(await statuses('a', routes())).toEqual([403, 403, 403, 403]);
      } finally {
        await testApp.db.insert(rolePermissions).values(removed);
      }
      expect(await statuses('a', routes())).toEqual([200, 200, 200, 200]);
    });

    it('the service checks it again in the transaction that reads', async () => {
      const service = testApp.app.get(EmailQueryService, { strict: false });
      const { id: userId } = viewers.get('eng')!;
      const [session] = await testApp.db
        .select({ id: userSessions.id })
        .from(userSessions)
        .where(eq(userSessions.user_id, userId))
        .limit(1);
      const caller: WriteCaller = {
        userId,
        sessionId: session!.id,
        actor: { userId, source: 'WEB' },
      };
      const statusOf = async (read: Promise<unknown>) => {
        try {
          await read;
          return 200;
        } catch (err) {
          return err instanceof ApiError ? err.status : 500;
        }
      };
      expect([
        await statusOf(service.list(listEmailMessagesQuerySchema.parse({}), caller)),
        await statusOf(service.listQueue(listEmailQueueQuerySchema.parse({}), caller)),
        await statusOf(service.getById(idOf(3), caller)),
        await statusOf(service.getSource(idOf(3), caller)),
      ]).toEqual([403, 403, 403, 403]);
    });
  });

  it.each(['', '/source'])(
    'T02-04: a mail outside the scope answers like one that does not exist (%s)',
    async (suffix) => {
      const outside = await get('a', `/${idOf(2)}${suffix}`);
      const unknown = await get('a', `/${UNKNOWN_ID}${suffix}`);
      expect([outside.status, unknown.status]).toEqual([404, 404]);
      expectSafe(isDeepStrictEqual(outside.body, unknown.body), 'the two answers differ');
      expectSafe(
        isDeepStrictEqual(unknown.body, { code: 'NOT_FOUND', message: 'Email not found' }),
        'not the fixed answer',
      );
    },
  );

  it('T02-12: GET /emails/queue is not read as an id', async () => {
    const res = await get('a', '/queue');
    expect(res.status).toBe(200);
    expectSafe(Array.isArray((res.body as Page<EmailListItemDto>).items), 'not a page');
  });

  it('T02-15: the device chosen by hand is hidden when it is at a station of someone else', async () => {
    // Mail 11 matched B by itself after a person had chosen A1.
    const expectDevice = async (viewer: Viewer, device: EmailEquipmentDto | null) => {
      const res = await get(viewer, `/${idOf(11)}`);
      expect(res.status).toBe(200);
      const { manual } = res.body as EmailDetailDto;
      expectSafe(manual !== null, 'the change by hand is missing');
      // Not `?.` or `??`: a missing key must not pass as null.
      expectSafe(isDeepStrictEqual(manual!.equipment, device), 'the device is different');
      expect(manual!.equipment_hidden).toBe(device === null);
      expectSafe(res.text.includes('SN-MAIL-A1') === (device !== null), 'the serial number');
    };
    await expectDevice('b', null);
    await expectDevice('all', {
      id: mails.devices.A1,
      serial_no: 'SN-MAIL-A1',
      terminal_no: null,
      equipment_type: 'I60XL',
      station: { id: mails.stations.A1, name: 'Mail A1' },
    });
  });
});
