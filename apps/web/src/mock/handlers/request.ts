import { PERMISSIONS, type ApiErrorBody, type Permission } from '@vpm/shared';
import { HttpResponse, type HttpResponseResolver } from 'msw';
import { findAccountById, type MockAccount } from '../db/accounts';
import { mockDb, MockStorageFullError, type MockData, type MockSession } from '../db/store';

interface SafeParseSchema<T> {
  safeParse(input: unknown):
    | { success: true; data: T }
    | {
        success: false;
        error: { issues: readonly { path: readonly PropertyKey[]; code: string }[] };
      };
}

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const COORD_PERMISSIONS: readonly Permission[] = [
  'customer.view',
  'contact.manage',
  'equipment.view',
  'team.view',
  'team.manage',
  'audit.view',
];

const TEAM_LEAD_PERMISSIONS: readonly Permission[] = ['team.view', 'equipment.view'];

function defaultPermissionsForRoles(roles: readonly string[]): readonly Permission[] {
  if (roles.includes('ADMIN')) {
    return [...PERMISSIONS];
  }
  const perms = new Set<Permission>();
  if (roles.includes('COORD')) {
    for (const p of COORD_PERMISSIONS) perms.add(p);
  }
  if (roles.includes('TEAM_LEAD')) {
    for (const p of TEAM_LEAD_PERMISSIONS) perms.add(p);
  }
  return [...perms];
}

export function resolveAccountFromDb(db: MockData, userId: number): MockAccount | undefined {
  const staticAcc = findAccountById(userId);
  const dbUser = db.users.find((u) => u.id === userId);
  const customBranches = db.userBranches[userId];
  if (staticAcc) {
    return {
      user: dbUser ?? staticAcc.user,
      permissions: staticAcc.permissions,
      branch_ids: customBranches ? [...customBranches] : [...staticAcc.branch_ids],
    };
  }
  if (!dbUser) {
    return undefined;
  }
  return {
    user: dbUser,
    permissions: defaultPermissionsForRoles(dbUser.roles),
    branch_ids: customBranches ? [...customBranches] : [],
  };
}

export function errorResponse(
  status: number,
  code: string,
  message: string,
  details?: Record<string, unknown>,
): Response {
  const body: ApiErrorBody = details ? { code, message, details } : { code, message };
  return HttpResponse.json(body, { status });
}

export function checkOrigin(request: Request): Response | null {
  if (!WRITE_METHODS.has(request.method.toUpperCase())) {
    return null;
  }
  const origin = request.headers.get('origin');
  if (origin === null) {
    return null;
  }
  const requestOrigin = new URL(request.url).origin;
  if (origin !== requestOrigin) {
    return errorResponse(403, 'CSRF_INVALID', 'Invalid request origin');
  }
  return null;
}

export interface SessionContext {
  session: MockSession;
  account: MockAccount;
  db: MockData;
}

export function requireSession(
  request: Request,
  opts?: { checkCsrf?: boolean },
): { ok: true; ctx: SessionContext } | { ok: false; response: Response } {
  const db = mockDb.load();
  if (!db.session) {
    return {
      ok: false,
      response: errorResponse(401, 'UNAUTHENTICATED', 'Authentication required'),
    };
  }
  const account = resolveAccountFromDb(db, db.session.user_id);
  if (!account) {
    return {
      ok: false,
      response: errorResponse(401, 'UNAUTHENTICATED', 'Authentication required'),
    };
  }

  const shouldCheckCsrf = opts?.checkCsrf ?? WRITE_METHODS.has(request.method.toUpperCase());
  if (shouldCheckCsrf) {
    const providedToken = request.headers.get('x-csrf-token');
    if (!providedToken || providedToken !== db.session.csrf_token) {
      return {
        ok: false,
        response: errorResponse(403, 'CSRF_INVALID', 'Invalid or missing CSRF token'),
      };
    }
  }

  return { ok: true, ctx: { session: db.session, account, db } };
}

