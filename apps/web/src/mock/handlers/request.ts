import type { ApiErrorBody } from '@vpm/shared';
import { HttpResponse } from 'msw';
import { findAccountById, type MockAccount } from '../db/accounts';
import { mockDb, MockStorageFullError, type MockSession } from '../db/store';

interface SafeParseSchema<T> {
  safeParse(input: unknown):
    | { success: true; data: T }
    | {
        success: false;
        error: { issues: readonly { path: readonly PropertyKey[]; code: string }[] };
      };
}

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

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
  const account = findAccountById(db.session.user_id);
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

  return { ok: true, ctx: { session: db.session, account } };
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

export function withMockErrorHandling<TArgs extends unknown[]>(
  resolver: (...args: TArgs) => Response | Promise<Response>,
): (...args: TArgs) => Promise<Response> {
  return async (...args: TArgs): Promise<Response> => {
    try {
      return await resolver(...args);
    } catch (err: unknown) {
      if (err instanceof MockStorageFullError) {
        return errorResponse(507, 'MOCK_STORAGE_FULL', 'Mock storage quota exceeded');
      }
      throw err;
    }
  };
}
