import { verify } from '@node-rs/argon2';
import { asc, eq } from 'drizzle-orm';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import { expectSafeEqual } from '../../../web/test/helpers/safe-expect.js';
import type { Db } from '../../src/db/client.js';
import { userRoles, users, userStations } from '../../src/modules/m1-platform/schema.js';
import { createAndLoginUser, insertTestStation, type LoggedInTestUser } from '../helpers/rbac.js';
import { errorOf, errorWithoutDetails, sendJson, versionOf } from '../helpers/record-version.js';
import { awaitSensitiveDb } from '../helpers/sensitive-db.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import {
  createCustomRole,
  getAuditRowsAfter,
  getMaxAuditId,
} from '../helpers/writer-verification.js';

/** Everything stored about one user. Holds personal data and a hash: compare with `expectSafeEqual`. */
async function storedUser(db: Db, id: number) {
  const rows = await awaitSensitiveDb('read user', db.select().from(users).where(eq(users.id, id)));
  const roleRows = await awaitSensitiveDb(
    'read user_role',
    db.select().from(userRoles).where(eq(userRoles.user_id, id)).orderBy(asc(userRoles.role_id)),
  );
  const stationRows = await awaitSensitiveDb(
    'read user_station',
    db
      .select()
      .from(userStations)
      .where(eq(userStations.user_id, id))
      .orderBy(asc(userStations.station_id)),
  );
  expect(rows.length).toBe(1);
  return { row: rows[0]!, roleRows, stationRows };
}

/** Uses the Argon2 library directly, so a broken `password.ts` cannot vouch for itself. */
async function expectStoredAsArgon2id(db: Db, userId: number, plain: string): Promise<string> {
  const { row } = await storedUser(db, userId);
  const stored = row.password_hash;
  expectSafe(stored.startsWith('$argon2id$v=19$'), 'password_hash must be Argon2id');
  expectSafe(!stored.includes(plain), 'password_hash must not hold the password');
  expectSafe(
    await verify(stored, plain).catch(() => false),
    'password_hash must verify with the password',
  );
  expectSafe(!JSON.stringify(row).includes(plain), 'no column may hold the password');
  return stored;
}

