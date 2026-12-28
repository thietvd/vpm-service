import { RequestMethod, type ExecutionContext } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { MetadataScanner, ModulesContainer } from '@nestjs/core';
import { PERMISSIONS, ROLE_CODES, type Permission } from '@vpm/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { IS_PUBLIC_KEY } from '../../src/modules/m1-platform/core/auth.guard.js';
import { PermissionGuard } from '../../src/modules/m1-platform/core/permission.guard.js';
import { PermissionService } from '../../src/modules/m1-platform/core/permission.service.js';
import { REQUIRED_PERMISSIONS_KEY } from '../../src/modules/m1-platform/core/require-permission.js';
import { rolePermissions } from '../../src/modules/m1-platform/schema.js';
import { assignRolesToUser, createAndLoginUser, type LoggedInTestUser } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { insertTestUser } from '../helpers/test-user.js';
import { createCustomRole } from '../helpers/writer-verification.js';
import { DEFAULT_PERMISSIONS, ROUTE_POLICY, type RoutePolicy } from './route-policy.js';

const PREFIX = '/api/v1';
type Metatype = abstract new (...args: never[]) => object;

/** `PUBLIC`, `LOGIN`, or the permissions in order, joined by `|`. */
const accessOf = (policy: RoutePolicy) =>
  policy.kind === 'PERMISSION' ? [...policy.anyOf].sort().join('|') : policy.kind;

interface DeclaredRoute {
  access: string;
  handler: unknown;
}

/** Reads what the guards read, with their rule: the handler first, then the class. */
function declaredRoutes(controllers: readonly Metatype[]): Map<string, DeclaredRoute> {
  const found = new Map<string, DeclaredRoute>();
  const scanner = new MetadataScanner();
  const partsOf = (target: object) =>
    [Reflect.getMetadata(PATH_METADATA, target) as string | string[]].flat();
  for (const controller of controllers) {
    const proto = controller.prototype as Record<string, unknown>;
    for (const name of scanner.getAllMethodNames(proto)) {
      const handler = proto[name];
      if (typeof handler !== 'function' || !Reflect.hasMetadata(METHOD_METADATA, handler)) continue;
      const read = <T>(key: string) =>
        (Reflect.getMetadata(key, handler) ?? Reflect.getMetadata(key, controller)) as
          T | undefined;
      const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number];
      const codes = [...(read<string[]>(REQUIRED_PERMISSIONS_KEY) ?? [])].sort();
      const access = read<boolean>(IS_PUBLIC_KEY) === true ? 'PUBLIC' : codes.join('|') || 'LOGIN';
      for (const base of partsOf(controller)) {
        for (const own of partsOf(handler)) {
          const path = `${base}/${own}`.split('/').filter((part) => part !== '');
          const route = `${method} /${path.join('/')}`;
          if (found.has(route)) throw new Error(`Two handlers for ${route}`);
          found.set(route, { access, handler });
        }
      }
    }
  }
  return found;
}

