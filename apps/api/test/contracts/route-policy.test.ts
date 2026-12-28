import { Controller, Get, Post, RequestMethod, type ExecutionContext } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { MetadataScanner, ModulesContainer } from '@nestjs/core';
import { PERMISSIONS, ROLE_CODES, type Permission } from '@vpm/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { IS_PUBLIC_KEY, Public } from '../../src/modules/m1-platform/core/auth.guard.js';
import { PermissionGuard } from '../../src/modules/m1-platform/core/permission.guard.js';
import { PermissionService } from '../../src/modules/m1-platform/core/permission.service.js';
import {
  ALLOW_ANY_USER_KEY,
  AllowAnyUser,
  declaredAccess,
  REQUIRED_PERMISSIONS_KEY,
  RequirePermission,
} from '../../src/modules/m1-platform/core/require-permission.js';
import {
  REQUIRE_WEB_SESSION_KEY,
  RequireWebSession,
} from '../../src/modules/m1-platform/core/web-session.guard.js';
import { rolePermissions } from '../../src/modules/m1-platform/schema.js';
import { assignRolesToUser, createAndLoginUser, type LoggedInTestUser } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { insertTestUser } from '../helpers/test-user.js';
import { createCustomRole } from '../helpers/writer-verification.js';
import { DEFAULT_PERMISSIONS, ROUTE_POLICY, type RoutePolicy } from './route-policy.js';

const PREFIX = '/api/v1';
type Metatype = abstract new (...args: never[]) => object;

const permissionText = (anyOf: readonly Permission[]) => [...anyOf].sort().join('|');
const WEB_ONLY = ', web only';

/** `PUBLIC`, `LOGIN`, or the permissions in order, joined by `|`, then `, web only` if it is so. */
const accessOf = (policy: RoutePolicy) =>
  policy.kind === 'PERMISSION'
    ? permissionText(policy.anyOf) + (policy.webOnly ? WEB_ONLY : '')
    : policy.kind;

/**
 * The same words for what the code declares, and two that no policy has: `NONE`, and `@Public` on
 * either level next to a declaration that the guard then ignores.
 */
function accessDeclared(handler: object, controller: object): string {
  const has = (key: string) =>
    [handler, controller].some((target) => Reflect.hasMetadata(key, target));
  const declared = declaredAccess(handler, controller);
  let access = typeof declared === 'string' ? declared : permissionText(declared);
  if (has(IS_PUBLIC_KEY)) {
    access =
      has(REQUIRED_PERMISSIONS_KEY) || has(ALLOW_ANY_USER_KEY)
        ? 'PUBLIC with another declaration'
        : 'PUBLIC';
  }
  return access + (has(REQUIRE_WEB_SESSION_KEY) ? WEB_ONLY : '');
}

/** How a call ends with 403: whether `PermissionGuard` let it in, and the code of the error. */
const REFUSALS = {
  REFUSED: { passed: false, code: 'FORBIDDEN' },
  WEB_ONLY: { passed: true, code: 'WEB_SESSION_REQUIRED' },
  REFUSED_BY_SERVICE: { passed: true, code: 'FORBIDDEN' },
};

/**
 * The only route without `webOnly` that refuses a session of the app: the app never gets the
 * password of the BIOS (specification 3.3, sensitive fields). Its service refuses, before it looks
 * for the machine.
 */
const BIOS_PASSWORD_ROUTE = 'GET /equipment/:id/bios-password';

interface DeclaredRoute {
  access: string;
  handler: unknown;
}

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
      const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number];
      const access = accessDeclared(handler, controller);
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

@Controller('open')
class NothingOnClass {
  @Get('nothing')
  nothing() {}

  @RequirePermission()
  @Get('empty')
  empty() {}

  @AllowAnyUser()
  @Get('any-user')
  anyUser() {}

  @RequirePermission('team.view', 'audit.view')
  @Get('permission')
  permission() {}

  @RequirePermission('audit.view')
  @RequireWebSession()
  @Post('web')
  web() {}

  @Public()
  @Get('public')
  public() {}

  @Public()
  @AllowAnyUser()
  @Get('public-any-user')
  publicAnyUser() {}
}

@RequirePermission('audit.view')
@RequireWebSession()
@Controller('closed')
class PermissionOnClass {
  @Get('nothing')
  nothing() {}

