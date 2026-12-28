import { Controller, Get, Post, type ExecutionContext, type Type } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PERMISSIONS, type Permission } from '@vpm/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiError } from '../../src/common/errors.js';
import { Public } from '../../src/modules/m1-platform/core/auth.guard.js';
import { PermissionGuard } from '../../src/modules/m1-platform/core/permission.guard.js';
import { PermissionService } from '../../src/modules/m1-platform/core/permission.service.js';
import {
  AllowAnyUser,
  RequirePermission,
} from '../../src/modules/m1-platform/core/require-permission.js';
import { createAndLoginUser, type LoggedInTestUser } from '../helpers/rbac.js';
import { createTestApp, type TestApp } from '../helpers/test-app.js';
import { createCustomRole } from '../helpers/writer-verification.js';

/** Nothing in common, so that it shows which level the guard took the permissions from. */
const NEEDED = {
  class: ['sla.manage', 'audit.view'],
  method: ['team.view', 'equipment.view'],
} as const satisfies Record<string, readonly Permission[]>;
type Level = keyof typeof NEEDED;

/** What one level may declare. */
const declarationsOf = (level: Level) => ({
  nothing: [],
  public: [Public()],
  permission: [RequirePermission(...NEEDED[level])],
  anyUser: [AllowAnyUser()],
  empty: [RequirePermission()],
  anyUserAndPermission: [AllowAnyUser(), RequirePermission(...NEEDED[level])],
  anyUserAndEmpty: [AllowAnyUser(), RequirePermission()],
});
const DECLARATIONS = { class: declarationsOf('class'), method: declarationsOf('method') };
type Declaration = keyof ReturnType<typeof declarationsOf>;
const ALL = Object.keys(DECLARATIONS.class) as Declaration[];

/** The callers between `noSession` and `admin`, with all that each of them holds. */
const HELD = {
  others: PERMISSIONS.filter(
    (code) => !([...NEEDED.class, ...NEEDED.method] as readonly Permission[]).includes(code),
  ),
  classFirst: [NEEDED.class[0]],
  classSecond: [NEEDED.class[1]],
  methodFirst: [NEEDED.method[0]],
  methodSecond: [NEEDED.method[1]],
};
type Caller = 'noSession' | keyof typeof HELD | 'admin';
type Answers = Record<Caller, string>;

const OK = '200';
const UNAUTHENTICATED = '401 UNAUTHENTICATED';
const FORBIDDEN = '403 FORBIDDEN';

const nobody: Answers = {
  noSession: UNAUTHENTICATED,
  others: FORBIDDEN,
  classFirst: FORBIDDEN,
  classSecond: FORBIDDEN,
  methodFirst: FORBIDDEN,
  methodSecond: FORBIDDEN,
  admin: FORBIDDEN,
};
const signedIn: Answers = {
  noSession: UNAUTHENTICATED,
  others: OK,
  classFirst: OK,
  classSecond: OK,
  methodFirst: OK,
  methodSecond: OK,
  admin: OK,
};
const everyone: Answers = { ...signedIn, noSession: OK };
const holders: Record<Level, Answers> = {
  class: { ...nobody, classFirst: OK, classSecond: OK, admin: OK },
  method: { ...nobody, methodFirst: OK, methodSecond: OK, admin: OK },
};
const CALLERS = Object.keys(nobody) as Caller[];

/** The table of the plan (`task-05-guard-mac-dinh-dong.md`), when `level` is the one that decides. */
const expectedAt = (level: Level): Record<Declaration, Answers> => ({
  nothing: nobody,
  public: everyone,
  permission: holders[level],
  anyUser: signedIn,
  empty: nobody,
  anyUserAndPermission: holders[level],
  anyUserAndEmpty: nobody,
});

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
  for (const decorate of DECLARATIONS.class[onClass]) decorate(GuardProbeController);
  for (const decorate of DECLARATIONS.method[onMethod]) {
    decorate(GuardProbeController.prototype, 'read', method);
  }
  return { onClass, onMethod, path, controller: GuardProbeController, handler: method.value };
}

/** The method decides when it declares anything. `@Public` counts on either level. */
function expectedOf({ onClass, onMethod }: Probe): Answers {
  if (onClass === 'public' || onMethod === 'public') return everyone;
  return onMethod === 'nothing' ? expectedAt('class')[onClass] : expectedAt('method')[onMethod];
}

@Controller('guard-write-probe')
class UndeclaredWriteController {
  @Post()
  write(): { ok: true } {
    return { ok: true };
  }
}

describe('PermissionGuard: what a route declares (e2e)', { timeout: 30_000 }, () => {
  const probes = ALL.flatMap((onClass) => ALL.map((onMethod) => probe(onClass, onMethod)));
  const users = new Map<Caller, LoggedInTestUser>();
  let testApp: TestApp;

  beforeAll(async () => {
    // The controllers run behind the global guards of the real `AppModule`.
    testApp = await createTestApp({
      controllers: [...probes.map(({ controller }) => controller), UndeclaredWriteController],
    });
    const login = (caller: Caller, roleCode: string) =>
      createAndLoginUser(testApp.db, testApp.app.getHttpServer(), {
        username: `guard.${caller}`,
        roleCodes: [roleCode],
      });
    for (const [caller, permissions] of Object.entries(HELD) as [Caller, Permission[]][]) {
      const role = await createCustomRole(testApp.db, {
        code: `GUARD_${caller.toUpperCase()}`,
        permissions,
      });
      users.set(caller, await login(caller, role.code));
    }
    users.set('admin', await login('admin', 'ADMIN'));
  });

  afterAll(async () => {
    await testApp.close();
  });

  /** The status, and the code of the error if there is one. */
  async function answerOf(path: string, init: RequestInit): Promise<string> {
    const res = await fetch(`${await testApp.app.getUrl()}/api/v1/${path}`, init);
    const { code } = (await res.json()) as { code?: string };
    return [res.status, code].filter(Boolean).join(' ');
  }

  /** Lines `class / method / caller: result`, one for each call that did not end as expected. */
  async function wrongAnswers(chosen: readonly Probe[]): Promise<string[]> {
    const wrong: string[] = [];
    for (const item of chosen) {
      for (const caller of CALLERS) {
        const user = users.get(caller);
        const result = await answerOf(item.path, { headers: user ? { Cookie: user.cookie } : {} });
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

  it('a write that declares nothing: the CSRF token, then the forced password change, then 403', async () => {
    const user = users.get('others')!;
    const mustChange = await createAndLoginUser(testApp.db, testApp.app.getHttpServer(), {
      username: 'guard.must.change',
      must_change_password: true,
    });
    const write = (as: LoggedInTestUser, withCsrf: boolean) =>
      answerOf('guard-write-probe', {
        method: 'POST',
        headers: { Cookie: as.cookie, ...(withCsrf ? { 'X-CSRF-Token': as.csrfToken } : {}) },
      });
    const answers = [
      await write(user, false),
      await write(mustChange, true),
      await write(user, true),
    ];
    expect(answers).toEqual(['403 CSRF_INVALID', '403 PASSWORD_CHANGE_REQUIRED', FORBIDDEN]);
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