export async function parseJsonBody<T>(
  request: Request,
  schema: SafeParseSchema<T>,
): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return {
      ok: false,
      response: errorResponse(400, 'VALIDATION_FAILED', 'Invalid JSON body'),
    };
  }

  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => ({
      path: issue.path,
      code: issue.code,
    }));
    return {
      ok: false,
      response: errorResponse(400, 'VALIDATION_FAILED', 'Validation failed', { issues }),
    };
  }

  return { ok: true, data: parsed.data };
}

export function parseQueryObject<T>(
  raw: Record<string, unknown>,
  schema: SafeParseSchema<T>,
): { ok: true; data: T } | { ok: false; response: Response } {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => ({
      path: issue.path,
      code: issue.code,
    }));
    return {
      ok: false,
      response: errorResponse(400, 'VALIDATION_FAILED', 'Invalid query parameters', { issues }),
    };
  }
  return { ok: true, data: parsed.data };
}

export function parsePositiveIntParam(raw: unknown): number | null {
  if (typeof raw !== 'string' || !/^[1-9]\d*$/.test(raw)) {
    return null;
  }
  const num = Number(raw);
  return Number.isSafeInteger(num) && num <= 2_147_483_647 ? num : null;
}

export function requireIdempotencyKey(
  request: Request,
): { ok: true; key: string } | { ok: false; response: Response } {
  const key = request.headers.get('idempotency-key')?.trim();
  if (!key || key.length > 200) {
    return {
      ok: false,
      response: errorResponse(400, 'VALIDATION_FAILED', 'Missing or invalid Idempotency-Key', {
        issues: [{ path: ['Idempotency-Key'], code: 'custom' }],
      }),
    };
  }
  return { ok: true, key };
}

export function hashBodyCanonical(value: unknown): string {
  const stableStringify = (v: unknown): string => {
    if (v === null || typeof v !== 'object') {
      return JSON.stringify(v);
    }
    if (Array.isArray(v)) {
      return `[${v.map(stableStringify).join(',')}]`;
    }
    const obj = v as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
  };
  const str = stableStringify(value);
  // Deterministic 64-bit FNV-1a hex digest (synchronous, no external crypto needed)
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ((ch + i) & 0xff), 0x01000193) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}:${str.length}`;
}

// A possible retry needs a valid body to confirm the original write.
type WritePrecheckResult = Response | { onInvalidBody: Response } | null;

export async function withFreshWrite<T>(
  request: Request,
  schema: SafeParseSchema<T>,
  run: (ctx: SessionContext, data: T) => Response,
  opts?: { precheck?: (ctx: SessionContext) => WritePrecheckResult },
): Promise<Response> {
  const originErr = checkOrigin(request);
  if (originErr) {
    return originErr;
  }

  const preAuth = requireSession(request);
  if (!preAuth.ok) {
    return preAuth.response;
  }

  const precheck = opts?.precheck?.(preAuth.ctx);
  if (precheck && !('onInvalidBody' in precheck)) {
    return precheck;
  }

  const parsed = await parseJsonBody(request, schema);
  if (!parsed.ok) {
    return precheck?.onInvalidBody ?? parsed.response;
  }

  // Re-load DB and re-verify session + CSRF synchronously right before mutating & saving
  const freshAuth = requireSession(request);
  if (!freshAuth.ok) {
    return freshAuth.response;
  }

  return run(freshAuth.ctx, parsed.data);
}

export function withMockErrorHandling(resolver: HttpResponseResolver): HttpResponseResolver {
  return async (info) => {
    try {
      return await resolver(info);
    } catch (err: unknown) {
      if (err instanceof MockStorageFullError) {
        return errorResponse(413, 'MOCK_STORAGE_FULL', 'Mock storage quota exceeded');
      }
      throw err;
    }
  };
}