function findProblems(
  declared: ReadonlyMap<string, Pick<DeclaredRoute, 'access'>>,
  policy: Readonly<Record<string, RoutePolicy>>,
): string[] {
  const problems: string[] = [];
  for (const [route, { access }] of declared) {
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
  let roleCode: string;
  let roleId: number;
  let declared: Map<string, DeclaredRoute>;

  /** What `PermissionGuard` itself decided for the last call; null when it did not run. */
  let decision: { handler: unknown; passed: boolean } | null = null;

  beforeAll(async () => {
    const { canActivate } = PermissionGuard.prototype as {
      canActivate: (this: PermissionGuard, context: ExecutionContext) => Promise<boolean>;
    };
    vi.spyOn(PermissionGuard.prototype, 'canActivate').mockImplementation(async function (
      this: PermissionGuard,
      context,
    ) {
      decision = { handler: context.getHandler(), passed: false };
      const passed = await canActivate.call(this, context);
      decision.passed = passed;
      return passed;
    });
    testApp = await createTestApp();
    const modules = [...testApp.app.get(ModulesContainer).values()];
    const controllers = new Set(
      modules.flatMap((module) =>
        [...module.controllers.values()].map(({ metatype }) => metatype as Metatype),
      ),
    );
    declared = declaredRoutes([...controllers]);
    origin = await testApp.app.getUrl();
    const role = await createCustomRole(testApp.db, { code: 'POLICY_PROBE', permissions: [] });
    roleId = role.id;
    roleCode = role.code;
    user = await createAndLoginUser(testApp.db, testApp.app.getHttpServer(), {
      username: 'policy.probe',
      roleCodes: [role.code],
    });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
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

  /**
   * The ids do not exist and there is no body, so that a call that is let in changes nothing.
   * `problem` is null when the call came to the handler of the route and the guard did as `expected`.
   */
  async function call(
    route: string,
    as: LoggedInTestUser | null,
    expected: 'NO_SESSION' | 'REFUSED' | 'PASSED',
  ): Promise<string | null> {
    const [method, path] = route.split(' ') as [string, string];
    const url = origin + PREFIX + path.replace(':group', 'GENDER').replace(/:\w+/g, '2147483647');
    const headers = as ? { Cookie: as.cookie, 'X-CSRF-Token': as.csrfToken } : undefined;
    decision = null;
    // `fetch` keeps its connection for the hundreds of calls; supertest opens one for each.
    const res = await fetch(url, { method, headers, redirect: 'manual' });
    const text = await res.text();
    const seen = decision as { handler: unknown; passed: boolean } | null;

    if (expected === 'NO_SESSION')
      return res.status === 401 && seen === null ? null : `${route}: ${res.status} without session`;
    if (seen?.handler !== declared.get(route)?.handler) return `${route}: another handler answers`;
    if (expected === 'PASSED')
      return seen?.passed && ![401, 403].includes(res.status) && res.status < 500
        ? null
        : `${route}: ${res.status}, the guard ${seen?.passed ? 'let it in' : 'refused'}`;
    const { code } = JSON.parse(text || '{}') as { code?: string };
    return seen?.passed === false && res.status === 403 && code === 'FORBIDDEN'
      ? null
      : `${route}: ${res.status}, the guard ${seen?.passed ? 'let it in' : 'refused'}`;
  }

  const byKind = <K extends RoutePolicy['kind']>(kind: K) =>
    Object.entries(ROUTE_POLICY).filter(
      (entry): entry is [string, Extract<RoutePolicy, { kind: K }>] => entry[1].kind === kind,
    );

  it('every route is declared as the policy says, and none is missing', () => {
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
          ['GET /a', { access: 'LOGIN' }],
          ['GET /new', { access: 'LOGIN' }],
        ]),
        policy,
      ),
    ).toEqual([
      'GET /a: LOGIN, expected audit.view',
      'GET /gone: no such route',
      'GET /new: not in ROUTE_POLICY',
    ]);
  });

  it('the default roles have exactly their permissions, and with them their routes', async () => {
    const service = testApp.app.get(PermissionService);
    const held = new Map<string, readonly string[]>();
    for (const code of ROLE_CODES) {
      const { id } = await insertTestUser(testApp.db, { username: `policy.${code.toLowerCase()}` });
      await assignRolesToUser(testApp.db, id, [code]);
      held.set(code, [...(await service.permissionsOf(id))].sort());
    }
    for (const code of ROLE_CODES) {
      expect(held.get(code), code).toEqual([...DEFAULT_PERMISSIONS[code]].sort());
    }
    const wrong = byKind('PERMISSION').flatMap(([route, policy]) =>
      ROLE_CODES.filter(
        (code) =>
          policy.anyOf.some((item) => held.get(code)!.includes(item)) !==
          (policy.roles as readonly string[]).includes(code),
      ).map((code) => `${route}: ${code}`),
    );
    expect(wrong).toEqual([]);
  });

  it('401 without a session, on every route that is not public', async () => {
    const wrong: (string | null)[] = [];
    for (const [route, policy] of Object.entries(ROUTE_POLICY)) {
      if (policy.kind !== 'PUBLIC') wrong.push(await call(route, null, 'NO_SESSION'));
    }
    expect(wrong.filter(Boolean)).toEqual([]);
  }, 60_000);

  it('the guard refuses every permission but the needed ones, and takes each of them alone', async () => {
    const groups = new Map<string, { anyOf: readonly Permission[]; routes: string[] }>();
    for (const [route, policy] of byKind('PERMISSION')) {
      const group = groups.get(accessOf(policy)) ?? { anyOf: policy.anyOf, routes: [] };
      group.routes.push(route);
      groups.set(accessOf(policy), group);
    }
    const wrong: (string | null)[] = [];
    for (const { anyOf, routes } of groups.values()) {
      await grant(PERMISSIONS.filter((code) => !anyOf.includes(code)));
      for (const route of routes) wrong.push(await call(route, user, 'REFUSED'));
      for (const code of anyOf) {
        await grant([code]);
        for (const route of routes) wrong.push(await call(route, user, 'PASSED'));
      }
    }
    expect(wrong.filter(Boolean)).toEqual([]);
  }, 60_000);

  it('a user without any permission may use the routes that need only a session', async () => {
    await grant([]);
    // Its own user: the logout comes last and ends the session.
    const guest = await createAndLoginUser(testApp.db, testApp.app.getHttpServer(), {
      username: 'policy.guest',
      roleCodes: [roleCode],
    });
    const wrong: (string | null)[] = [];
    const last = 'POST /auth/logout';
    for (const [route] of byKind('LOGIN')) {
      if (route !== last) wrong.push(await call(route, guest, 'PASSED'));
    }
    wrong.push(await call(last, guest, 'PASSED'), await call('GET /me', guest, 'NO_SESSION'));
    expect(wrong.filter(Boolean)).toEqual([]);
  });

  it('the public routes need no session', async () => {
    const wrong: (string | null)[] = [];
    for (const [route] of byKind('PUBLIC')) wrong.push(await call(route, null, 'PASSED'));
    expect(wrong.filter(Boolean)).toEqual([]);
  });
});
