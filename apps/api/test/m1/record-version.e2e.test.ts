import type { Server } from 'node:http';
import type { RoleDto, StationDto, TeamDto, UserDto } from '@vpm/shared';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectExactIdSet, expectSafe } from '../../../web/e2e/helpers-core.js';
import type { Db } from '../../src/db/client.js';
import { roles, teams, userRoles, users } from '../../src/modules/m1-platform/schema.js';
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
  type VersionedRecord,
} from '../helpers/record-version.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import {
  awaitSensitiveRequest,
  createCustomRole,
  getAuditRowsAfter,
  getMaxAuditId,
  loginFresh,
} from '../helpers/writer-verification.js';

describe('Record versions of users and roles (#153, e2e)', { timeout: 30_000 }, () => {
  let testApp: TestApp;
  let server: Server;
  let db: Db;
  let admin: LoggedInTestUser;
  let secondAdmin: LoggedInTestUser;
  let scopedStationViewer: LoggedInTestUser;
  let sharedLeadId: number;
  let hnId: number;
  let hcmId: number;
  let nextNo = 1;

  /** Letters only, so it also fits role codes. */
  const uniqueName = (prefix: string): string => {
    const no = nextNo++;
    return `${prefix}${String.fromCharCode(97 + Math.floor(no / 26), 97 + (no % 26))}`;
  };

  const userBody = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    full_name: 'Version User',
    email: null,
    phone: null,
    locale: 'vi',
    role_codes: ['ENG'],
    station_ids: [hnId],
    all_stations: false,
    locked: false,
    ...overrides,
  });

  const put = (
    path: string,
    body: Record<string, unknown>,
    session: ApiSession = admin,
  ): Promise<ApiResult> => sendJson(server, session, 'put', path, body);

  async function createUser(overrides: Record<string, unknown> = {}): Promise<UserDto> {
    const body = userBody(overrides);
    delete body['locked'];
    const res = await sendJson(server, admin, 'post', '/users', {
      ...body,
      username: uniqueName('ver.user.'),
    });
    expect(res.status).toBe(201);
    const { user } = res.body as { user: UserDto };
    expectCreatedAtVersionOne(user);
    return user;
  }

  /** Inserts a user that can log in with a known password. */
  const createLoginUser = (roleCodes: string[] = ['ENG']): Promise<LoggedInTestUser> =>
    createAndLoginUser(db, server, {
      username: uniqueName('ver.login.'),
      full_name: 'Version User',
      roleCodes,
      stationIds: [hnId],
    });

  const roleIdOf = async (code: string): Promise<number> => {
    const [row] = await db.select({ id: roles.id }).from(roles).where(eq(roles.code, code));
    return row!.id;
  };

  const CASES: VersionedCase[] = [
    {
      name: 'user',
      entity: 'user',
      field: 'full_name',
      body: (variant) => userBody({ full_name: `Version User ${variant}` }),
      create: async (): Promise<VersionedRecord> => {
        const user = await createUser({ full_name: 'Version User 0' });
        return {
          entityId: user.id,
          path: `/users/${user.id}`,
          read: async () => {
            const list = await sendJson(server, admin, 'get', `/users?q=${user.username}`);
            const detail = await sendJson(server, admin, 'get', `/users/${user.id}`);
            const listed = (list.body as { items: UserDto[] }).items.filter(
              (item) => item.id === user.id,
            );
            expect(listed).toHaveLength(1);
            return [...listed, detail.body as UserDto].map((dto) => ({ ...dto }));
          },
        };
      },
    },
    {
      name: 'role',
      entity: 'role',
      field: 'name_vi',
      body: (variant) => ({
        name_vi: `Vai tro ${variant}`,
        name_en: 'Version role',
        permissions: ['team.view'],
      }),
      create: async (): Promise<VersionedRecord> => {
        const res = await sendJson(server, admin, 'post', '/roles', {
          code: uniqueName('VER_ROLE_').toUpperCase(),
          name_vi: 'Vai tro 0',
          name_en: 'Version role',
          permissions: ['team.view'],
        });
        expect(res.status).toBe(201);
        const { id, version } = res.body as RoleDto;
        expectCreatedAtVersionOne({ version });
        return {
          entityId: id,
          path: `/roles/${id}`,
          read: async () => {
            const list = await sendJson(server, admin, 'get', '/roles');
            return (list.body as RoleDto[])
              .filter((item) => item.id === id)
              .map((dto) => ({ ...dto }));
          },
        };
      },
    },
    {
      name: 'station',
      entity: 'station',
      field: 'name',
      body: (variant) => ({
        parent_id: hnId,
        name: `Version Station ${variant}`,
        type: 'BRANCH',
        province: 'Ha Noi',
        city: 'Cau Giay',
        active: true,
      }),
      create: async (): Promise<VersionedRecord> => {
        const res = await sendJson(server, admin, 'post', '/stations', {
          parent_id: hnId,
          name: 'Version Station 0',
          type: 'BRANCH',
          province: 'Ha Noi',
          city: 'Cau Giay',
          active: true,
        });
        expect(res.status).toBe(201);
        const { id, version } = res.body as StationDto;
        expectCreatedAtVersionOne({ version });
        return {
          entityId: id,
          path: `/stations/${id}`,
          read: async () => {
            // Read via both all_stations (ORM select) and station-scoped caller (hand-written SQL).
            const adminList = await sendJson(server, admin, 'get', '/stations');
            const scopedList = await sendJson(server, scopedStationViewer, 'get', '/stations');
            expect(adminList.status).toBe(200);
            expect(scopedList.status).toBe(200);
            const fromAdmin = (adminList.body as StationDto[]).filter((item) => item.id === id);
            const fromScoped = (scopedList.body as StationDto[]).filter((item) => item.id === id);
            expect(fromAdmin).toHaveLength(1);
            expect(fromScoped).toHaveLength(1);
            return [...fromAdmin, ...fromScoped].map((dto) => ({ ...dto }));
          },
        };
      },
    },
    {
      name: 'team',
      entity: 'team',
      field: 'name',
      body: (variant) => ({
        name: `Version Team ${variant}`,
        lead_user_id: sharedLeadId,
        active: true,
        member_ids: [],
      }),
      create: async (): Promise<VersionedRecord> => {
        const res = await sendJson(server, admin, 'post', '/teams', {
          station_id: hnId,
          name: 'Version Team 0',
          lead_user_id: sharedLeadId,
          active: true,
        });
        expect(res.status).toBe(201);
        const { id, version } = res.body as TeamDto;
        expectCreatedAtVersionOne({ version });
        return {
          entityId: id,
          path: `/teams/${id}`,
          read: async () => {
            const list = await sendJson(server, admin, 'get', `/teams?station_id=${hnId}`);
            expect(list.status).toBe(200);
            const matched = (list.body as TeamDto[]).filter((item) => item.id === id);
            expect(matched).toHaveLength(1);
            return matched.map((dto) => ({ ...dto }));
          },
        };
      },
    },
  ];

  const context = () => ({ db, server, caller: admin });

  beforeAll(async () => {
    testApp = await createTestApp();
    server = testApp.app.getHttpServer();
    db = testApp.db;
    hnId = (await insertTestStation(db, { name: 'HN' })).id;
    hcmId = (await insertTestStation(db, { name: 'HCM' })).id;
    admin = await createAndLoginUser(db, server, {
      username: 'ver.admin',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    secondAdmin = await createAndLoginUser(db, server, {
      username: 'ver.admin.two',
      all_stations: true,
      roleCodes: ['ADMIN'],
    });
    scopedStationViewer = await createAndLoginUser(db, server, {
      username: 'ver.station.viewer',
      roleCodes: ['ENG'],
      stationIds: [hnId],
    });
    sharedLeadId = (await createUser({ role_codes: ['TEAM_LEAD'] })).id;
  }, 60_000);

  afterAll(async () => {
    await testApp.close();
  });

  it.each(CASES)('V-A1: $name starts at 1, bumps to 2, rejects a second edit from 1', (c) =>
    checkVersionLifecycle(context(), c),
  );

  it.each(CASES)('V-A2: unchanged PUT of $name keeps the version, a stale one is 409', (c) =>
    checkUnchangedPut(context(), c),
  );

  it('V-A2: role codes that PostgreSQL sorts differently from JavaScript are still unchanged', async () => {
    const collate = (collation: 'und-x-icu' | 'default') =>
      testApp.owner!.db.execute(
        sql`ALTER TABLE "role" ALTER COLUMN "code" TYPE text COLLATE ${sql.identifier(collation)}`,
      );
    await createCustomRole(db, { code: 'AX', permissions: [] });
    await createCustomRole(db, { code: 'A_B', permissions: [] });
    const user = await createUser({ role_codes: ['AX', 'A_B'] });
    const roleLinks = async () =>
      JSON.stringify(
        await db
          .select()
          .from(userRoles)
          .where(eq(userRoles.user_id, user.id))
          .orderBy(asc(userRoles.role_id)),
      );

    // PGlite sorts by byte, like JavaScript. A language collation puts "_" before letters.
    await collate('und-x-icu');
    try {
      const { body } = await sendJson(server, admin, 'get', `/users/${user.id}`);
      expect((body as UserDto).roles).toEqual(['A_B', 'AX']);

      const linksBefore = await roleLinks();
      const auditBefore = await getMaxAuditId(db);
      const res = await put(`/users/${user.id}`, {
        ...userBody({ role_codes: ['A_B', 'AX'] }),
        base_version: 1,
      });
      expect(res.status).toBe(200);
      expect((res.body as UserDto).version).toBe(1);
      expect((res.body as UserDto).roles).toEqual(['A_B', 'AX']);
      expect(await versionOf(db, 'user', user.id)).toBe(1);
      expect(await getMaxAuditId(db)).toBe(auditBefore);
      expectSafe((await roleLinks()) === linksBefore, 'The role links must not be rewritten');
    } finally {
      await collate('default');
    }
  });

  it.each(CASES)(
    'V-A7: concurrent PUTs of $name from one version give one 200, one 409',
    async (c) => {
      const first = await loginFresh(db, server, admin.username, admin.password);
      const second = await loginFresh(db, server, admin.username, admin.password);
      await checkConcurrentPuts(context(), c, [first, second]);
    },
  );

  it.each(CASES)('V-A9: creating and editing $name never audits version', (c) =>
    checkVersionNotAudited(context(), c),
  );

  describe('V-A3: changing only a relation bumps exactly once', () => {
    it('V-A3: roles of a user', async () => {
      const user = await createUser();
      const res = await put(`/users/${user.id}`, {
        ...userBody({ role_codes: ['ENG', 'TEAM_LEAD'] }),
        base_version: 1,
      });
      expect(res.status).toBe(200);
      expect((res.body as UserDto).version).toBe(2);
      expect(await versionOf(db, 'user', user.id)).toBe(2);
    });

    it('V-A3: stations of a user', async () => {
      const user = await createUser();
      const res = await put(`/users/${user.id}`, {
        ...userBody({ station_ids: [hnId, hcmId] }),
        base_version: 1,
      });
      expect(res.status).toBe(200);
      expect((res.body as UserDto).version).toBe(2);
      expect(await versionOf(db, 'user', user.id)).toBe(2);
    });

    it('V-A3: branches of a signer', async () => {
      const customer = await insertTestCustomer(db, { name: 'Version Bank' });
      const branch = await sendJson(server, admin, 'post', `/customers/${customer.id}/branches`, {
        name: 'Version Branch',
      });
      expect(branch.status).toBe(201);
      const signer = {
        role_codes: ['CUSTOMER_SIGNER'],
        station_ids: [],
        customer_id: customer.id,
      };
      const user = await createUser({ ...signer, branch_ids: [] });
      const res = await put(`/users/${user.id}`, {
        ...userBody({ ...signer, branch_ids: [(branch.body as { id: number }).id] }),
        base_version: 1,
      });
      expect(res.status).toBe(200);
      expect((res.body as UserDto).version).toBe(2);
      expect(await versionOf(db, 'user', user.id)).toBe(2);
    });

    it('V-A3: permissions of a role, without touching the users who hold it', async () => {
      const role = await createCustomRole(db, {
        code: uniqueName('VER_PERM_').toUpperCase(),
        permissions: ['team.view'],
      });
      const holder = await createUser({ role_codes: [role.code] });
      const res = await put(`/roles/${role.id}`, {
        name_vi: role.code,
        name_en: role.code,
        permissions: ['team.view', 'customer.view'],
        base_version: 1,
      });
      expect(res.status).toBe(200);
      expect((res.body as RoleDto).version).toBe(2);
      expect(await versionOf(db, 'role', role.id)).toBe(2);
      expect(await versionOf(db, 'user', holder.id)).toBe(1);
    });
  });

  describe('V-A4: other writers of the same user make the administrator stale', () => {
    const expectAdminStale = async (id: number, current: number) => {
      const res = await put(`/users/${id}`, {
        ...userBody({ full_name: 'Admin Edit' }),
        base_version: current - 1,
      });
      expect(errorOf(res)).toEqual(staleVersion(current));
    };

    it('V-A4: PUT /me bumps when a field changes and not when nothing changes', async () => {
      const user = await createLoginUser();
      const profile = { full_name: user.full_name, email: null, phone: null, locale: 'vi' };
      const same = await put('/me', profile, user);
      expect(same.status).toBe(200);
      expect(await versionOf(db, 'user', user.id)).toBe(1);

      const changed = await put('/me', { ...profile, phone: '0900000153' }, user);
      expect(changed.status).toBe(200);
      expect(await versionOf(db, 'user', user.id)).toBe(2);
      await expectAdminStale(user.id, 2);
    });

    async function createTeam(leadId: number, name: string): Promise<TeamDto> {
      const res = await sendJson(server, admin, 'post', '/teams', {
        station_id: hnId,
        name,
        lead_user_id: leadId,
      });
      expect(res.status).toBe(201);
      return res.body as TeamDto;
    }

    const putTeam = async (team: TeamDto, leadId: number, memberIds: number[]) => {
      const currentVersion = await versionOf(db, 'team', team.id);
      const res = await put(`/teams/${team.id}`, {
        name: team.name,
        lead_user_id: leadId,
        active: true,
        member_ids: memberIds,
        base_version: currentVersion,
      });
      expect(res.status).toBe(200);
    };

    const versionsOf = (ids: number[]) => Promise.all(ids.map((id) => versionOf(db, 'user', id)));

    it('V-A4: PUT /teams bumps an added member only', async () => {
      const lead = await createUser({ role_codes: ['TEAM_LEAD'] });
      const stays = await createUser();
      const added = await createUser();
      const team = await createTeam(lead.id, 'Version Team Add');
      await putTeam(team, lead.id, [stays.id]);
      const before = await versionsOf([lead.id, stays.id, added.id]);
      expect(before).toEqual([1, 2, 1]);

      await putTeam(team, lead.id, [stays.id, added.id]);
      expect(await versionsOf([lead.id, stays.id, added.id])).toEqual([1, 2, 2]);
      await expectAdminStale(added.id, 2);
    });

    it('V-A4: PUT /teams bumps a removed member only', async () => {
      const lead = await createUser({ role_codes: ['TEAM_LEAD'] });
      const team = await createTeam(lead.id, 'Version Team Remove');
      // Members get their team at creation, so this case does not depend on the add path.
      const stays = await createUser({ team_id: team.id });
      const removed = await createUser({ team_id: team.id });
      expect(await versionsOf([lead.id, stays.id, removed.id])).toEqual([1, 1, 1]);

      await putTeam(team, lead.id, [stays.id]);
      expect(await versionsOf([lead.id, stays.id, removed.id])).toEqual([1, 1, 2]);
      await expectAdminStale(removed.id, 2);
    });

    it('V-A4: PUT /teams that only swaps the lead between two members bumps nobody', async () => {
      const first = await createUser({ role_codes: ['TEAM_LEAD'] });
      const team = await createTeam(first.id, 'Version Team Lead');
      const second = await createUser({ role_codes: ['TEAM_LEAD'], team_id: team.id });
      await putTeam(team, first.id, [first.id, second.id]);
      const before = await versionsOf([first.id, second.id]);

      await putTeam(team, second.id, [first.id, second.id]);
      expect(await versionsOf([first.id, second.id])).toEqual(before);
    });
  });

  describe('V-A5: authentication writes never bump', () => {
    const login = (username: string, password: string) =>
      awaitSensitiveRequest(
        'Login',
        request(server).post('/api/v1/auth/login').send({ username, password }),
      );

    const ACTIONS: { name: string; run: (user: LoggedInTestUser) => Promise<void> }[] = [
      {
        name: 'successful login',
        run: async (user) => {
          expect((await login(user.username, user.password)).status).toBe(200);
        },
      },
      {
        name: 'failed login',
        run: async (user) => {
          expect((await login(user.username, 'WrongPassword#1')).status).toBe(401);
        },
      },
      {
        name: 'temporary lockout',
        run: async (user) => {
          const isLockedOut = async () => {
            const [row] = await db
              .select({ until: users.locked_until })
              .from(users)
              .where(eq(users.id, user.id));
            return row!.until !== null;
          };
          for (let i = 0; i < 20 && !(await isLockedOut()); i += 1) {
            expect((await login(user.username, 'WrongPassword#1')).status).toBe(401);
          }
          expect(await isLockedOut()).toBe(true);
        },
      },
      {
        name: 'own password change',
        run: async (user) => {
          const res = await sendJson(server, user, 'post', '/auth/password', {
            current_password: user.password,
            new_password: 'AnotherPassword#2026',
          });
          expect(res.status).toBe(204);
        },
      },
      {
        name: 'password reset by the administrator',
        run: async (user) => {
          const res = await sendJson(server, admin, 'post', `/users/${user.id}/reset-password`, {});
          expect(res.status).toBe(200);
        },
      },
    ];

    it.each(ACTIONS)('V-A5: $name', async ({ run }) => {
      const user = await createLoginUser();
      const base = await versionOf(db, 'user', user.id);
      await run(user);
      expect(await versionOf(db, 'user', user.id)).toBe(base);

      const res = await put(`/users/${user.id}`, {
        ...userBody({ full_name: 'Edited After Auth' }),
        base_version: base,
      });
      expect(res.status).toBe(200);
    });
  });

  describe('V-A6: order of checks with a stale version', () => {
    const STALE = 99;
    const NOT_FOUND = errorWithoutDetails(404, 'NOT_FOUND');
    const roleBody = { name_vi: 'Vai tro', name_en: 'Role', permissions: [] };
    let scopedManager: LoggedInTestUser;

    beforeAll(async () => {
      await createCustomRole(db, { code: 'VER_USER_MGR', permissions: ['user.manage'] });
      scopedManager = await createLoginUser(['VER_USER_MGR']);
    });

    it('V-A6: missing permission is 403', async () => {
      const eng = await createLoginUser();
      const target = await createUser();
      const roleId = await roleIdOf('COORD');
      for (const res of [
        await put(`/users/${target.id}`, { ...userBody(), base_version: STALE }, eng),
        await put(`/roles/${roleId}`, { ...roleBody, base_version: STALE }, eng),
      ]) {
        expect(errorOf(res)).toEqual(errorWithoutDetails(403, 'FORBIDDEN'));
      }
    });

    it('V-A6: unknown id or a user outside the station scope is 404 without current_version', async () => {
      const outside = await createUser({ station_ids: [hcmId] });
      for (const res of [
        await put('/users/999999', { ...userBody(), base_version: STALE }),
        await put('/roles/999999', { ...roleBody, base_version: STALE }),
        await put(`/users/${outside.id}`, { ...userBody(), base_version: STALE }, scopedManager),
      ]) {
        expect(errorOf(res)).toEqual(NOT_FOUND);
      }
    });

    it('V-A6: role ADMIN is 409 when stale, 422 ROLE_PROTECTED when current', async () => {
      const roleId = await roleIdOf('ADMIN');
      const current = await versionOf(db, 'role', roleId);
      const stale = await put(`/roles/${roleId}`, { ...roleBody, base_version: STALE });
      expect(errorOf(stale)).toEqual(staleVersion(current));
      const fresh = await put(`/roles/${roleId}`, { ...roleBody, base_version: current });
      expect(errorOf(fresh)).toMatchObject({ status: 422, code: 'ROLE_PROTECTED' });
    });

    it('V-A6: unknown role code and ADMIN without all stations are 409 when stale, 422 when current', async () => {
      const target = await createUser();
      for (const [roleCode, code] of [
        ['NO_SUCH_ROLE', 'ROLE_NOT_FOUND'],
        ['ADMIN', 'ADMIN_REQUIRES_ALL_STATIONS'],
      ] as const) {
        const body = userBody({ role_codes: [roleCode] });
        const stale = await put(`/users/${target.id}`, { ...body, base_version: STALE });
        expect(errorOf(stale)).toEqual(staleVersion(1));
        const fresh = await put(`/users/${target.id}`, { ...body, base_version: 1 });
        expect(errorOf(fresh)).toMatchObject({ status: 422, code });
      }
    });

    it('V-A6: a station-scoped manager granting ADMIN with the current version is still 403', async () => {
      const target = await createUser();
      const auditBefore = await getMaxAuditId(db);
      const res = await put(
        `/users/${target.id}`,
        { ...userBody({ role_codes: ['ADMIN'] }), base_version: 1 },
        scopedManager,
      );
      expect(errorOf(res)).toEqual(errorWithoutDetails(403, 'FORBIDDEN'));
      expect(await versionOf(db, 'user', target.id)).toBe(1);
      expect(await getMaxAuditId(db)).toBe(auditBefore);
    });
  });

  describe('Team and station record versions (#134, T10-04..T10-09)', () => {
    const OLD_TS = new Date('2025-01-01T00:00:00.000Z');

    const backdateTeams = async (ids: readonly number[]) => {
      if (ids.length === 0) return;
      await db
        .update(teams)
        .set({ updated_at: OLD_TS, updated_by: scopedStationViewer.id })
        .where(inArray(teams.id, [...ids]));
    };

    const backdateUsers = async (ids: readonly number[]) => {
      if (ids.length === 0) return;
      await db
        .update(users)
        .set({ updated_at: OLD_TS, updated_by: scopedStationViewer.id })
        .where(inArray(users.id, [...ids]));
    };

    const teamRowOf = async (id: number) => {
      const [row] = await db
        .select({
          version: teams.version,
          updated_by: teams.updated_by,
          updated_at: teams.updated_at,
        })
        .from(teams)
        .where(eq(teams.id, id))
        .limit(1);
      return row!;
    };

    const userRowOf = async (id: number) => {
      const [row] = await db
        .select({
          team_id: users.team_id,
          version: users.version,
          updated_by: users.updated_by,
          updated_at: users.updated_at,
        })
        .from(users)
        .where(eq(users.id, id))
        .limit(1);
      return row!;
    };

    const snapshotTeamsAndUsers = async (
      teamIds: readonly number[],
      userIds: readonly number[],
    ) => {
      const teamRows =
        teamIds.length === 0
          ? []
          : await db
              .select({
                id: teams.id,
                version: teams.version,
                updated_by: teams.updated_by,
                updated_at: teams.updated_at,
              })
              .from(teams)
              .where(inArray(teams.id, [...teamIds]));
      const userRows =
        userIds.length === 0
          ? []
          : await db
              .select({
                id: users.id,
                team_id: users.team_id,
                version: users.version,
                updated_by: users.updated_by,
                updated_at: users.updated_at,
              })
              .from(users)
              .where(inArray(users.id, [...userIds]));
      return {
        teams: Object.fromEntries(
          teamRows.map(({ id, version, updated_by, updated_at }) => [
            id,
            { version, updated_by, updated_at },
          ]),
        ) as Record<number, Awaited<ReturnType<typeof teamRowOf>>>,
        users: Object.fromEntries(
          userRows.map(({ id, team_id, version, updated_by, updated_at }) => [
            id,
            { team_id, version, updated_by, updated_at },
          ]),
        ) as Record<number, Awaited<ReturnType<typeof userRowOf>>>,
      };
    };

    const expectTeamBumped = (
      after: { version: number; updated_by: number | null; updated_at: Date },
      expectedVersion: number,
      expectedUpdatedBy: number,
    ) => {
      expect(after.version).toBe(expectedVersion);
      expect(after.updated_by).toBe(expectedUpdatedBy);
      expect(after.updated_at.getTime()).toBeGreaterThan(OLD_TS.getTime());
    };

    const expectUserMoved = (
      after: {
        team_id: number | null;
        version: number;
        updated_by: number | null;
        updated_at: Date;
      },
      expectedTeamId: number | null,
      expectedVersion: number,
      expectedUpdatedBy: number,
    ) => {
      expect(after.team_id).toBe(expectedTeamId);
      expect(after.version).toBe(expectedVersion);
      expect(after.updated_by).toBe(expectedUpdatedBy);
      expect(after.updated_at.getTime()).toBeGreaterThan(OLD_TS.getTime());
    };

    async function createTeamForT10(
      leadId: number,
      name: string,
      stationId: number = hnId,
      active = true,
    ): Promise<TeamDto> {
      const res = await sendJson(server, admin, 'post', '/teams', {
        station_id: stationId,
        name,
        lead_user_id: leadId,
        active,
      });
      expect(res.status).toBe(201);
      const dto = res.body as TeamDto;
      expectCreatedAtVersionOne(dto);
      return dto;
    }

    async function getTeamViaApi(id: number): Promise<TeamDto> {
      const res = await sendJson(server, admin, 'get', '/teams');
      expect(res.status).toBe(200);
      const found = (res.body as TeamDto[]).find((t) => t.id === id);
      expectSafe(found !== undefined, 'Team must exist in GET /teams');
      return found!;
    }

    it('T10-04: member-only edit bumps team version so a concurrent stale edit gets 409 without side effects', async () => {
      const lead = await createUser({ role_codes: ['TEAM_LEAD'] });
      const eng1 = await createUser();
      const eng2 = await createUser();
      const team = await createTeamForT10(lead.id, 'T10-04 Team');
      await backdateTeams([team.id]);
      await backdateUsers([lead.id, eng1.id, eng2.id]);
      const eng2Before = await userRowOf(eng2.id);

      const sessionA = await loginFresh(db, server, admin.username, admin.password);
      const sessionB = await loginFresh(db, server, secondAdmin.username, secondAdmin.password);

      // A changes ONLY members (same name, lead, active) -> team bumps 1 -> 2.
      const resA = await put(
        `/teams/${team.id}`,
        {
          name: team.name,
          lead_user_id: lead.id,
          active: true,
          member_ids: [eng1.id],
          base_version: 1,
        },
        sessionA,
      );
      expect(resA.status).toBe(200);
      expect((resA.body as TeamDto).version).toBe(2);
      expectTeamBumped(await teamRowOf(team.id), 2, admin.id);
      expectUserMoved(await userRowOf(eng1.id), team.id, 2, admin.id);

      const teamSnapAfterA = await teamRowOf(team.id);
      const eng1SnapAfterA = await userRowOf(eng1.id);
      const auditBefore = await getMaxAuditId(db);

      // B submits eng2 with stale base_version 1 -> 409 STALE_VERSION (current_version: 2).
      const resB = await put(
        `/teams/${team.id}`,
        {
          name: team.name,
          lead_user_id: lead.id,
          active: true,
          member_ids: [eng2.id],
          base_version: 1,
        },
        sessionB,
      );
      expect(errorOf(resB)).toEqual(staleVersion(2));

      const afterTeam = await getTeamViaApi(team.id);
      expect(afterTeam.version).toBe(2);
      expectExactIdSet(
        afterTeam.members.map((m) => m.id),
        [eng1.id],
        'T10-04: team must keep only KTV 1',
      );
      expect(await teamRowOf(team.id)).toEqual(teamSnapAfterA);
      expect(await userRowOf(eng1.id)).toEqual(eng1SnapAfterA);
      expect(await userRowOf(eng2.id)).toEqual(eng2Before);
      expect(await getMaxAuditId(db)).toBe(auditBefore);
    });

    it('T10-05a: PUT /users/{id} moving a user into team X bumps X by 1 with updated_by, updated_at, user.team_id, and no extra team audit', async () => {
      const lead = await createUser({ role_codes: ['TEAM_LEAD'] });
      const eng = await createUser();
      const teamX = await createTeamForT10(lead.id, 'T10-05a Team');
      await backdateTeams([teamX.id]);
      await backdateUsers([eng.id]);
      const auditBefore = await getMaxAuditId(db);

      const res = await put(
        `/users/${eng.id}`,
        { ...userBody({ team_id: teamX.id }), base_version: 1 },
        secondAdmin,
      );
      expect(res.status).toBe(200);
      expect((res.body as UserDto).version).toBe(2);
      expect((res.body as UserDto).team_id).toBe(teamX.id);
      expectTeamBumped(await teamRowOf(teamX.id), 2, secondAdmin.id);
      expectUserMoved(await userRowOf(eng.id), teamX.id, 2, secondAdmin.id);
      expect(
        await getAuditRowsAfter(db, auditBefore, { entity: 'team', entityId: String(teamX.id) }),
      ).toHaveLength(0);

      const stale = await put(`/teams/${teamX.id}`, {
        name: teamX.name,
        lead_user_id: lead.id,
        active: true,
        member_ids: [],
        base_version: 1,
      });
      expect(errorOf(stale)).toEqual(staleVersion(2));
    });

    it('T10-05b: PUT /users/{id} removing a user from team X bumps X by 1 with updated_by, updated_at, user.team_id=null, and no extra team audit', async () => {
      const lead = await createUser({ role_codes: ['TEAM_LEAD'] });
      const teamX = await createTeamForT10(lead.id, 'T10-05b Team');
      const eng = await createUser({ team_id: teamX.id });
      expect(await versionOf(db, 'team', teamX.id)).toBe(2);
      expect((await userRowOf(eng.id)).team_id).toBe(teamX.id);
      await backdateTeams([teamX.id]);
      await backdateUsers([eng.id]);
      const auditBefore = await getMaxAuditId(db);

      const res = await put(
        `/users/${eng.id}`,
        { ...userBody({ team_id: null }), base_version: 1 },
        secondAdmin,
      );
      expect(res.status).toBe(200);
      expect((res.body as UserDto).version).toBe(2);
      expect((res.body as UserDto).team_id).toBeNull();
      expectTeamBumped(await teamRowOf(teamX.id), 3, secondAdmin.id);
      expectUserMoved(await userRowOf(eng.id), null, 2, secondAdmin.id);
      expect(
        await getAuditRowsAfter(db, auditBefore, { entity: 'team', entityId: String(teamX.id) }),
      ).toHaveLength(0);

      const stale = await put(`/teams/${teamX.id}`, {
        name: teamX.name,
        lead_user_id: lead.id,
        active: true,
        member_ids: [],
        base_version: 2,
      });
      expect(errorOf(stale)).toEqual(staleVersion(3));
    });

    it('T10-05c: PUT /users/{id} moving a user from inactive team X to team Y bumps both once with updated_at; name-only edit bumps neither', async () => {
      const lead = await createUser({ role_codes: ['TEAM_LEAD'] });
      const teamX = await createTeamForT10(lead.id, 'T10-05c Inactive', hnId, false);
      const teamY = await createTeamForT10(lead.id, 'T10-05c Active', hnId, true);
      const eng = await createUser({ team_id: teamX.id });
      expect(await versionOf(db, 'team', teamX.id)).toBe(2);
      expect(await versionOf(db, 'team', teamY.id)).toBe(1);
      await backdateTeams([teamX.id, teamY.id]);
      await backdateUsers([eng.id, lead.id]);
      const teamXBeforeRename = await teamRowOf(teamX.id);
      const teamYBeforeRename = await teamRowOf(teamY.id);

      // Name-only edit on member and lead does not bump teamX or teamY (including updated_at).
      const renameMember = await put(
        `/users/${eng.id}`,
        { ...userBody({ full_name: 'Renamed Member', team_id: teamX.id }), base_version: 1 },
        secondAdmin,
      );
      expect(renameMember.status).toBe(200);
      expect(await teamRowOf(teamX.id)).toEqual(teamXBeforeRename);
      expect(await teamRowOf(teamY.id)).toEqual(teamYBeforeRename);
      expectUserMoved(await userRowOf(eng.id), teamX.id, 2, secondAdmin.id);

      const renameLead = await put(
        `/users/${lead.id}`,
        {
          ...userBody({ full_name: 'Renamed Lead', role_codes: ['TEAM_LEAD'] }),
          base_version: 1,
        },
        secondAdmin,
      );
      expect(renameLead.status).toBe(200);
      expect(await teamRowOf(teamX.id)).toEqual(teamXBeforeRename);
      expect(await teamRowOf(teamY.id)).toEqual(teamYBeforeRename);

      // Move eng from inactive teamX to active teamY -> both bump by 1 with updated_by & updated_at.
      await backdateUsers([eng.id]);
      const auditBefore = await getMaxAuditId(db);
      const moveRes = await put(
        `/users/${eng.id}`,
        { ...userBody({ full_name: 'Renamed Member', team_id: teamY.id }), base_version: 2 },
        secondAdmin,
      );
      expect(moveRes.status).toBe(200);
      expectTeamBumped(await teamRowOf(teamX.id), 3, secondAdmin.id);
      expectTeamBumped(await teamRowOf(teamY.id), 2, secondAdmin.id);
      expectUserMoved(await userRowOf(eng.id), teamY.id, 3, secondAdmin.id);
      expect(await getAuditRowsAfter(db, auditBefore, { entity: 'team' })).toHaveLength(0);
    });

    it('T10-06: POST /users with team_id bumps the assigned team by 1 with updated_by, updated_at, user.team_id, and no extra team audit', async () => {
      const lead = await createUser({ role_codes: ['TEAM_LEAD'] });
      const team = await createTeamForT10(lead.id, 'T10-06 Team');
      await backdateTeams([team.id]);
      const auditBefore = await getMaxAuditId(db);

      const body = userBody({ team_id: team.id });
      delete body['locked'];
      const res = await sendJson(server, secondAdmin, 'post', '/users', {
        ...body,
        username: uniqueName('t10.post.'),
      });
      expect(res.status).toBe(201);
      const createdUser = (res.body as { user: UserDto }).user;
      expectCreatedAtVersionOne(createdUser);
      expect(createdUser.team_id).toBe(team.id);
      const snapAfter = await snapshotTeamsAndUsers([team.id], [createdUser.id]);
      expectUserMoved(snapAfter.users[createdUser.id]!, team.id, 1, secondAdmin.id);
      expectTeamBumped(snapAfter.teams[team.id]!, 2, secondAdmin.id);
      expect(
        await getAuditRowsAfter(db, auditBefore, { entity: 'team', entityId: String(team.id) }),
      ).toHaveLength(0);

      const stale = await put(`/teams/${team.id}`, {
        name: team.name,
        lead_user_id: lead.id,
        active: true,
        member_ids: [],
        base_version: 1,
      });
      expect(errorOf(stale)).toEqual(staleVersion(2));
    });

    it('T10-07: PUT /teams/A taking two members from inactive team B bumps A by 1, B by exactly 1, each user by 1 with updated_at', async () => {
      const lead = await createUser({ role_codes: ['TEAM_LEAD'] });
      const teamA = await createTeamForT10(lead.id, 'T10-07 Team A', hnId, true);
      const teamB = await createTeamForT10(lead.id, 'T10-07 Team B', hnId, false);
      const eng1 = await createUser({ team_id: teamB.id });
      const eng2 = await createUser({ team_id: teamB.id });
      // teamB: created (1) + eng1 (2) + eng2 (3).
      expect((await teamRowOf(teamB.id)).version).toBe(3);
      await backdateTeams([teamA.id, teamB.id]);
      await backdateUsers([eng1.id, eng2.id]);

      const auditBefore = await getMaxAuditId(db);
      const res = await put(
        `/teams/${teamA.id}`,
        {
          name: teamA.name,
          lead_user_id: lead.id,
          active: true,
          member_ids: [eng1.id, eng2.id],
          base_version: 1,
        },
        secondAdmin,
      );
      expect(res.status).toBe(200);
      expect((res.body as TeamDto).version).toBe(2);
      expectExactIdSet(
        (res.body as TeamDto).members.map((m) => m.id),
        [eng1.id, eng2.id],
        'T10-07: team A members',
      );

      expectTeamBumped(await teamRowOf(teamA.id), 2, secondAdmin.id);
      expectTeamBumped(await teamRowOf(teamB.id), 4, secondAdmin.id);
      expectUserMoved(await userRowOf(eng1.id), teamA.id, 2, secondAdmin.id);
      expectUserMoved(await userRowOf(eng2.id), teamA.id, 2, secondAdmin.id);

      const allAudits = await getAuditRowsAfter(db, auditBefore);
      expect(allAudits).toHaveLength(3);
      expect(
        allAudits.filter((r) => r.entity === 'team' && r.entity_id === String(teamB.id)),
      ).toHaveLength(0);
      expect(
        allAudits
          .filter((r) => r.entity === 'team' && r.entity_id === String(teamA.id))
          .map((r) => r.field),
      ).toEqual(['member_ids']);
      expect(allAudits.filter((r) => r.entity === 'user').map((r) => r.field)).toEqual([
        'team_id',
        'team_id',
      ]);
    });

    it('T10-07b: PUT /teams/A taking members from two inactive teams B and C bumps A, B, and C each by exactly 1 with updated_at', async () => {
      const lead = await createUser({ role_codes: ['TEAM_LEAD'] });
      const teamA = await createTeamForT10(lead.id, 'T10-07b Team A', hnId, true);
      const teamB = await createTeamForT10(lead.id, 'T10-07b Team B', hnId, false);
      const teamC = await createTeamForT10(lead.id, 'T10-07b Team C', hnId, false);
      const engB1 = await createUser({ team_id: teamB.id });
      const engB2 = await createUser({ team_id: teamB.id });
      const engC1 = await createUser({ team_id: teamC.id });

      expect((await teamRowOf(teamA.id)).version).toBe(1);
      expect((await teamRowOf(teamB.id)).version).toBe(3);
      expect((await teamRowOf(teamC.id)).version).toBe(2);
      await backdateTeams([teamA.id, teamB.id, teamC.id]);
      await backdateUsers([engB1.id, engB2.id, engC1.id]);

      const auditBefore = await getMaxAuditId(db);
      const res = await put(
        `/teams/${teamA.id}`,
        {
          name: teamA.name,
          lead_user_id: lead.id,
          active: true,
          member_ids: [engB1.id, engB2.id, engC1.id],
          base_version: 1,
        },
        secondAdmin,
      );
      expect(res.status).toBe(200);
      expect((res.body as TeamDto).version).toBe(2);
      expectExactIdSet(
        (res.body as TeamDto).members.map((m) => m.id),
        [engB1.id, engB2.id, engC1.id],
        'T10-07b: team A members from B and C',
      );

      expectTeamBumped(await teamRowOf(teamA.id), 2, secondAdmin.id);
      expectTeamBumped(await teamRowOf(teamB.id), 4, secondAdmin.id);
      expectTeamBumped(await teamRowOf(teamC.id), 3, secondAdmin.id);
      expectUserMoved(await userRowOf(engB1.id), teamA.id, 2, secondAdmin.id);
      expectUserMoved(await userRowOf(engB2.id), teamA.id, 2, secondAdmin.id);
      expectUserMoved(await userRowOf(engC1.id), teamA.id, 2, secondAdmin.id);

      const allAudits = await getAuditRowsAfter(db, auditBefore);
      expect(allAudits).toHaveLength(4);
      expect(
        allAudits.filter(
          (r) =>
            r.entity === 'team' &&
            (r.entity_id === String(teamB.id) || r.entity_id === String(teamC.id)),
        ),
      ).toHaveLength(0);
    });

    it('T10-07c: concurrent PUT /teams/A (taking from inactive B and C) with PUT /users produces valid state for either serialization order', async () => {
      expectSafe(
        scopedStationViewer.id !== admin.id && scopedStationViewer.id !== secondAdmin.id,
        'T10-07c initial updated_by sentinel must differ from both writers',
      );
      const lead = await createUser({ role_codes: ['TEAM_LEAD'] });
      const sess1 = await loginFresh(db, server, admin.username, admin.password);
      const sess2 = await loginFresh(db, server, secondAdmin.username, secondAdmin.password);

      // Pair 1: Both writes can succeed in either order (teamA takes engB1 from B & engC1 from C; user edit moves engB2 from B to D).
      {
        const teamA = await createTeamForT10(lead.id, 'T10-07c-1 Team A', hnId, true);
        const teamB = await createTeamForT10(lead.id, 'T10-07c-1 Team B', hnId, false);
        const teamC = await createTeamForT10(lead.id, 'T10-07c-1 Team C', hnId, false);
        const teamD = await createTeamForT10(lead.id, 'T10-07c-1 Team D', hnId, true);
        const engB1 = await createUser({ team_id: teamB.id });
        const engB2 = await createUser({ team_id: teamB.id });
        const engC1 = await createUser({ team_id: teamC.id });

        await backdateTeams([teamA.id, teamB.id, teamC.id, teamD.id]);
        await backdateUsers([engB1.id, engB2.id, engC1.id]);
        const before = await snapshotTeamsAndUsers(
          [teamA.id, teamB.id, teamC.id, teamD.id],
          [engB1.id, engB2.id, engC1.id],
        );

        const [teamRes, userRes] = await Promise.all([
          put(
            `/teams/${teamA.id}`,
            {
              name: teamA.name,
              lead_user_id: lead.id,
              active: true,
              member_ids: [engB1.id, engC1.id],
              base_version: before.teams[teamA.id]!.version,
            },
            sess1,
          ),
          put(
            `/users/${engB2.id}`,
            { ...userBody({ team_id: teamD.id }), base_version: before.users[engB2.id]!.version },
            sess2,
          ),
        ]);

        expect(teamRes.status).toBe(200);
        expect(userRes.status).toBe(200);

        const after = await snapshotTeamsAndUsers(
          [teamA.id, teamB.id, teamC.id, teamD.id],
          [engB1.id, engB2.id, engC1.id],
        );
        expectTeamBumped(after.teams[teamA.id]!, before.teams[teamA.id]!.version + 1, admin.id);
        expect(after.teams[teamB.id]!.version).toBe(before.teams[teamB.id]!.version + 2);
        expect(after.teams[teamB.id]!.updated_at.getTime()).toBeGreaterThan(OLD_TS.getTime());
        expect([admin.id, secondAdmin.id]).toContain(after.teams[teamB.id]!.updated_by);
        expectTeamBumped(after.teams[teamC.id]!, before.teams[teamC.id]!.version + 1, admin.id);
        expectTeamBumped(
          after.teams[teamD.id]!,
          before.teams[teamD.id]!.version + 1,
          secondAdmin.id,
        );

        expectUserMoved(
          after.users[engB1.id]!,
          teamA.id,
          before.users[engB1.id]!.version + 1,
          admin.id,
        );
        expectUserMoved(
          after.users[engC1.id]!,
          teamA.id,
          before.users[engC1.id]!.version + 1,
          admin.id,
        );
        expectUserMoved(
          after.users[engB2.id]!,
          teamD.id,
          before.users[engB2.id]!.version + 1,
          secondAdmin.id,
        );
      }

      // Pair 2: Overlapping target user engShared (in inactive B) — teamA takes [engShared, engC1] while user edit moves engShared to active D.
      // Exactly one succeeds (200) and the other gets 409 (STALE_VERSION if team won, CONFLICT if user won).
      {
        const teamA = await createTeamForT10(lead.id, 'T10-07c-2 Team A', hnId, true);
        const teamB = await createTeamForT10(lead.id, 'T10-07c-2 Team B', hnId, false);
        const teamC = await createTeamForT10(lead.id, 'T10-07c-2 Team C', hnId, false);
        const teamD = await createTeamForT10(lead.id, 'T10-07c-2 Team D', hnId, true);
        const engShared = await createUser({ team_id: teamB.id });
        const engC1 = await createUser({ team_id: teamC.id });

        await backdateTeams([teamA.id, teamB.id, teamC.id, teamD.id]);
        await backdateUsers([engShared.id, engC1.id]);
        const before = await snapshotTeamsAndUsers(
          [teamA.id, teamB.id, teamC.id, teamD.id],
          [engShared.id, engC1.id],
        );

        const [teamRes, userRes] = await Promise.all([
          put(
            `/teams/${teamA.id}`,
            {
              name: teamA.name,
              lead_user_id: lead.id,
              active: true,
              member_ids: [engShared.id, engC1.id],
              base_version: before.teams[teamA.id]!.version,
            },
            sess1,
          ),
          put(
            `/users/${engShared.id}`,
            {
              ...userBody({ team_id: teamD.id }),
              base_version: before.users[engShared.id]!.version,
            },
            sess2,
          ),
        ]);

        const after = await snapshotTeamsAndUsers(
          [teamA.id, teamB.id, teamC.id, teamD.id],
          [engShared.id, engC1.id],
        );

        if (teamRes.status === 200) {
          expect(errorOf(userRes)).toEqual(staleVersion(before.users[engShared.id]!.version + 1));
          expectTeamBumped(after.teams[teamA.id]!, before.teams[teamA.id]!.version + 1, admin.id);
          expectTeamBumped(after.teams[teamB.id]!, before.teams[teamB.id]!.version + 1, admin.id);
          expectTeamBumped(after.teams[teamC.id]!, before.teams[teamC.id]!.version + 1, admin.id);
          expect(after.teams[teamD.id]).toEqual(before.teams[teamD.id]);
          expectUserMoved(
            after.users[engShared.id]!,
            teamA.id,
            before.users[engShared.id]!.version + 1,
            admin.id,
          );
          expectUserMoved(
            after.users[engC1.id]!,
            teamA.id,
            before.users[engC1.id]!.version + 1,
            admin.id,
          );
        } else {
          expect(userRes.status).toBe(200);
          expect(errorOf(teamRes)).toMatchObject({ status: 409, code: 'CONFLICT' });
          expect(after.teams[teamA.id]).toEqual(before.teams[teamA.id]);
          expectTeamBumped(
            after.teams[teamB.id]!,
            before.teams[teamB.id]!.version + 1,
            secondAdmin.id,
          );
          expect(after.teams[teamC.id]).toEqual(before.teams[teamC.id]);
          expectTeamBumped(
            after.teams[teamD.id]!,
            before.teams[teamD.id]!.version + 1,
            secondAdmin.id,
          );
          expectUserMoved(
            after.users[engShared.id]!,
            teamD.id,
            before.users[engShared.id]!.version + 1,
            secondAdmin.id,
          );
          expect(after.users[engC1.id]).toEqual(before.users[engC1.id]);
        }
      }
    });

    it('T10-08: check order — 404 before STALE_VERSION (no details), and STALE_VERSION (sending 1 against v2) before business rules', async () => {
      const NOT_FOUND = errorWithoutDetails(404, 'NOT_FOUND');

      await createCustomRole(db, {
        code: 'T10_LOCAL_ST_MGR',
        permissions: ['station.manage'],
      });
      const localCoord = await createLoginUser(['COORD']);
      const localStationMgr = await createLoginUser(['T10_LOCAL_ST_MGR']);

      const leadHn = await createUser({ role_codes: ['TEAM_LEAD'], station_ids: [hnId] });
      const leadHcm = await createUser({ role_codes: ['TEAM_LEAD'], station_ids: [hcmId] });
      const engHn = await createUser({ station_ids: [hnId] });
      const engHcm = await createUser({ station_ids: [hcmId] });

      const teamHn = await createTeamForT10(leadHn.id, 'T10-08 HN Team', hnId);
      const teamHcm = await createTeamForT10(leadHcm.id, 'T10-08 HCM Team', hcmId);
      const otherActiveTeam = await createTeamForT10(leadHn.id, 'T10-08 Active Team', hnId);
      const busyEng = await createUser({ station_ids: [hnId], team_id: otherActiveTeam.id });

      const childStRes = await sendJson(server, admin, 'post', '/stations', {
        parent_id: hnId,
        name: 'T10-08 Child Station',
        type: 'BRANCH',
        province: 'Ha Noi',
        city: 'Ha Noi',
        active: true,
      });
      expect(childStRes.status).toBe(201);
      const childSt = childStRes.body as StationDto;

      // Bump teamHn, teamHcm, childSt, and hcmId to version >= 2 so stale checks truly send an OLD version (1 < current).
      const bumpHnTeam = await put(`/teams/${teamHn.id}`, {
        name: 'T10-08 HN Team V2',
        lead_user_id: leadHn.id,
        active: true,
        member_ids: [],
        base_version: 1,
      });
      expect(bumpHnTeam.status).toBe(200);
      expect((bumpHnTeam.body as TeamDto).version).toBe(2);

      const bumpHcmTeam = await put(`/teams/${teamHcm.id}`, {
        name: 'T10-08 HCM Team V2',
        lead_user_id: leadHcm.id,
        active: true,
        member_ids: [],
        base_version: 1,
      });
      expect(bumpHcmTeam.status).toBe(200);
      expect((bumpHcmTeam.body as TeamDto).version).toBe(2);

      const bumpChildSt = await put(`/stations/${childSt.id}`, {
        parent_id: hnId,
        name: 'T10-08 Child Station V2',
        type: 'BRANCH',
        province: 'Ha Noi',
        city: 'Ha Noi',
        active: true,
        base_version: 1,
      });
      expect(bumpChildSt.status).toBe(200);
      expect((bumpChildSt.body as StationDto).version).toBe(2);

      const hcmBefore = await versionOf(db, 'station', hcmId);
      const bumpHcmSt = await put(`/stations/${hcmId}`, {
        parent_id: null,
        name: `T10-08 HCM Station V${hcmBefore + 1}`,
        type: 'OPT',
        active: true,
        base_version: hcmBefore,
      });
      expect(bumpHcmSt.status).toBe(200);

      // 1. Out of scope or nonexistent -> 404 without details even with truly stale base_version 1.
      for (const res of [
        await put('/teams/999999', {
          name: 'Missing',
          lead_user_id: leadHn.id,
          active: true,
          member_ids: [],
          base_version: 1,
        }),
        await put(
          `/teams/${teamHcm.id}`,
          {
            name: 'Outside',
            lead_user_id: leadHn.id,
            active: true,
            member_ids: [],
            base_version: 1,
          },
          localCoord,
        ),
        await put('/stations/999999', {
          parent_id: null,
          name: 'Missing',
          type: 'OPT',
          active: true,
          base_version: 1,
        }),
        await put(
          `/stations/${hcmId}`,
          {
            parent_id: null,
            name: 'Outside',
            type: 'OPT',
            active: true,
            base_version: hcmBefore,
          },
          localStationMgr,
        ),
      ]) {
        expect(errorOf(res)).toEqual(NOT_FOUND);
      }

      // 2. Team in scope (v2) + invalid lead -> 409 STALE_VERSION when sending 1, 422 when sending 2.
      const invalidLeadBody = {
        name: 'T10-08 HN Team V2',
        lead_user_id: engHn.id,
        active: true,
        member_ids: [],
      };
      expect(
        errorOf(await put(`/teams/${teamHn.id}`, { ...invalidLeadBody, base_version: 1 })),
      ).toEqual(staleVersion(2));
      expect(
        errorOf(await put(`/teams/${teamHn.id}`, { ...invalidLeadBody, base_version: 2 })),
      ).toMatchObject({ status: 422, code: 'TEAM_LEAD_NOT_ELIGIBLE' });

      // 3. Team in scope (v2) + out-of-scope member -> 409 STALE_VERSION when sending 1, 422 when sending 2.
      const outMemberBody = {
        name: 'T10-08 HN Team V2',
        lead_user_id: leadHn.id,
        active: true,
        member_ids: [engHcm.id],
      };
      expect(
        errorOf(await put(`/teams/${teamHn.id}`, { ...outMemberBody, base_version: 1 })),
      ).toEqual(staleVersion(2));
      const outMemberCurrent = await put(`/teams/${teamHn.id}`, {
        ...outMemberBody,
        base_version: 2,
      });
      expect(errorOf(outMemberCurrent)).toMatchObject({
        status: 422,
        code: 'TEAM_MEMBER_OUT_OF_SCOPE',
      });

      // 4. Team in scope (v2) + member in another active team -> 409 STALE_VERSION when sending 1, 409 CONFLICT when sending 2.
      const conflictMemberBody = {
        name: 'T10-08 HN Team V2',
        lead_user_id: leadHn.id,
        active: true,
        member_ids: [busyEng.id],
      };
      expect(
        errorOf(await put(`/teams/${teamHn.id}`, { ...conflictMemberBody, base_version: 1 })),
      ).toEqual(staleVersion(2));
      const conflictCurrent = await put(`/teams/${teamHn.id}`, {
        ...conflictMemberBody,
        base_version: 2,
      });
      expect(errorOf(conflictCurrent)).toMatchObject({ status: 409, code: 'CONFLICT' });

      // 5. Station in scope (v2) + self-parent -> 409 STALE_VERSION when sending 1, 422 STATION_CYCLE when sending 2.
      const selfParentBody = {
        parent_id: childSt.id,
        name: 'T10-08 Child Station V2',
        type: 'BRANCH',
        province: 'Ha Noi',
        city: 'Ha Noi',
        active: true,
      };
      expect(
        errorOf(await put(`/stations/${childSt.id}`, { ...selfParentBody, base_version: 1 })),
      ).toEqual(staleVersion(2));
      expect(
        errorOf(await put(`/stations/${childSt.id}`, { ...selfParentBody, base_version: 2 })),
      ).toMatchObject({ status: 422, code: 'STATION_CYCLE' });

      // 6. Editing child station bumps only child (2 -> 3), never parent or grandchild.
      const grandChildRes = await sendJson(server, admin, 'post', '/stations', {
        parent_id: childSt.id,
        name: 'T10-08 Grandchild Station',
        type: 'BRANCH',
        active: true,
      });
      expect(grandChildRes.status).toBe(201);
      const grandChild = grandChildRes.body as StationDto;
      const parentBefore = await versionOf(db, 'station', hnId);
      const editChild = await put(`/stations/${childSt.id}`, {
        parent_id: hnId,
        name: 'T10-08 Child Renamed',
        type: 'BRANCH',
        province: 'Ha Noi',
        city: 'Ha Noi',
        active: true,
        base_version: 2,
      });
      expect(editChild.status).toBe(200);
      expect((editChild.body as StationDto).version).toBe(3);
      expect(await versionOf(db, 'station', hnId)).toBe(parentBefore);
      expect(await versionOf(db, 'station', childSt.id)).toBe(3);
      expect(await versionOf(db, 'station', grandChild.id)).toBe(1);
    });

    it('T10-09: each rejected team write (422, CONFLICT) leaves every involved team and user snapshot untouched and writes no audit', async () => {
      const lead = await createUser({ role_codes: ['TEAM_LEAD'] });
      const teamA = await createTeamForT10(lead.id, 'T10-09 Team A', hnId, true);
      const teamB = await createTeamForT10(lead.id, 'T10-09 Team B', hnId, false);
      const teamC = await createTeamForT10(lead.id, 'T10-09 Team C', hnId, true);
      const engInactive = await createUser({ team_id: teamB.id });
      const engActive = await createUser({ team_id: teamC.id });
      const engHcm = await createUser({ station_ids: [hcmId] });

      await backdateTeams([teamA.id, teamB.id, teamC.id]);
      await backdateUsers([lead.id, engInactive.id, engActive.id, engHcm.id]);

      const takeSnapshot = async () => ({
        teamA: await teamRowOf(teamA.id),
        teamB: await teamRowOf(teamB.id),
        teamC: await teamRowOf(teamC.id),
        lead: await userRowOf(lead.id),
        engInactive: await userRowOf(engInactive.id),
        engActive: await userRowOf(engActive.id),
        engHcm: await userRowOf(engHcm.id),
        maxAuditId: await getMaxAuditId(db),
      });

      const before = await takeSnapshot();

      // 1. 422 TEAM_MEMBER_OUT_OF_SCOPE (includes engInactive from inactive teamB and engHcm)
      const res422Member = await put(
        `/teams/${teamA.id}`,
        {
          name: 'T10-09 Changed',
          lead_user_id: lead.id,
          active: true,
          member_ids: [engInactive.id, engHcm.id],
          base_version: 1,
        },
        secondAdmin,
      );
      expect(errorOf(res422Member)).toMatchObject({
        status: 422,
        code: 'TEAM_MEMBER_OUT_OF_SCOPE',
      });
      expect(await takeSnapshot()).toEqual(before);

      // 2. 409 CONFLICT (includes engInactive from inactive teamB and engActive from active teamC)
      const res409Conflict = await put(
        `/teams/${teamA.id}`,
        {
          name: 'T10-09 Changed',
          lead_user_id: lead.id,
          active: true,
          member_ids: [engInactive.id, engActive.id],
          base_version: 1,
        },
        secondAdmin,
      );
      expect(errorOf(res409Conflict)).toMatchObject({ status: 409, code: 'CONFLICT' });
      expect(await takeSnapshot()).toEqual(before);

      // 3. 422 TEAM_LEAD_NOT_ELIGIBLE (invalid lead + member from inactive teamB)
      const res422Lead = await put(
        `/teams/${teamA.id}`,
        {
          name: 'T10-09 Changed',
          lead_user_id: engInactive.id,
          active: true,
          member_ids: [engInactive.id],
          base_version: 1,
        },
        secondAdmin,
      );
      expect(errorOf(res422Lead)).toMatchObject({
        status: 422,
        code: 'TEAM_LEAD_NOT_ELIGIBLE',
      });
      expect(await takeSnapshot()).toEqual(before);
    });
  });
});
