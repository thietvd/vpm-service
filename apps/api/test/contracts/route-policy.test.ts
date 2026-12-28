import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { ModulesContainer } from '@nestjs/core';
import { PERMISSIONS, ROLE_CODES, type Permission } from '@vpm/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IS_PUBLIC_KEY } from '../../src/modules/m1-platform/core/auth.guard.js';
import { PermissionService } from '../../src/modules/m1-platform/core/permission.service.js';
import { REQUIRED_PERMISSIONS_KEY } from '../../src/modules/m1-platform/core/require-permission.js';
import { rolePermissions } from '../../src/modules/m1-platform/schema.js';
import { assignRolesToUser, createAndLoginUser, type LoggedInTestUser } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { insertTestUser } from '../helpers/test-user.js';
import { createCustomRole } from '../helpers/writer-verification.js';
import { ROUTE_POLICY, type RoutePolicy } from './route-policy.js';

const PREFIX = '/api/v1';
type Metatype = abstract new (...args: never[]) => object;

/** `PUBLIC`, `LOGIN`, or the permissions in order, joined by `|`. */
const accessOf = (policy: RoutePolicy) =>
  policy.kind === 'PERMISSION' ? [...policy.anyOf].sort().join('|') : policy.kind;

/** Reads what the guards read, with their rule: the handler first, then the class. */
function declaredRoutes(controllers: readonly Metatype[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const controller of controllers) {
    const base = Reflect.getMetadata(PATH_METADATA, controller) as string;
    const proto = controller.prototype as Record<string, unknown>;
    for (const name of Object.getOwnPropertyNames(proto)) {
      const handler = proto[name];
      if (typeof handler !== 'function' || !Reflect.hasMetadata(METHOD_METADATA, handler)) continue;
      const read = <T>(key: string) =>
        (Reflect.getMetadata(key, handler) ?? Reflect.getMetadata(key, controller)) as
          T | undefined;
      const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number];
      const path = [base, Reflect.getMetadata(PATH_METADATA, handler) as string]
        .flatMap((part) => part.split('/'))
        .filter((part) => part !== '')
        .join('/');
      const codes = [...(read<string[]>(REQUIRED_PERMISSIONS_KEY) ?? [])].sort();
      const access = read<boolean>(IS_PUBLIC_KEY) === true ? 'PUBLIC' : codes.join('|') || 'LOGIN';
      found.set(`${method} /${path}`, access);
    }
  }
  return found;
}

function findProblems(
  declared: ReadonlyMap<string, string>,
  policy: Readonly<Record<string, RoutePolicy>>,
): string[] {
  const problems: string[] = [];
  for (const [route, access] of declared) {
    const expected = policy[route];
    if (expected === undefined) problems.push(`${route}: not in ROUTE_POLICY`);
    else if (accessOf(expected) !== access)
      problems.push(`${route}: ${access}, expected ${accessOf(expected)}`);
  }
  for (const route of Object.keys(policy)) {
    if (!declared.has(route)) problems.push(`${route}: no such route`);
  }
  return problems.sort();
}

