import type { Server } from 'node:http';
import type { RoleDto, TeamDto, UserDto } from '@vpm/shared';
import { asc, eq, sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectSafe } from '../../../web/e2e/helpers-core.js';
import type { Db } from '../../src/db/client.js';
import { roles, userRoles, users } from '../../src/modules/m1-platform/schema.js';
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
  getMaxAuditId,
  loginFresh,
} from '../helpers/writer-verification.js';

describe('Record versions of users and roles (#153, e2e)', { timeout: 30_000 }, () => {
  let testApp: TestApp;
  let server: Server;
  let db: Db;
  let admin: LoggedInTestUser;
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
      db.execute(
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
      const res = await put(`/teams/${team.id}`, {
        name: team.name,
        lead_user_id: leadId,
        active: true,
        member_ids: memberIds,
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
});