function tempPasswordOf(body: unknown, path: string): string {
  const value = (body as { temp_password?: unknown } | null)?.temp_password;
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${path}: response has no temporary password (body withheld)`);
  }
  return value;
}

describe('M1 evidence: accounts, profile and preferences (#345)', { timeout: 20_000 }, () => {
  let testApp: TestApp;
  let server: Server;
  let admin: LoggedInTestUser;
  let hnId: number;
  let hnChildId: number;
  let hnGrandchildId: number;
  let hcmId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    server = testApp.app.getHttpServer();
    hnId = (await insertTestStation(testApp.db, { name: 'EV HN' })).id;
    hnChildId = (await insertTestStation(testApp.db, { name: 'EV HN-1', parent_id: hnId })).id;
    hnGrandchildId = (
      await insertTestStation(testApp.db, { name: 'EV HN-1a', parent_id: hnChildId })
    ).id;
    hcmId = (await insertTestStation(testApp.db, { name: 'EV HCM' })).id;
    admin = await createAndLoginUser(testApp.db, server, {
      username: 'ev.admin',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
  });

  afterAll(async () => {
    await testApp.close();
  });

  it('EV-01a: POST /users stores the temporary password as an Argon2id hash', async () => {
    const res = await sendJson(server, admin, 'post', '/users', {
      username: 'ev.hash.create',
      full_name: 'Hash Create',
      role_codes: ['ENG'],
      station_ids: [hnId],
    });
    expect(res.status).toBe(201);
    const { id } = (res.body as { user: { id: number } }).user;
    const plain = tempPasswordOf(res.body, 'POST /users');
    await expectStoredAsArgon2id(testApp.db, id, plain);
  });

  it('EV-01b: POST /auth/password stores the new password as an Argon2id hash', async () => {
    const user = await createAndLoginUser(testApp.db, server, { username: 'ev.hash.change' });
    const before = (await storedUser(testApp.db, user.id)).row.password_hash;
    const plain = 'EvidenceChanged#2026';
    const res = await sendJson(server, user, 'post', '/auth/password', {
      current_password: user.password,
      new_password: plain,
    });
    expect(res.status).toBe(204);
    const after = await expectStoredAsArgon2id(testApp.db, user.id, plain);
    expectSafe(after !== before, 'POST /auth/password: password_hash must change');
  });

  it('EV-01c: POST /users/:id/reset-password stores the temporary password as an Argon2id hash', async () => {
    const user = await createAndLoginUser(testApp.db, server, {
      username: 'ev.hash.reset',
      roleCodes: ['ENG'],
      stationIds: [hnId],
    });
    const before = (await storedUser(testApp.db, user.id)).row.password_hash;
    const res = await sendJson(server, admin, 'post', `/users/${user.id}/reset-password`, {});
    expect(res.status).toBe(200);
    const plain = tempPasswordOf(res.body, 'POST /users/:id/reset-password');
    const after = await expectStoredAsArgon2id(testApp.db, user.id, plain);
    expectSafe(after !== before, 'POST /users/:id/reset-password: password_hash must change');
  });

  it('EV-02: PUT /users/:id rejects a station outside the scope of the caller and accepts one inside', async () => {
    await createCustomRole(testApp.db, {
      code: 'EV_MANAGER',
      permissions: ['user.manage', 'equipment.view'],
    });
    await createCustomRole(testApp.db, { code: 'EV_MEMBER', permissions: ['equipment.view'] });
    // Assigned to the middle of the tree: the child is inherited (D37), the parent is not.
    const manager = await createAndLoginUser(testApp.db, server, {
      username: 'ev.manager',
      roleCodes: ['EV_MANAGER'],
      stationIds: [hnChildId],
    });
    const target = await createAndLoginUser(testApp.db, server, {
      username: 'ev.station.target',
      full_name: 'Station Target',
      roleCodes: ['EV_MEMBER'],
      stationIds: [hnChildId],
    });
    const bodyWith = async (stationIds: number[], fullName: string) => ({
      full_name: fullName,
      email: null,
      phone: null,
      locale: 'vi',
      role_codes: ['EV_MEMBER'],
      station_ids: stationIds,
      all_stations: false,
      locked: false,
      base_version: await versionOf(testApp.db, 'user', target.id),
    });

    const before = await storedUser(testApp.db, target.id);
    const auditStart = await getMaxAuditId(testApp.db);
    const rejected: Array<[string, number[]]> = [
      ['another tree added', [hnChildId, hcmId]],
      ['another tree only', [hcmId]],
      ['parent of the assigned station added', [hnId, hnChildId]],
    ];
    for (const [label, stationIds] of rejected) {
      const res = await sendJson(
        server,
        manager,
        'put',
        `/users/${target.id}`,
        await bodyWith(stationIds, 'Must Not Be Saved'),
      );
      expect(errorOf(res), label).toEqual(errorWithoutDetails(404, 'NOT_FOUND'));
      expectSafeEqual(
        await storedUser(testApp.db, target.id),
        before,
        'a rejected PUT must not change the user or the stations',
      );
      expect(await getMaxAuditId(testApp.db), label).toBe(auditStart);
    }

    const accepted = await sendJson(
      server,
      manager,
      'put',
      `/users/${target.id}`,
      await bodyWith([hnChildId, hnGrandchildId], 'Station Target'),
    );
    expect(accepted.status).toBe(200);
    const after = await storedUser(testApp.db, target.id);
    expectSafeEqual(
      after.stationRows.map((row) => row.station_id),
      [hnChildId, hnGrandchildId],
      'the accepted PUT must store exactly the two stations',
    );
    const audit = await awaitSensitiveDb(
      'read audit',
      getAuditRowsAfter(testApp.db, auditStart, {}),
    );
    expectSafeEqual(
      audit.map(({ entity, entity_id, field, old_value, new_value, user_id }) => ({
        entity,
        entity_id,
        field,
        old_value,
        new_value,
        user_id,
      })),
      [
        {
          entity: 'user',
          entity_id: String(target.id),
          field: 'station_ids',
          old_value: `[${hnChildId}]`,
          new_value: `[${hnChildId},${hnGrandchildId}]`,
          user_id: manager.id,
        },
      ],
      'adding a station in scope must write exactly one audit row',
    );
  });

  it('EV-03: PUT /users/:id from an APP session changes neither email nor phone', async () => {
    const adminApp = await createAndLoginUser(testApp.db, server, {
      username: 'ev.admin.app',
      all_stations: true,
      roleCodes: ['ADMIN'],
      clientType: 'APP',
    });
    const target = await createAndLoginUser(testApp.db, server, {
      username: 'ev.contact.target',
      full_name: 'Contact Target',
      email: 'before@example.com',
      phone: '0900000301',
      roleCodes: ['ENG'],
      stationIds: [hnId],
    });
    const body = {
      full_name: 'Contact Target',
      email: 'after@example.com',
      phone: '0900000302',
      locale: 'vi',
      role_codes: ['ENG'],
      station_ids: [hnId],
      all_stations: false,
      locked: false,
      base_version: await versionOf(testApp.db, 'user', target.id),
    };
    const before = await storedUser(testApp.db, target.id);
    const auditStart = await getMaxAuditId(testApp.db);

    const res = await sendJson(server, adminApp, 'put', `/users/${target.id}`, body);
    expect(errorOf(res)).toEqual(errorWithoutDetails(403, 'WEB_SESSION_REQUIRED'));
    const after = await storedUser(testApp.db, target.id);
    expectSafe(after.row.email === 'before@example.com', 'APP PUT must keep the email');
    expectSafe(after.row.phone === '0900000301', 'APP PUT must keep the phone');
    expectSafeEqual(after, before, 'APP PUT must not change anything of the user');
    expect(await getMaxAuditId(testApp.db)).toBe(auditStart);

    // The same body is accepted from a WEB session, so only the session type caused the rejection.
    const web = await sendJson(server, admin, 'put', `/users/${target.id}`, body);
    expect(web.status).toBe(200);
    const saved = (await storedUser(testApp.db, target.id)).row;
    expectSafe(saved.email === 'after@example.com', 'WEB PUT must save the email');
    expectSafe(saved.phone === '0900000302', 'WEB PUT must save the phone');
  });

  it('EV-04: PUT /me rejects each administration field and changes nothing', async () => {
    const user = await createAndLoginUser(testApp.db, server, {
      username: 'ev.profile',
      full_name: 'Profile Before',
      email: 'profile.before@example.com',
      phone: '0900000401',
      roleCodes: ['ENG'],
      stationIds: [hnId],
    });
    const profile = {
      full_name: 'Profile After',
      email: 'profile.after@example.com',
      phone: '0900000402',
      locale: 'en',
    };
    const before = await storedUser(testApp.db, user.id);
    const auditStart = await getMaxAuditId(testApp.db);

    const adminFields: Array<[string, unknown]> = [
      ['locked', true],
      ['role_codes', ['ADMIN']],
      ['station_ids', [hcmId]],
      ['all_stations', true],
    ];
    for (const [field, value] of adminFields) {
      const res = await sendJson(server, user, 'put', '/me', { ...profile, [field]: value });
      const { status, code } = errorOf(res);
      expect({ status, code }, field).toEqual({ status: 400, code: 'VALIDATION_FAILED' });
      expectSafeEqual(
        await storedUser(testApp.db, user.id),
        before,
        'a rejected PUT /me must not change the user, roles or stations',
      );
      expect(await getMaxAuditId(testApp.db), field).toBe(auditStart);
    }

    // Without an administration field the same profile is saved.
    const res = await sendJson(server, user, 'put', '/me', profile);
    expect(res.status).toBe(200);
    const saved = await storedUser(testApp.db, user.id);
    expectSafe(
      saved.row.full_name === profile.full_name &&
        saved.row.email === profile.email &&
        saved.row.phone === profile.phone &&
        saved.row.locale === profile.locale,
      'PUT /me must save the four profile fields',
    );
    expectSafeEqual(
      [saved.row.locked, saved.row.all_stations, saved.roleRows, saved.stationRows],
      [false, false, before.roleRows, before.stationRows],
      'PUT /me must keep the administration fields',
    );
  });

  it('EV-08: /me/preferences keeps two screen codes of one user apart, in both directions', async () => {
    const user = await createAndLoginUser(testApp.db, server, { username: 'ev.preferences' });
    const save = async (
      screenCode: string,
      columns: string[],
      filters: Record<string, unknown>,
    ): Promise<void> => {
      const res = await sendJson(server, user, 'put', '/me/preferences', {
        screen_code: screenCode,
        columns_json: columns,
        filters_json: filters,
      });
      expect(res.status, screenCode).toBe(200);
      expectSafeEqual(
        res.body,
        { screen_code: screenCode, columns_json: columns, filters_json: filters },
        'PUT /me/preferences must answer with the saved screen only',
      );
    };
    const read = async () => {
      const out: unknown[] = [];
      for (const screenCode of ['EQ-01', 'AD-06']) {
        const res = await sendJson(
          server,
          user,
          'get',
          `/me/preferences?screen_code=${screenCode}`,
        );
        expect(res.status, screenCode).toBe(200);
        out.push(res.body);
      }
      return out;
    };

    await save('EQ-01', ['serial_no'], { has_sla: true });
    expectSafeEqual(
      await read(),
      [
        { screen_code: 'EQ-01', columns_json: ['serial_no'], filters_json: { has_sla: true } },
        { screen_code: 'AD-06', columns_json: null, filters_json: null },
      ],
      'AD-06 is still unsaved',
    );

    await save('AD-06', ['station'], { active: true });
    expectSafeEqual(
      await read(),
      [
        { screen_code: 'EQ-01', columns_json: ['serial_no'], filters_json: { has_sla: true } },
        { screen_code: 'AD-06', columns_json: ['station'], filters_json: { active: true } },
      ],
      'the first save of AD-06 keeps EQ-01',
    );

    await save('EQ-01', ['model', 'os'], { has_sla: false });
    expectSafeEqual(
      await read(),
      [
        { screen_code: 'EQ-01', columns_json: ['model', 'os'], filters_json: { has_sla: false } },
        { screen_code: 'AD-06', columns_json: ['station'], filters_json: { active: true } },
      ],
      'an edit of EQ-01 keeps AD-06',
    );

    await save('AD-06', ['lead', 'members'], { active: false });
    expectSafeEqual(
      await read(),
      [
        { screen_code: 'EQ-01', columns_json: ['model', 'os'], filters_json: { has_sla: false } },
        {
          screen_code: 'AD-06',
          columns_json: ['lead', 'members'],
          filters_json: { active: false },
        },
      ],
      'an edit of AD-06 keeps EQ-01',
    );
  });
});