describe('route policy', () => {
  let testApp: TestApp;
  let origin: string;
  let user: LoggedInTestUser;
  let roleId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    origin = await testApp.app.getUrl();
    const role = await createCustomRole(testApp.db, { code: 'POLICY_PROBE', permissions: [] });
    roleId = role.id;
    user = await createAndLoginUser(testApp.db, testApp.app.getHttpServer(), {
      username: 'policy.probe',
      roleCodes: [role.code],
    });
  });

  afterAll(async () => {
    await testApp.close();
  });

  async function grant(permissions: readonly Permission[]): Promise<void> {
    const now = new Date();
    await testApp.db.delete(rolePermissions).where(eq(rolePermissions.role_id, roleId));
    if (permissions.length === 0) return;
    await testApp.db.insert(rolePermissions).values(
      permissions.map((permission) => ({
        role_id: roleId,
        permission,
        created_at: now,
        updated_at: now,
      })),
    );
  }

  /** The ids do not exist, and there is no body: a call that is let in changes nothing. */
  async function call(route: string, as?: LoggedInTestUser): Promise<number> {
    const [method, path] = route.split(' ') as [string, string];
    const url = origin + PREFIX + path.replace(':group', 'GENDER').replace(/:\w+/g, '2147483647');
    const headers = as ? { Cookie: as.cookie, 'X-CSRF-Token': as.csrfToken } : undefined;
    // `fetch` keeps its connection for the hundreds of calls; supertest opens one for each.
    const res = await fetch(url, { method, headers });
    await res.arrayBuffer();
    return res.status;
  }

  const byKind = <K extends RoutePolicy['kind']>(kind: K) =>
    Object.entries(ROUTE_POLICY).filter(
      (entry): entry is [string, Extract<RoutePolicy, { kind: K }>] => entry[1].kind === kind,
    );

  it('every route is declared as the policy says, and none is missing', () => {
    const modules = [...testApp.app.get(ModulesContainer).values()];
    const controllers = new Set(
      modules.flatMap((module) =>
        [...module.controllers.values()].map(({ metatype }) => metatype as Metatype),
      ),
    );
    const declared = declaredRoutes([...controllers]);
    expect(findProblems(declared, ROUTE_POLICY)).toEqual([]);

    // The router of Express: no route may escape the reading of the metadata.
    const { router } = testApp.app.getHttpAdapter().getInstance() as {
      router: { stack: { route?: { path: string; methods: Record<string, boolean> } }[] };
    };
    const registered = router.stack.flatMap(({ route }) =>
      route === undefined
        ? []
        : Object.keys(route.methods).map(
            (method) => `${method.toUpperCase()} ${route.path.replace(PREFIX, '')}`,
          ),
    );
    expect(registered.sort()).toEqual([...declared.keys()].sort());
  });

  it('names a route that is new, gone, or declared differently', () => {
    const policy: Record<string, RoutePolicy> = {
      'GET /a': { kind: 'PERMISSION', anyOf: ['audit.view'], roles: ['ADMIN'] },
      'GET /gone': { kind: 'PUBLIC' },
    };
    expect(
      findProblems(
        new Map([
          ['GET /a', 'LOGIN'],
          ['GET /new', 'LOGIN'],
        ]),
        policy,
      ),
    ).toEqual([
      'GET /a: LOGIN, expected audit.view',
      'GET /gone: no such route',
      'GET /new: not in ROUTE_POLICY',
    ]);
  });

  it('the default roles have exactly the permissions of their routes', async () => {
    const service = testApp.app.get(PermissionService);
    const held = new Map<string, readonly string[]>();
    for (const code of ROLE_CODES) {
      const { id } = await insertTestUser(testApp.db, { username: `policy.${code.toLowerCase()}` });
      await assignRolesToUser(testApp.db, id, [code]);
      held.set(code, await service.permissionsOf(id));
    }
    const wrong = byKind('PERMISSION').flatMap(([route, policy]) =>
      ROLE_CODES.filter((code) => {
        const has = policy.anyOf.some((item) => held.get(code)!.includes(item));
        return has !== (policy.roles as readonly string[]).includes(code);
      }).map((code) => `${route}: ${code}`),
    );
    expect(wrong).toEqual([]);
  });

  it('401 without a session, on every route that is not public', async () => {
    const wrong: string[] = [];
    for (const [route, policy] of Object.entries(ROUTE_POLICY)) {
      if (policy.kind === 'PUBLIC') continue;
      const status = await call(route);
      if (status !== 401) wrong.push(`${route}: ${status}`);
    }
    expect(wrong).toEqual([]);
  });

  it(
    '403 with every permission but the needed ones, and let in with each of them alone',
    { timeout: 60_000 },
    async () => {
      const groups = new Map<string, [string, readonly Permission[]][]>();
      for (const [route, policy] of byKind('PERMISSION')) {
        const key = accessOf(policy);
        groups.set(key, [...(groups.get(key) ?? []), [route, policy.anyOf]]);
      }
      const wrong: string[] = [];
      for (const group of groups.values()) {
        const anyOf = group[0]![1];
        await grant(PERMISSIONS.filter((code) => !anyOf.includes(code)));
        for (const [route] of group) {
          const status = await call(route, user);
          if (status !== 403) wrong.push(`${route}: ${status} without ${anyOf.join('|')}`);
        }
        for (const code of anyOf) {
          await grant([code]);
          for (const [route] of group) {
            const status = await call(route, user);
            if (status === 401 || status === 403 || status >= 500)
              wrong.push(`${route}: ${status} with ${code} alone`);
          }
        }
      }
      expect(wrong).toEqual([]);
    },
  );

  it('a user without any permission may use the routes that need only a session', async () => {
    await grant([]);
    const wrong: string[] = [];
    for (const [route] of byKind('LOGIN')) {
      if (route === 'POST /auth/logout') continue; // It would end the session of this test.
      const status = await call(route, user);
      if (status === 401 || status === 403 || status >= 500) wrong.push(`${route}: ${status}`);
    }
    expect(wrong).toEqual([]);
  });
});