  @AllowAnyUser()
  @Get('any-user')
  anyUser() {}

  @RequirePermission('team.view', 'equipment.view')
  @Get('permission')
  permission() {}

  @Public()
  @Get('public')
  public() {}
}

@Public()
@Controller('public')
class PublicOnClass {
  @Get('nothing')
  nothing() {}

  @AllowAnyUser()
  @Get('any-user')
  anyUser() {}

  @RequirePermission()
  @Get('empty')
  empty() {}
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
    expected: 'NO_SESSION' | 'PASSED' | keyof typeof REFUSALS,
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
    // Another status may come with a file.
    const { code } = JSON.parse(res.status === 403 ? text : '{}') as { code?: string };
    const asExpected =
      expected === 'PASSED'
        ? seen?.passed && ![401, 403].includes(res.status) && res.status < 500
        : seen?.passed === REFUSALS[expected].passed &&
          res.status === 403 &&
          code === REFUSALS[expected].code;
    const answer = [res.status, code].filter(Boolean).join(' ');
    return asExpected
      ? null
      : `${route}: ${answer}, the guard ${seen?.passed ? 'let it in' : 'refused'}, expected ${expected}`;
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
    expect(
      findProblems(
        new Map([
          ['GET /me', { access: 'NONE' }],
          ['GET /health', { access: 'PUBLIC with another declaration' }],
          ['POST /stations', { access: 'station.manage' }],
        ]),
        {
          'GET /me': { kind: 'LOGIN', reason: 'own profile' },
          'GET /health': { kind: 'PUBLIC' },
          'POST /stations': {
            kind: 'PERMISSION',
            anyOf: ['station.manage'],
            roles: ['ADMIN'],
            webOnly: true,
          },
        },
      ),
    ).toEqual([
      'GET /health: PUBLIC with another declaration, expected PUBLIC',
      'GET /me: NONE, expected LOGIN',
      'POST /stations: station.manage, expected station.manage, web only',
    ]);
  });

  it('tells apart a route for any user, one that declares nothing, and a wrong @Public', () => {
    const routes = declaredRoutes([NothingOnClass, PermissionOnClass, PublicOnClass]);
    expect(Object.fromEntries([...routes].map(([route, { access }]) => [route, access]))).toEqual({
      'GET /open/nothing': 'NONE',
      'GET /open/empty': 'NONE',
      'GET /open/any-user': 'LOGIN',
      'GET /open/permission': 'audit.view|team.view',
      'POST /open/web': 'audit.view, web only',
      'GET /open/public': 'PUBLIC',
      'GET /open/public-any-user': 'PUBLIC with another declaration',
      'GET /closed/nothing': 'audit.view, web only',
      'GET /closed/any-user': 'LOGIN, web only',
      'GET /closed/permission': 'equipment.view|team.view, web only',
      'GET /closed/public': 'PUBLIC with another declaration, web only',
      'GET /public/nothing': 'PUBLIC',
      'GET /public/any-user': 'PUBLIC with another declaration',
      'GET /public/empty': 'PUBLIC with another declaration',
    });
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

  it('a session of the app: refused by the web-only routes and the BIOS password, let in by all others', async () => {
    await grant(PERMISSIONS);
    const appUser = await createAndLoginUser(testApp.db, testApp.app.getHttpServer(), {
      username: 'policy.app',
      roleCodes: [roleCode],
      clientType: 'APP',
    });
    const wrong: (string | null)[] = [];
    for (const [route, policy] of byKind('PERMISSION')) {
      const expected = policy.webOnly
        ? 'WEB_ONLY'
        : route === BIOS_PASSWORD_ROUTE
          ? 'REFUSED_BY_SERVICE'
          : 'PASSED';
      wrong.push(await call(route, appUser, expected));
    }
    // The logout comes last and ends the session.
    const last = 'POST /auth/logout';
    for (const [route] of byKind('LOGIN')) {
      if (route !== last) wrong.push(await call(route, appUser, 'PASSED'));
    }
    wrong.push(await call(last, appUser, 'PASSED'));
    expect(wrong.filter(Boolean)).toEqual([]);
    expect(byKind('PERMISSION').filter(([, policy]) => policy.webOnly)).toHaveLength(8);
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
