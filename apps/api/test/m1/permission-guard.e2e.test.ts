import { Controller, Get, type ExecutionContext, type Type } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PERMISSIONS } from '@vpm/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiError } from '../../src/common/errors.js';
import { Public } from '../../src/modules/m1-platform/core/auth.guard.js';
import { PermissionGuard } from '../../src/modules/m1-platform/core/permission.guard.js';
import { PermissionService } from '../../src/modules/m1-platform/core/permission.service.js';
import {
  AllowAnyUser,
  RequirePermission,
} from '../../src/modules/m1-platform/core/require-permission.js';
import { createAndLoginUser } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { createCustomRole } from '../helpers/writer-verification.js';

const NEEDED = ['sla.manage', 'audit.view'] as const;

/** What one level, the method or the class, may declare. */
const DECLARATIONS = {
  nothing: [],
  public: [Public()],
  permission: [RequirePermission(...NEEDED)],
  anyUser: [AllowAnyUser()],
  empty: [RequirePermission()],
  anyUserAndPermission: [AllowAnyUser(), RequirePermission(...NEEDED)],
  anyUserAndEmpty: [AllowAnyUser(), RequirePermission()],
};
type Declaration = keyof typeof DECLARATIONS;
const ALL = Object.keys(DECLARATIONS) as Declaration[];

/** `others` holds every permission but the two needed ones. */
const CALLERS = ['noSession', 'others', 'first', 'second', 'admin'] as const;
type Caller = (typeof CALLERS)[number];

const OK = '200';
const UNAUTHENTICATED = '401 UNAUTHENTICATED';
const FORBIDDEN = '403 FORBIDDEN';

const everyone = { noSession: OK, others: OK, first: OK, second: OK, admin: OK };
const signedIn = { ...everyone, noSession: UNAUTHENTICATED };
const holders = { ...signedIn, others: FORBIDDEN };
const nobody = { ...holders, first: FORBIDDEN, second: FORBIDDEN, admin: FORBIDDEN };

/** The table of the plan (`task-05-guard-mac-dinh-dong.md`). */
const EXPECTED: Record<Declaration, Record<Caller, string>> = {
  nothing: nobody,
  public: everyone,
  permission: holders,
  anyUser: signedIn,
  empty: nobody,
  anyUserAndPermission: holders,
  anyUserAndEmpty: nobody,
};

interface Probe {
  onClass: Declaration;
  onMethod: Declaration;
  path: string;
  controller: Type;
  handler: unknown;
}

function probe(onClass: Declaration, onMethod: Declaration): Probe {
  const path = `guard-probe/${onClass}/${onMethod}`;
  @Controller(path)
  class GuardProbeController {
    @Get()
    read(): { ok: true } {
      return { ok: true };
    }
  }
  const method = Object.getOwnPropertyDescriptor(GuardProbeController.prototype, 'read')!;
  for (const decorate of DECLARATIONS[onClass]) decorate(GuardProbeController);
  for (const decorate of DECLARATIONS[onMethod]) {
    decorate(GuardProbeController.prototype, 'read', method);
  }
  return { onClass, onMethod, path, controller: GuardProbeController, handler: method.value };
}

/** The method decides when it declares anything. `@Public` counts on either level. */
function expectedOf({ onClass, onMethod }: Probe): Record<Caller, string> {
  if (onClass === 'public' || onMethod === 'public') return EXPECTED.public;
  return EXPECTED[onMethod === 'nothing' ? onClass : onMethod];
}

describe('PermissionGuard: what a route declares (e2e)', { timeout: 30_000 }, () => {
  const probes = ALL.flatMap((onClass) => ALL.map((onMethod) => probe(onClass, onMethod)));
  const cookies = new Map<Caller, string>();
  let testApp: TestApp;

  beforeAll(async () => {
    // The controllers run behind the global guards of the real `AppModule`.
    testApp = await createTestApp({ controllers: probes.map(({ controller }) => controller) });
    const [first, second] = NEEDED;
    const permissionsOf = {
      others: PERMISSIONS.filter((code) => code !== first && code !== second),
      first: [first],
      second: [second],
    };
    for (const [caller, permissions] of Object.entries(permissionsOf)) {
      const role = await createCustomRole(testApp.db, {
        code: `GUARD_${caller.toUpperCase()}`,
        permissions,
      });
      const user = await createAndLoginUser(testApp.db, testApp.app.getHttpServer(), {
        username: `guard.${caller}`,
        roleCodes: [role.code],
      });
      cookies.set(caller as Caller, user.cookie);
    }
    const admin = await createAndLoginUser(testApp.db, testApp.app.getHttpServer(), {
      username: 'guard.admin',
      roleCodes: ['ADMIN'],
    });
    cookies.set('admin', admin.cookie);
  });

  afterAll(async () => {
    await testApp.close();
  });

  /** Lines `class / method / caller: result`, one for each call that did not end as expected. */
  async function wrongAnswers(chosen: readonly Probe[]): Promise<string[]> {
    const origin = await testApp.app.getUrl();
    const wrong: string[] = [];
    for (const item of chosen) {
      for (const caller of CALLERS) {
        const cookie = cookies.get(caller);
        const res = await fetch(`${origin}/api/v1/${item.path}`, {
          headers: cookie === undefined ? {} : { Cookie: cookie },
        });
        const { code } = (await res.json()) as { code?: string };
        const result = [res.status, code].filter(Boolean).join(' ');
        const expected = expectedOf(item)[caller];
        if (result !== expected) {
          wrong.push(
            `${item.onClass} / ${item.onMethod} / ${caller}: ${result}, expected ${expected}`,
          );
        }
      }
    }
    return wrong;
  }

  it('declared on the method only', async () => {
    expect(await wrongAnswers(probes.filter(({ onClass }) => onClass === 'nothing'))).toEqual([]);
  });

  it('declared on the class only', async () => {
    expect(await wrongAnswers(probes.filter(({ onMethod }) => onMethod === 'nothing'))).toEqual([]);
  });

  it('declared on both: the method wins, whichever of the two is stricter', async () => {
    const both = probes.filter(
      ({ onClass, onMethod }) => onClass !== 'nothing' && onMethod !== 'nothing',
    );
    expect(both).toHaveLength(36);
    expect(await wrongAnswers(both)).toEqual([]);
  });

  it('without a user the guard itself answers 401 before it looks at the declaration', async () => {
    // Behind `AuthGuard` this cannot be seen over HTTP.
    const guard = new PermissionGuard(new Reflector(), testApp.app.get(PermissionService));
    const wrong: string[] = [];
    for (const item of probes) {
      const context = {
        getHandler: () => item.handler,
        getClass: () => item.controller,
        switchToHttp: () => ({ getRequest: () => ({}) }),
      } as unknown as ExecutionContext;
      const result = await guard.canActivate(context).then(
        () => OK,
        (err: unknown) => (err instanceof ApiError ? `${err.status} ${err.code}` : 'other error'),
      );
      if (result !== expectedOf(item).noSession) {
        wrong.push(`${item.onClass} / ${item.onMethod}: ${result}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});
